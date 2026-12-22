#!/usr/bin/env python3
"""
弔图博物馆 · AI 智能策展与筛选脚本 (智谱 GLM-OCR + 美团 LongCat-2.5 视觉模型)
目标:
  1) 结合 GLM-OCR 文字与 LongCat-2.5 画面理解，判断每张图对应的历史事件/主题，生成幽默正经的馆藏注记。
  2) 利用「连续同系列图片在保存时间上紧邻」的规律，按滑动窗口识别连续系列（重叠视窗分组）。

用法:
  python scripts/ai_curate.py --months 2022-12,2024-06,2025-12 --apply
  python scripts/ai_curate.py --months 2025-12 --limit 24 --skip-ocr
  python scripts/ai_curate.py --all-from 2022-01 --apply
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import re
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent
CACHE_DIR = PROJECT_ROOT / "scripts" / ".ai_cache"
OCR_CACHE_DIR = CACHE_DIR / "ocr"
AI_CACHE_DIR = CACHE_DIR / "ai"

ENV_FILE = PROJECT_ROOT / ".env.local"


def load_env() -> dict[str, str]:
    env: dict[str, str] = {}
    if not ENV_FILE.exists():
        raise SystemExit(f"Missing {ENV_FILE}")
    for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
    return env


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def img_to_jpeg_b64(img_path: Path, max_side: int = 720, quality: int = 80) -> str:
    with Image.open(img_path) as im:
        im = im.convert("RGB")
        w, h = im.size
        if max(w, h) > max_side:
            s = max_side / float(max(w, h))
            im = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality)
        return base64.b64encode(buf.getvalue()).decode("ascii")


def clean_ocr_text(raw: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", raw or "")
    text = re.sub(r"\s+", " ", text).strip()
    return text[:400]


def call_glm_ocr(env: dict[str, str], img_path: Path) -> str:
    b64 = img_to_jpeg_b64(img_path, max_side=960, quality=85)
    body = json.dumps({"model": "glm-ocr", "file": f"data:image/jpeg;base64,{b64}"}).encode("utf-8")
    req = urllib.request.Request(
        env["ZHIPU_OCR_URL"],
        data=body,
        headers={
            "Authorization": "Bearer " + env["ZHIPU_API_KEY"],
            "Content-Type": "application/json",
        },
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                data = json.loads(r.read().decode("utf-8"))
                return clean_ocr_text(str(data.get("md_results", "")))
        except Exception as e:
            if attempt == 2:
                return ""
            time.sleep(1.5 * (attempt + 1))
    return ""


def extract_json_object(text: str) -> dict[str, Any] | None:
    text = (text or "").strip()
    if not text:
        return None
    # Strip markdown fences
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    m = re.search(r"\{[\s\S]*\}", text)
    if m:
        try:
            return json.loads(m.group(0))
        except json.JSONDecodeError:
            return None
    return None


def call_longcat_batch(
    env: dict[str, str],
    ym: str,
    batch_items: list[dict[str, Any]],
    ocr_map: dict[str, str],
    existing_events: list[dict[str, Any]],
    prev_hint: str,
) -> dict[str, Any] | None:
    event_entries = [
        f"{e['title']}（{('IP梗' if e.get('category')=='ip' else '重大事件')}，别名：{'/'.join(e.get('aliases', [])[:6])}）"
        for e in existing_events
    ]
    event_hint = "；".join(event_entries) if event_entries else "（暂无，请按影响力广泛的重大事件或知名 IP 梗命名）"
    lines = [
        f"你是「弔图博物馆」的策展编目员，风格要求：乍一看像国家博物馆一样庄重严谨，细读却轻松幽默。",
        f"本批展品属于【{ym}】展厅，按互联网保存时间顺序紧邻排列（序号 0 ~ {len(batch_items)-1}）。",
        f"注意规律：同一连续系列（如连续聊天记录、多页条漫、同事件连环截图）通常在本批中紧挨着。",
        f"常设专题词表（只有真正属于下列重大社会事件或知名 IP 梗，才填入 event；能复用词表名就必须复用词表标准名）：\n{event_hint}",
    ]
    if prev_hint:
        lines.append(f"上一批最后一张参考：{prev_hint}")
    lines.append(
        "请结合每张图画面与附带的 OCR 文字，完成两件事：\n"
        "1) 为每张图生成 6~14 字标题、专题归类（event：仅当明确属于影响力广泛的重大现实事件如俄乌冲突/高考/AI浪潮/疫情，或明确属于某个知名 IP 的梗如原神/黑神话：悟空/宫崎英高笑话/MyGO/星铁等时才填写；普通日常段子或单张散图必须留空字符串 \"\"，严禁编造细碎标签）、以及 18~55 字一本正经又幽默的馆藏历史注记（caption）。\n"
        "2) 判断本批中**相邻的**哪几张明确属于同一连续系列（seriesGroups），如连续对话/分镜/同组套图。不确定就不要硬合并！\n"
        "严格只输出以下纯 JSON（不要 markdown 代码块，不要多余解释）：\n"
        '{"items":[{"index":0,"title":"","event":"","caption":"","isTreasure":false,"confidence":0.8}],"seriesGroups":[{"indices":[1,2],"title":"","caption":"","confidence":0.9}]}'
    )

    content: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]
    for idx, it in enumerate(batch_items):
        asset_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
        if not asset_path.exists():
            continue
        b64 = img_to_jpeg_b64(asset_path, max_side=640, quality=78)
        ocr_txt = ocr_map.get(it["id"], "")
        desc = f"\n[图 {idx}] 编号={it['catalogNo']} 保存时间={it['capturedAt']}"
        if ocr_txt:
            desc += f" OCR文字={ocr_txt[:220]}"
        content.append({"type": "text", "text": desc})
        content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})

    payload = {
        "model": env["LONGCAT_MODEL"],
        "max_tokens": 6000,
        "temperature": 0.2,
        "messages": [{"role": "user", "content": content}],
    }
    req = urllib.request.Request(
        env["LONGCAT_BASE_URL"] + "/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + env["LONGCAT_API_KEY"],
            "Content-Type": "application/json",
        },
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.loads(r.read().decode("utf-8"))
                msg = data["choices"][0]["message"]
                finish = data["choices"][0].get("finish_reason")
                raw_content = msg.get("content", "")
                parsed = extract_json_object(raw_content)
                if parsed and isinstance(parsed.get("items"), list):
                    return parsed
                print(f"  [WARN] bad JSON attempt {attempt+1} (finish={finish}, len={len(raw_content)}), retrying...", flush=True)
        except urllib.error.HTTPError as e:
            err = e.read().decode("utf-8", "ignore")[:240]
            print(f"  [HTTP {e.code}] attempt {attempt+1}: {err}", flush=True)
            if "security_audit_fail" in err or "security_error" in err:
                return {"__security_blocked__": True}
            time.sleep(3 * (attempt + 1))
        except Exception as e:
            print(f"  [ERR] attempt {attempt+1}: {e}", flush=True)
            time.sleep(2 * (attempt + 1))
    return None


def rebuild_search_index() -> None:
    months = load_json(DATA_DIR / "months.json", [])
    idx = []
    for m in months:
        for it in load_json(ITEMS_DIR / f"{m['key']}.json", []):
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
    parser = argparse.ArgumentParser(description="AI curation pipeline using GLM-OCR + LongCat-2.5")
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--limit", type=int, default=0, help="Max items per month (0 = all)")
    parser.add_argument("--batch-size", type=int, default=3, help="Images per LongCat call")
    parser.add_argument("--skip-ocr", action="store_true")
    parser.add_argument("--ocr-workers", type=int, default=4)
    parser.add_argument("--apply", action="store_true", help="Apply high-confidence results to titles/captions/events/series")
    args = parser.parse_args()

    env = load_env()
    target_months = [m.strip() for m in args.months.split(",") if m.strip()]
    if not target_months:
        raise SystemExit("Specify --months YYYY-MM[,YYYY-MM]")

    events: list[dict[str, Any]] = load_json(DATA_DIR / "events.json", [])
    series_list: list[dict[str, Any]] = load_json(DATA_DIR / "series.json", [])
    event_by_title = {e["title"]: e for e in events}
    alias_to_event: dict[str, dict[str, Any]] = {}
    for e in events:
        alias_to_event[e["title"].lower()] = e
        for a in e.get("aliases") or []:
            alias_to_event[str(a).lower()] = e
    known_events = list(event_by_title.keys())

    for ym in target_months:
        m_path = ITEMS_DIR / f"{ym}.json"
        if not m_path.exists():
            print(f"[SKIP] {ym} not found", flush=True)
            continue
        items: list[dict[str, Any]] = load_json(m_path, [])
        items.sort(key=lambda x: x["order"])
        target_items = items[: args.limit] if args.limit > 0 else items
        print(f"\n=== AI Curate {ym}: {len(target_items)} / {len(items)} items ===", flush=True)

        # Step 1: GLM-OCR with cache
        ocr_cache_path = OCR_CACHE_DIR / f"{ym}.json"
        ocr_map: dict[str, str] = load_json(ocr_cache_path, {})
        if not args.skip_ocr:
            need_ocr = [it for it in target_items if it["id"] not in ocr_map]
            if need_ocr:
                print(f"[OCR] running GLM-OCR for {len(need_ocr)} images...", flush=True)
                def _run_ocr(it: dict[str, Any]) -> tuple[str, str]:
                    p = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
                    if not p.exists():
                        return it["id"], ""
                    return it["id"], call_glm_ocr(env, p)
                done = 0
                with ThreadPoolExecutor(max_workers=args.ocr_workers) as ex:
                    for item_id, txt in ex.map(_run_ocr, need_ocr):
                        ocr_map[item_id] = txt
                        done += 1
                        if done % 15 == 0 or done == len(need_ocr):
                            save_json(ocr_cache_path, ocr_map)
                            print(f"  [OCR] {done}/{len(need_ocr)}", flush=True)

        # Step 2: LongCat-2.5 sliding batches with cache
        ai_cache_path = AI_CACHE_DIR / f"{ym}.json"
        ai_cache: dict[str, Any] = load_json(ai_cache_path, {"items": {}, "seriesGroups": []})

        bs = max(1, min(10, args.batch_size))
        prev_hint = ""
        for start in range(0, len(target_items), bs):
            batch = target_items[start : start + bs]
            missing = [it for it in batch if it["id"] not in ai_cache["items"]]
            if not missing:
                last_res = ai_cache["items"].get(batch[-1]["id"], {})
                prev_hint = f"{batch[-1]['catalogNo']} 标题={last_res.get('title','')} 事件={last_res.get('event','')}"
                continue

            print(f"[LONGCAT] {ym} batch {start+1}-{start+len(batch)} / {len(target_items)}...", flush=True)
            res = call_longcat_batch(env, ym, batch, ocr_map, events, prev_hint)
            # 遇到内容审核拦截时，自动降级为单张逐个识别，隔离敏感图而不丢掉同批正常图片
            if res and res.get("__security_blocked__") and len(batch) > 1:
                print(f"  [FALLBACK] batch hit security audit, splitting into single calls...", flush=True)
                merged_items: list[dict[str, Any]] = []
                for sub_idx, single_it in enumerate(batch):
                    sub_res = call_longcat_batch(env, ym, [single_it], ocr_map, events, prev_hint)
                    if sub_res and sub_res.get("__security_blocked__"):
                        print(f"  [BLOCKED] {single_it['catalogNo']} skipped by API audit", flush=True)
                        ai_cache["items"][single_it["id"]] = {
                            "title": "", "event": "", "caption": "", "isTreasure": False,
                            "confidence": 0.0, "ocrText": ocr_map.get(single_it["id"], "")[:200],
                            "skipped": "security_audit",
                        }
                        continue
                    if sub_res and sub_res.get("items"):
                        rec = sub_res["items"][0]
                        rec["index"] = sub_idx
                        merged_items.append(rec)
                res = {"items": merged_items, "seriesGroups": []}
            elif res and res.get("__security_blocked__"):
                print(f"  [BLOCKED] {batch[0]['catalogNo']} skipped by API audit", flush=True)
                ai_cache["items"][batch[0]["id"]] = {
                    "title": "", "event": "", "caption": "", "isTreasure": False,
                    "confidence": 0.0, "ocrText": ocr_map.get(batch[0]["id"], "")[:200],
                    "skipped": "security_audit",
                }
                save_json(ai_cache_path, ai_cache)
                continue
            if not res:
                print(f"  [WARN] batch {start+1} failed, skipping", flush=True)
                continue

            for rec in res.get("items", []):
                idx = rec.get("index")
                if not isinstance(idx, int) or idx < 0 or idx >= len(batch):
                    continue
                it = batch[idx]
                ev_name = str(rec.get("event") or "").strip()
                if ev_name and ev_name not in ("无", "其他", "未知", "日常乐子") and ev_name not in known_events:
                    known_events.append(ev_name)
                ai_cache["items"][it["id"]] = {
                    "title": str(rec.get("title") or "").strip(),
                    "event": ev_name,
                    "caption": str(rec.get("caption") or "").strip(),
                    "isTreasure": bool(rec.get("isTreasure", False)),
                    "confidence": float(rec.get("confidence") or 0.7),
                    "ocrText": ocr_map.get(it["id"], "")[:200],
                }

            for sg in res.get("seriesGroups", []):
                idxs = sg.get("indices") or []
                if not isinstance(idxs, list) or len(idxs) < 2:
                    continue
                valid = [batch[i]["id"] for i in idxs if isinstance(i, int) and 0 <= i < len(batch)]
                if len(valid) >= 2 and float(sg.get("confidence") or 0) >= 0.72:
                    ai_cache["seriesGroups"].append({
                        "itemIds": valid,
                        "title": str(sg.get("title") or "").strip(),
                        "caption": str(sg.get("caption") or "").strip(),
                        "confidence": float(sg.get("confidence") or 0.8),
                    })

            save_json(ai_cache_path, ai_cache)
            last_res = ai_cache["items"].get(batch[-1]["id"], {})
            prev_hint = f"{batch[-1]['catalogNo']} 标题={last_res.get('title','')} 事件={last_res.get('event','')}"

        # Step 3: Write aiDraft (and optionally --apply to real exhibition fields)
        item_map = {it["id"]: it for it in items}
        for it in items:
            draft = ai_cache["items"].get(it["id"])
            if not draft:
                continue
            if not it.get("aiDraft") or not draft.get("skipped"):
                it["aiDraft"] = {
                    "suggestedTitle": draft["title"],
                    "suggestedEvent": draft["event"],
                    "suggestedCaption": draft["caption"],
                    "confidence": draft["confidence"],
                    "ocrExcerpt": draft.get("ocrText", ""),
                }
            if draft.get("skipped"):
                continue
            if args.apply:
                if not it.get("title"):
                    it["title"] = draft["title"]
                if not it.get("caption"):
                    it["caption"] = draft["caption"]
                if draft.get("isTreasure") and not it.get("isTreasure"):
                    it["isTreasure"] = True
                ev_name = draft.get("event", "").strip()
                if ev_name and ev_name not in ("无", "其他", "未知", "日常乐子"):
                    # 优先通过标准名或 aliases 精确归一到已有常设专题
                    matched_ev = event_by_title.get(ev_name) or alias_to_event.get(ev_name.lower())
                    if not matched_ev:
                        for k_alias, ev_candidate in alias_to_event.items():
                            if k_alias and len(k_alias) >= 2 and k_alias in ev_name.lower():
                                matched_ev = ev_candidate
                                break
                    if matched_ev:
                        if matched_ev["id"] not in it["eventIds"]:
                            it["eventIds"].append(matched_ev["id"])
                        if it["id"] not in matched_ev["itemIds"]:
                            matched_ev["itemIds"].append(it["id"])

        if args.apply:
            existing_series_ids = {s["id"] for s in series_list}
            for s_idx, sg in enumerate(ai_cache.get("seriesGroups", []), start=1):
                ids = [iid for iid in sg["itemIds"] if iid in item_map]
                if len(ids) < 2:
                    continue
                if any(item_map[iid].get("seriesId") for iid in ids):
                    continue
                sid = f"SR-AI-{ym.replace('-','')}-{s_idx:03d}"
                if sid in existing_series_ids:
                    continue
                for pos, iid in enumerate(ids, start=1):
                    item_map[iid]["seriesId"] = sid
                    item_map[iid]["seriesOrder"] = pos
                series_list.append({
                    "id": sid,
                    "title": sg.get("title") or f"{ym} 连续组图 #{s_idx}",
                    "caption": sg.get("caption") or "AI 相邻窗口初筛合并，点击可切换翻页或连读。",
                    "ym": ym,
                    "itemIds": ids,
                    "eventIds": [],
                })
                existing_series_ids.add(sid)

        save_json(m_path, items)
        print(f"[SAVED] {ym}: {len(ai_cache['items'])} curated, {len(ai_cache['seriesGroups'])} series suggested", flush=True)

    # 只保留至少 2 件展品的 AI 专题，避免过于碎片化
    if args.apply:
        keep_events = [e for e in events if not e["id"].startswith("EV-AI-") or len(e["itemIds"]) >= 2]
        dropped_ids = {e["id"] for e in events} - {e["id"] for e in keep_events}
        if dropped_ids:
            for ym in target_months:
                mp = ITEMS_DIR / f"{ym}.json"
                if not mp.exists():
                    continue
                m_items = load_json(mp, [])
                for it in m_items:
                    it["eventIds"] = [eid for eid in it.get("eventIds", []) if eid not in dropped_ids]
                save_json(mp, m_items)
        save_json(DATA_DIR / "events.json", keep_events)
        save_json(DATA_DIR / "series.json", series_list)
        rebuild_search_index()
        print(f"[DONE] events={len(keep_events)}, series={len(series_list)}", flush=True)


if __name__ == "__main__":
    main()
