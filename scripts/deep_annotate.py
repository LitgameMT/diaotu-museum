#!/usr/bin/env python3
"""
弔图博物馆 · 深度考据注释引擎 (GLM-OCR + GLM-4.6V-Flash + Zhipu Web Search)
流程:
  1) 结合缩略图 + GLM-OCR 文字识别画面与潜在梗词，生成初版标题/考据注释与 searchQuery
  2) 当识别出具体梗名/台词/角色/事件 (searchQuery 非空) 时，调用智谱 web_search 联网检索核实背景
  3) 基于检索结果二轮精炼考据注释，写入 public/data/items/{ym}.json 与 search-index.json
特性:
  - 全缓存断点续跑 (scripts/.ai_cache/deep/{ym}.json)
  - 温和并发 + 429 指数退避重试 + 安全审核隔离
  - 默认跳过已有高质量 caption 的展品（保护人工/精选注释）
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import re
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent
CACHE_DIR = PROJECT_ROOT / "scripts" / ".ai_cache"
OCR_CACHE_DIR = CACHE_DIR / "ocr"
DEEP_CACHE_DIR = CACHE_DIR / "deep"
ENV_FILE = PROJECT_ROOT / ".env.local"

ZHIPU_CHAT_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions"
ZHIPU_SEARCH_URL = "https://open.bigmodel.cn/api/paas/v4/web_search"
ZHIPU_VISION_MODELS = ["glm-4v-flash", "glm-4.6v-flash"]

# 温和速率控制，避免瞬时高并发触发 429
_rate_lock = threading.Lock()
_last_call_ts = {"chat": 0.0, "search": 0.0}


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
    return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def throttle(kind: str, min_interval: float) -> None:
    with _rate_lock:
        now = time.time()
        wait = _last_call_ts[kind] + min_interval - now
        if wait > 0:
            time.sleep(wait)
        _last_call_ts[kind] = time.time()


def img_to_jpeg_b64(img_path: Path, max_side: int = 640, quality: int = 78) -> str:
    with Image.open(img_path) as im:
        im = im.convert("RGB")
        w, h = im.size
        if max(w, h) > max_side:
            s = max_side / float(max(w, h))
            im = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality)
        return base64.b64encode(buf.getvalue()).decode("ascii")


def extract_json_obj(text: str) -> dict[str, Any] | None:
    text = (text or "").strip()
    if not text:
        return None
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        pass
    m = re.search(r"\{[\s\S]*\}", text)
    if m:
        try:
            obj = json.loads(m.group(0))
            return obj if isinstance(obj, dict) else None
        except json.JSONDecodeError:
            return None
    return None


def call_longcat_chat(
    env: dict[str, str],
    messages: list[dict[str, Any]],
    max_tokens: int = 6000,
    temperature: float = 0.25,
    min_interval: float = 0.5,
    retries: int = 3,
) -> str | None:
    api_key = env.get("LONGCAT_API_KEY", "")
    if not api_key:
        return "__RATE_OR_ERR__"
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model = env.get("LONGCAT_MODEL", "LongCat-2.5")
    payload = {
        "model": model,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "messages": messages,
    }
    req = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"},
    )
    for attempt in range(retries):
        throttle("chat", min_interval)
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                d = json.loads(r.read().decode("utf-8"))
                txt = str(d["choices"][0]["message"].get("content") or "").strip()
                if txt:
                    return txt
                # content 为空多半是 reasoning 吃满 token，重试一次
                time.sleep(1.5 * (attempt + 1))
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "ignore")
            if "security_audit_fail" in err or "security_error" in err:
                return "__BLOCKED__"
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(2.5 * (attempt + 1))
                continue
            return "__RATE_OR_ERR__"
        except Exception:
            if attempt == retries - 1:
                return "__RATE_OR_ERR__"
            time.sleep(2.0 * (attempt + 1))
    return "__RATE_OR_ERR__"


def call_vision_chat(
    env: dict[str, str],
    messages: list[dict[str, Any]],
    provider: str = "longcat",
    allow_fallback: bool = True,
    temperature: float = 0.25,
) -> tuple[str | None, str]:
    """优先使用 LongCat-2.5（月度会员），失败/限流时可选自动兜底智谱 GLM。"""
    if provider == "longcat":
        res = call_longcat_chat(env, messages, max_tokens=6000, temperature=temperature)
        if res == "__BLOCKED__":
            return "__BLOCKED__", "longcat"
        if res and res != "__RATE_OR_ERR__":
            return res, "longcat"
        if allow_fallback and env.get("ZHIPU_API_KEY"):
            fb = call_zhipu_chat(env["ZHIPU_API_KEY"], messages, max_tokens=560, temperature=temperature)
            return fb, "zhipu_fallback"
        return res, "longcat"
    res = call_zhipu_chat(env.get("ZHIPU_API_KEY", ""), messages, max_tokens=560, temperature=temperature)
    if res == "__BLOCKED__":
        return "__BLOCKED__", "zhipu"
    if res and res != "__RATE_OR_ERR__":
        return res, "zhipu"
    if allow_fallback and env.get("LONGCAT_API_KEY"):
        fb = call_longcat_chat(env, messages, max_tokens=6000, temperature=temperature)
        return fb, "longcat_fallback"
    return res, "zhipu"


def call_zhipu_chat(
    api_key: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 560,
    temperature: float = 0.25,
    min_interval: float = 0.25,
    retries: int = 4,
) -> str | None:
    for attempt in range(retries):
        model = ZHIPU_VISION_MODELS[attempt % len(ZHIPU_VISION_MODELS)]
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": messages,
        }
        if model == "glm-4.6v-flash":
            payload["thinking"] = {"type": "disabled"}
        req = urllib.request.Request(
            ZHIPU_CHAT_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"},
        )
        throttle("chat", min_interval)
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                d = json.loads(r.read().decode("utf-8"))
                return str(d["choices"][0]["message"].get("content") or "").strip()
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "ignore")
            if e.code == 400 and ("1301" in err or "sensitive" in err.lower() or "contentFilter" in err):
                return "__BLOCKED__"
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(1.5 * (attempt + 1))
                continue
            return "__RATE_OR_ERR__"
        except Exception:
            if attempt == retries - 1:
                return "__RATE_OR_ERR__"
            time.sleep(1.5 * (attempt + 1))
    return "__RATE_OR_ERR__"


def call_zhipu_search(api_key: str, query: str, count: int = 4) -> list[dict[str, str]]:
    query = query.strip()[:48]
    if len(query) < 2:
        return []
    body = json.dumps({
        "search_query": query,
        "search_engine": "search_std",
        "count": count,
    }).encode("utf-8")
    req = urllib.request.Request(
        ZHIPU_SEARCH_URL,
        data=body,
        headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"},
    )
    for attempt in range(2):
        throttle("search", 0.25)
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                d = json.loads(r.read().decode("utf-8", "ignore"))
                out = []
                for sr in (d.get("search_result") or [])[:count]:
                    t = str(sr.get("title") or "").strip()
                    c = re.sub(r"\s+", " ", str(sr.get("content") or "")).strip()[:220]
                    if t or c:
                        out.append({"title": t, "content": c})
                return out
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(2.5 * (attempt + 1))
                continue
            return []
        except Exception:
            time.sleep(1.0)
    return []


def annotate_one(
    env: dict[str, str],
    it: dict[str, Any],
    ocr_txt: str,
    event_hint: str,
    do_search: bool,
    provider: str = "longcat",
    allow_fallback: bool = True,
) -> dict[str, Any]:
    zhipu_key = env.get("ZHIPU_API_KEY", "")
    img_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
    if not img_path.exists():
        return {"skipped": "missing_file"}
    try:
        b64 = img_to_jpeg_b64(img_path, max_side=640, quality=78)
    except Exception:
        return {"skipped": "bad_image"}

    prompt1 = (
        f"你是「弔图博物馆」考据编目员。风格：乍一看像国家博物馆一样庄重严谨，细读却轻松幽默。\n"
        f"展品编号：{it['catalogNo']}，断代：{it['ym']}（保存于 {it['capturedAt']}）。\n"
        f"OCR 识别文字：{ocr_txt[:360] if ocr_txt else '（无明显文字）'}\n"
        f"常设专题词表（仅当画面主体确实直接涉及对应事件/IP时填写，绝不牵强附会，不确定就留空）：{event_hint}\n\n"
        "请仔细观察画面与文字，严格只输出纯 JSON（不要 markdown 围栏）：\n"
        '{"title":"6到14字庄重又幽默的标题","caption":"25到68字考据注释，客观准确描述画面与笑点，绝不要编造不确定的作品/人物出处","event":"仅明确属于专题词表时填标准名，否则留空字符串","searchQuery":"如果图中包含需要联网核实出处的具体网络梗/台词/角色/热事件，填一个简短中文搜索词（如：维吉尔 塑料椅 梗）；普通日常段子或无明确梗名留空","confidence":0.8}'
    )
    raw1, used_provider = call_vision_chat(
        env,
        [{"role": "user", "content": [
            {"type": "text", "text": prompt1},
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
        ]}],
        provider=provider,
        allow_fallback=allow_fallback,
        temperature=0.25,
    )
    if raw1 == "__BLOCKED__":
        return {"skipped": "security_audit"}
    if not raw1 or raw1 == "__RATE_OR_ERR__":
        return {"__retryable__": True}
    parsed = extract_json_obj(raw1)
    if not parsed:
        return {"__retryable__": True}

    title = str(parsed.get("title") or "").strip()[:24]
    caption = str(parsed.get("caption") or "").strip()[:180]
    event_name = str(parsed.get("event") or "").strip()
    search_q = str(parsed.get("searchQuery") or "").strip()
    conf = float(parsed.get("confidence") or 0.7)
    verified = False

    # 第 2 步：若有明确的深层梗/事件检索词，联网搜索核实并重写考据注释
    if do_search and zhipu_key and search_q and len(search_q) >= 2:
        sr_list = call_zhipu_search(zhipu_key, search_q, count=3)
        if sr_list:
            snippets = "\n".join(f"- {s['title']}: {s['content']}" for s in sr_list)
            prompt2 = (
                f"你是「弔图博物馆」考据员。刚才对展品 {it['catalogNo']}（{it['ym']}）的初判是：\n"
                f"标题：{title}\n初版注释：{caption}\nOCR：{ocr_txt[:260]}\n"
                f"围绕检索词「{search_q}」联网查到的参考资料：\n{snippets}\n\n"
                "请结合参考资料（若资料与图片确实相关），把标题和考据注释重写得更准确、点破深层梗/出处来源（若资料不相关则保留准确客观的初判，绝不硬套无关内容）。"
                "风格依然是国家博物馆庄重风 + 轻松幽默。严格只输出纯 JSON：\n"
                '{"title":"6到14字","caption":"30到90字考据注释","event":"若明确匹配专题词表则填标准名，否则留空"}'
            )
            raw2, used2 = call_vision_chat(
                env,
                [{"role": "user", "content": prompt2}],
                provider=provider,
                allow_fallback=allow_fallback,
                temperature=0.2,
            )
            if used2:
                used_provider = used2
            parsed2 = extract_json_obj(raw2 or "") if raw2 and raw2 != "__BLOCKED__" else None
            if parsed2:
                if str(parsed2.get("title") or "").strip():
                    title = str(parsed2["title"]).strip()[:24]
                if str(parsed2.get("caption") or "").strip():
                    caption = str(parsed2["caption"]).strip()[:220]
                    verified = True
                if str(parsed2.get("event") or "").strip():
                    event_name = str(parsed2["event"]).strip()

    return {
        "title": title,
        "caption": caption,
        "event": event_name,
        "searchQuery": search_q,
        "researchVerified": verified,
        "confidence": conf,
        "provider": used_provider,
        "ocrExcerpt": ocr_txt[:200],
    }


def rebuild_search_index() -> None:
    months = load_json(DATA_DIR / "months.json", [])
    idx = []
    for m in months:
        mp = ITEMS_DIR / f"{m['key']}.json"
        if not mp.exists():
            continue
        for it in load_json(mp, []):
            idx.append({
                "id": it["id"],
                "catalogNo": it["catalogNo"],
                "ym": it["ym"],
                "title": it.get("title", ""),
                "caption": it.get("caption", ""),
                "eventIds": it.get("eventIds", []),
                "seriesId": it.get("seriesId"),
                "thumbPath": it["thumbPath"],
                "year": it["year"],
                "month": it["month"],
                "animated": it.get("animated", False),
                "isTreasure": it.get("isTreasure", False),
            })
    save_json(DATA_DIR / "search-index.json", idx)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--reverse", action="store_true", help="Newest months first")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--provider", choices=["longcat", "zhipu"], default="longcat", help="Primary model provider (default: longcat)")
    parser.add_argument("--no-fallback", action="store_true", help="Disable fallback to secondary provider on error")
    parser.add_argument("--refresh-existing", action="store_true", help="Re-annotate items that already have captions")
    parser.add_argument("--no-search", action="store_true")
    parser.add_argument("--limit", type=int, default=0, help="Max items per month (0 = all)")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    env = load_env()
    months_meta = load_json(DATA_DIR / "months.json", [])
    if args.all:
        target_months = [m["key"] for m in months_meta]
    else:
        target_months = [m.strip() for m in args.months.split(",") if m.strip()]
    if args.reverse:
        target_months = list(reversed(target_months))
    if not target_months:
        raise SystemExit("Specify --months or --all")

    events = load_json(DATA_DIR / "events.json", [])
    event_by_title = {e["title"]: e for e in events}
    alias_to_event: dict[str, dict[str, Any]] = {}
    for e in events:
        alias_to_event[e["title"].lower()] = e
        for a in e.get("aliases") or []:
            alias_to_event[str(a).lower()] = e
    event_hint = "、".join(e["title"] for e in events)

    total_new = 0
    total_verified = 0
    t_all = time.time()

    for ym in target_months:
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            continue
        items: list[dict[str, Any]] = load_json(mp, [])
        ocr_map: dict[str, str] = load_json(OCR_CACHE_DIR / f"{ym}.json", {})
        deep_cache_path = DEEP_CACHE_DIR / f"{ym}.json"
        deep_cache: dict[str, Any] = load_json(deep_cache_path, {})

        work_list = items[: args.limit] if args.limit > 0 else items
        need = [
            it for it in work_list
            if (args.refresh_existing or (
                it["id"] not in deep_cache
                and (not (it.get("caption") or "").strip() or (it.get("caption") or "").startswith("示例注释"))
            ))
        ]
        if need:
            print(
                f"[DEEP] {ym}: annotating {len(need)}/{len(work_list)} items "
                f"(provider={args.provider}, fallback={not args.no_fallback}, workers={args.workers}, search={not args.no_search})...",
                flush=True,
            )
            mt0 = time.time()
            done = 0
            verified_m = 0
            with ThreadPoolExecutor(max_workers=args.workers) as ex:
                fut_map = {
                    ex.submit(
                        annotate_one,
                        env,
                        it,
                        ocr_map.get(it["id"], ""),
                        event_hint,
                        not args.no_search,
                        args.provider,
                        not args.no_fallback,
                    ): it
                    for it in need
                }
                for fut in as_completed(fut_map):
                    it = fut_map[fut]
                    try:
                        res = fut.result()
                    except Exception:
                        res = {"__retryable__": True}
                    if res.get("__retryable__"):
                        done += 1
                        continue
                    deep_cache[it["id"]] = res
                    if res.get("researchVerified"):
                        verified_m += 1
                    done += 1
                    if done % 15 == 0 or done == len(need):
                        save_json(deep_cache_path, deep_cache)
                        print(f"  [{ym}] {done}/{len(need)} (verified={verified_m}, {time.time()-mt0:.1f}s)", flush=True)
            total_new += done
            total_verified += verified_m

        # 应用进正式 JSON
        if args.apply:
            changed = False
            for it in items:
                cap = (it.get("caption") or "").strip()
                if not args.refresh_existing and cap and not cap.startswith("示例注释"):
                    continue
                rec = deep_cache.get(it["id"])
                if not rec or rec.get("skipped"):
                    continue
                if rec.get("title") and (args.refresh_existing or not (it.get("title") or "").strip()):
                    it["title"] = rec["title"]
                    changed = True
                if rec.get("caption"):
                    it["caption"] = rec["caption"]
                    changed = True
                ev_name = (rec.get("event") or "").strip()
                if ev_name and ev_name not in ("无", "其他", "未知"):
                    # 支持顿号拆分，但仅精确匹配标准名或别名（避免错误强挂）
                    for part in re.split(r"[、,，/]", ev_name):
                        p_str = part.strip()
                        if not p_str:
                            continue
                        ev_obj = event_by_title.get(p_str) or alias_to_event.get(p_str.lower())
                        if ev_obj:
                            if ev_obj["id"] not in it.setdefault("eventIds", []):
                                it["eventIds"].append(ev_obj["id"])
                                changed = True
                            if it["id"] not in ev_obj["itemIds"]:
                                ev_obj["itemIds"].append(it["id"])
            if changed:
                save_json(mp, items)
                print(f"  [SAVED] {ym} updated", flush=True)

    if args.apply:
        for ev in events:
            ev["itemIds"] = sorted(set(ev["itemIds"]))
        save_json(DATA_DIR / "events.json", events)
        rebuild_search_index()

    print(f"\n=== DEEP ANNOTATE DONE ({time.time()-t_all:.1f}s): new={total_new}, web_verified={total_verified} ===", flush=True)


if __name__ == "__main__":
    main()
