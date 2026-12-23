#!/usr/bin/env python3
"""
弔图博物馆 · LongCat-2.5 深度梗验核与纠错脚本（消耗 LongCat 月度会员额度）
目标:
  把 原图 + GLM-OCR 文字 + 旧标题/注释 + 旧专题标签 喂给 LongCat-2.5，
  像「挑刺考据审校官」一样专抓：
    1) 看错作品 / 认错角色（如把《指环王》矮人金雳误认成《原神》）
    2) 漏掉深层梗（谐音、反讽、双关、身高差地狱笑话、电影/游戏名场面捏他）
    3) 敷衍流水账描述（"图片展示了……""展现了……"）
    4) 专题标签错挂（可移除误标 removeEvents）

用法:
  python scripts/longcat_audit.py --months 2026-11 --apply --workers 3
  python scripts/longcat_audit.py --months 2026-01,2026-02,2026-03,2026-04,2026-05,2026-06,2026-07,2026-09,2026-10,2026-11 --priority-only --apply
  python scripts/longcat_audit.py --all --reverse --workers 3 --apply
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
AUDIT_CACHE_DIR = CACHE_DIR / "longcat_audit"
ENV_FILE = PROJECT_ROOT / ".env.local"

PROTECTED_IDS_DEFAULT = {"DT-202406-001", "DT-202512-001", "DT-202611-001"}

# 明显由弱视觉模型产生的泛泛套话/高频误认线索（用于 --priority-only 快速先修最差的）
SUSPECT_PATTERN = re.compile(
    r"这幅作品|这幅画描绘|这幅图通过|图片展示了一个|这张照片捕捉了|展现了.*?的|反映了.*?的|"
    r"可能代表了|体现了.*?文化|原神|精灵之战|表达了对|幽默地暗示|引发了观众的好奇心|"
    r"画面描绘了|图中展示了一|令人印象深刻|情感纽带|视觉效果"
)

_rate_lock = threading.Lock()
_last_call_ts = 0.0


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


def img_to_jpeg_b64(img_path: Path, max_side: int = 860, quality: int = 82) -> str:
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


def throttle(min_interval: float = 0.35) -> None:
    global _last_call_ts
    with _rate_lock:
        now = time.time()
        wait = _last_call_ts + min_interval - now
        if wait > 0:
            time.sleep(wait)
        _last_call_ts = time.time()


def call_longcat(env: dict[str, str], b64: str, prompt: str, retries: int = 3) -> dict[str, Any]:
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model = env.get("LONGCAT_MODEL", "LongCat-2.5")
    key = env["LONGCAT_API_KEY"]
    payload = {
        "model": model,
        "max_tokens": 6000,
        "temperature": 0.25,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                ],
            }
        ],
    }
    req = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    for attempt in range(retries):
        throttle(0.35)
        try:
            with urllib.request.urlopen(req, timeout=160) as r:
                d = json.loads(r.read().decode("utf-8"))
                raw = str(d["choices"][0]["message"].get("content") or "").strip()
                parsed = extract_json_obj(raw)
                if parsed:
                    return parsed
                time.sleep(1.5 * (attempt + 1))
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "ignore")
            if "security_audit_fail" in err or "security_error" in err:
                return {"skipped": "security_audit"}
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(3.0 * (attempt + 1))
                continue
            return {"__retryable__": True}
        except Exception:
            if attempt == retries - 1:
                return {"__retryable__": True}
            time.sleep(2.5 * (attempt + 1))
    return {"__retryable__": True}


def audit_one(
    env: dict[str, str],
    it: dict[str, Any],
    ocr_txt: str,
    event_titles: list[str],
    old_event_titles: list[str],
) -> dict[str, Any]:
    img_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
    if not img_path.exists():
        img_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["fullPath"]
    if not img_path.exists():
        return {"skipped": "missing_file"}
    try:
        # 优先用 full 图以看清小字与水印，压到 max_side=860 平衡清晰度与传输速度
        full_p = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["fullPath"]
        use_p = full_p if full_p.exists() else img_path
        b64 = img_to_jpeg_b64(use_p, max_side=860, quality=82)
    except Exception:
        return {"skipped": "bad_image"}

    topic_str = "、".join(event_titles)
    old_ev_str = "、".join(old_event_titles) if old_event_titles else "（无）"
    prompt = (
        "你是「弔图博物馆」首席考据审校官，精通 ACGN、影视、游戏、国内外网络亚文化、地狱笑话、谐音双关与历史名场面捏他。\n"
        "风格要求：标题像国家博物馆编目一样简练庄重却暗藏幽默，考据注释**直击真正笑点/深层梗/原作名场面**，禁止写“图片展示了……”“体现了……”“引发了好奇心”这类废话。\n\n"
        f"展品编号：{it['catalogNo']}（断代：{it['ym']}）\n"
        f"OCR 文字：{ocr_txt[:420] if ocr_txt else '（无明显文字）'}\n"
        f"旧 AI 标题：{it.get('title') or '（空）'}\n"
        f"旧 AI 注释：{it.get('caption') or '（空）'}\n"
        f"旧专题标签：{old_ev_str}\n"
        f"可选常设专题词表（严禁编造词表外的名称）：{topic_str}\n\n"
        "请你逐项严格验核：\n"
        "1. 旧标题/注释有没有**看错作品或角色**（如把《指环王》矮人金雳看成《原神》）？\n"
        "2. 有没有**漏掉深层梗**（例如：“和精灵并肩战死”配“精灵为什么蹲着死？”其实是吐槽矮人太矮、精灵想跟他并肩只能蹲/跪着）？\n"
        "3. 旧注释是不是敷衍流水账？\n"
        "4. 旧专题标签有没有误标或漏标？\n\n"
        "如果旧标题、注释和标签都已准确到位且点破笑点，请输出 changed=false；"
        "只要有任何错认、漏梗或敷衍描述，必须输出 changed=true 并给出更精准的重写！\n"
        "注意：重写后的 title 和 caption 是给博物馆游客直接看的成品文案，**绝不要出现“旧注误认”“已修正”“原标注漏梗”等审校元话语**（纠错说明只写进 reason 字段）。\n"
        "严格只输出以下纯 JSON（不要 markdown 代码块）：\n"
        '{"changed":true,"title":"6到14字","caption":"30到95字直击笑点与出处的考据注释","addEvents":[],"removeEvents":[],"reason":"一句话说明纠错或补挖的深层梗"}'
    )
    res = call_longcat(env, b64, prompt)
    if res.get("skipped") or res.get("__retryable__"):
        return res
    return {
        "changed": bool(res.get("changed", False)),
        "title": str(res.get("title") or "").strip()[:26],
        "caption": str(res.get("caption") or "").strip()[:240],
        "addEvents": [str(x).strip() for x in (res.get("addEvents") or []) if str(x).strip()],
        "removeEvents": [str(x).strip() for x in (res.get("removeEvents") or []) if str(x).strip()],
        "reason": str(res.get("reason") or "").strip()[:140],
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
    parser = argparse.ArgumentParser(description="Audit & upgrade AI meme annotations using LongCat-2.5")
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--reverse", action="store_true", help="Newest months first")
    parser.add_argument("--priority-only", action="store_true", help="Only audit items matching suspect weak/generic phrases")
    parser.add_argument("--only-ids", type=str, default="", help="Comma separated catalog/item IDs")
    parser.add_argument("--skip-ids", type=str, default="", help="Additional IDs to preserve untouched")
    parser.add_argument("--limit", type=int, default=0, help="Max items per month (0 = all)")
    parser.add_argument("--workers", type=int, default=3)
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

    only_ids = {x.strip() for x in args.only_ids.split(",") if x.strip()}
    skip_ids = set(PROTECTED_IDS_DEFAULT) | {x.strip() for x in args.skip_ids.split(",") if x.strip()}

    events = load_json(DATA_DIR / "events.json", [])
    ev_by_id = {e["id"]: e for e in events}
    ev_by_title = {e["title"]: e for e in events}
    event_titles = [e["title"] for e in events]

    total_audited = 0
    total_changed = 0
    t_all = time.time()

    for ym in target_months:
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            continue
        items: list[dict[str, Any]] = load_json(mp, [])
        ocr_map: dict[str, str] = load_json(OCR_CACHE_DIR / f"{ym}.json", {})
        audit_cache_path = AUDIT_CACHE_DIR / f"{ym}.json"
        audit_cache: dict[str, Any] = load_json(audit_cache_path, {})

        candidates = []
        for it in items:
            if it["id"] in skip_ids:
                continue
            if only_ids and it["id"] not in only_ids:
                continue
            if it["id"] in audit_cache:
                continue
            if args.priority_only and not only_ids:
                blob = f"{it.get('title', '')} {it.get('caption', '')}"
                if not SUSPECT_PATTERN.search(blob) and (it.get("caption") or "").strip():
                    continue
            candidates.append(it)
        if args.limit > 0:
            candidates = candidates[: args.limit]

        if candidates:
            print(
                f"[AUDIT] {ym}: checking {len(candidates)}/{len(items)} items "
                f"(LongCat-2.5, workers={args.workers}, priority={args.priority_only})...",
                flush=True,
            )
            mt0 = time.time()
            done = 0
            changed_m = 0
            with ThreadPoolExecutor(max_workers=args.workers) as ex:
                fut_map = {
                    ex.submit(
                        audit_one,
                        env,
                        it,
                        ocr_map.get(it["id"], ""),
                        event_titles,
                        [ev_by_id[eid]["title"] for eid in it.get("eventIds", []) if eid in ev_by_id],
                    ): it
                    for it in candidates
                }
                for fut in as_completed(fut_map):
                    it = fut_map[fut]
                    try:
                        res = fut.result()
                    except Exception:
                        res = {"__retryable__": True}
                    done += 1
                    if res.get("__retryable__"):
                        continue
                    audit_cache[it["id"]] = res
                    if res.get("changed"):
                        changed_m += 1
                    if done % 10 == 0 or done == len(candidates):
                        save_json(audit_cache_path, audit_cache)
                        print(f"  [{ym}] {done}/{len(candidates)} (upgraded={changed_m}, {time.time()-mt0:.1f}s)", flush=True)
            total_audited += done
            total_changed += changed_m

        if args.apply:
            file_changed = False
            for it in items:
                if it["id"] in skip_ids:
                    continue
                rec = audit_cache.get(it["id"])
                if not rec or rec.get("skipped") or not rec.get("changed"):
                    continue
                if rec.get("title"):
                    it["title"] = rec["title"]
                    file_changed = True
                if rec.get("caption"):
                    it["caption"] = rec["caption"]
                    file_changed = True
                cur_eids = list(it.get("eventIds") or [])
                for rm_title in rec.get("removeEvents") or []:
                    ev_obj = ev_by_title.get(rm_title)
                    if ev_obj and ev_obj["id"] in cur_eids:
                        cur_eids = [x for x in cur_eids if x != ev_obj["id"]]
                        ev_obj["itemIds"] = [x for x in ev_obj["itemIds"] if x != it["id"]]
                        file_changed = True
                for add_title in rec.get("addEvents") or []:
                    ev_obj = ev_by_title.get(add_title)
                    if ev_obj and ev_obj["id"] not in cur_eids:
                        cur_eids.append(ev_obj["id"])
                        if it["id"] not in ev_obj["itemIds"]:
                            ev_obj["itemIds"].append(it["id"])
                        file_changed = True
                it["eventIds"] = cur_eids
            if file_changed:
                save_json(mp, items)
                print(f"  [SAVED] {ym} updated with LongCat-2.5 audit fixes", flush=True)

    if args.apply:
        for ev in events:
            ev["itemIds"] = sorted(set(ev["itemIds"]))
        save_json(DATA_DIR / "events.json", events)
        rebuild_search_index()

    print(f"\n=== LONGCAT AUDIT DONE ({time.time()-t_all:.1f}s): audited={total_audited}, upgraded={total_changed} ===", flush=True)


if __name__ == "__main__":
    main()
