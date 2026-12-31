#!/usr/bin/env python3
"""
通用审校结果合并脚本（供 Antigravity / WorkBuddy / 人工批处理复用）。
用法：
  python scripts/merge_audit_results.py result_batch1.json [result_batch2.json ...]

功能：
  1. 原子更新 scripts/.ai_cache/longcat_audit/{ym}.json（供监控面板读取）
  2. 将 title / caption / keywords / addEvents / removeEvents 写入 public/data/items/{ym}.json
     （严格跳过 humanVerified: true、manual_revisions.json 与 PROTECTED_IDS_DEFAULT）
  3. 仅反向增量同步涉及月份的 public/data/events.json（不覆盖线上新建/改名/删除的专题）
  4. 重建 public/data/search-index.json（保留全部 keywords）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import longcat_audit as la

ROOT = SCRIPT_DIR.parent
CACHE_DIR = SCRIPT_DIR / ".ai_cache"
AUDIT_DIR = CACHE_DIR / "longcat_audit"
DATA_DIR = ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"


def merge_result_files(paths: list[str]) -> None:
    if not paths:
        raise SystemExit("Usage: python scripts/merge_audit_results.py <result.json> [...]")

    mr_path = CACHE_DIR / "manual_revisions.json"
    manual_revs = json.loads(mr_path.read_text(encoding="utf-8")) if mr_path.exists() else {}
    skip_ids = set(la.PROTECTED_IDS_DEFAULT) | set(manual_revs.keys())

    events = json.loads((DATA_DIR / "events.json").read_text(encoding="utf-8"))
    ev_by_title = {e["title"]: e for e in events}
    ev_by_id = {e["id"]: e for e in events}

    by_ym: dict[str, dict[str, dict[str, Any]]] = {}
    loaded_total = 0
    invalid_tags: list[tuple[str, str]] = []

    for p_str in paths:
        p = Path(p_str)
        if not p.exists():
            print(f"[MISS] {p}")
            continue
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            print(f"[SKIP] {p} is not a JSON object")
            continue
        for iid, rec in data.items():
            if not isinstance(rec, dict) or not iid.startswith("DT-") or len(iid) < 10:
                continue
            ym = f"{iid[3:7]}-{iid[7:9]}"
            for t in (rec.get("addEvents") or []) + (rec.get("removeEvents") or []):
                if t not in ev_by_title:
                    invalid_tags.append((iid, str(t)))
            by_ym.setdefault(ym, {})[iid] = rec
            loaded_total += 1

    if invalid_tags:
        print(f"[WARN] Ignored {len(invalid_tags)} tag(s) not in events.json: {invalid_tags[:10]}")

    touched_yms: list[str] = []
    applied_items = 0
    skipped_items = 0

    for ym, recs in sorted(by_ym.items()):
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            print(f"[WARN] Missing items file for {ym}")
            continue
        items = json.loads(mp.read_text(encoding="utf-8"))
        hv_ids = {it["id"] for it in items if it.get("humanVerified")}
        ym_skip = skip_ids | hv_ids

        ap = AUDIT_DIR / f"{ym}.json"
        audit_cache = json.loads(ap.read_text(encoding="utf-8")) if ap.exists() else {}

        for iid, rec in recs.items():
            if iid in ym_skip:
                continue
            if rec.get("skipped"):
                clean: dict[str, Any] = {"skipped": str(rec["skipped"])}
                skipped_items += 1
            else:
                clean = {
                    "changed": bool(rec.get("changed", True)),
                    "title": str(rec.get("title") or "").strip()[:26],
                    "caption": str(rec.get("caption") or "").strip()[:240],
                    "addEvents": [t for t in (rec.get("addEvents") or []) if t in ev_by_title],
                    "removeEvents": [t for t in (rec.get("removeEvents") or []) if t in ev_by_title],
                    "keywords": la._clean_keywords(rec.get("keywords")),
                    "reason": str(rec.get("reason") or "").strip()[:160],
                    "researchVerified": bool(rec.get("researchVerified", False)),
                    "searchQuery": str(rec.get("searchQuery") or "").strip()[:68],
                    "searchEngine": str(rec.get("searchEngine") or "workbuddy").strip()[:40],
                    "searchCached": False,
                    "searchHits": int(rec.get("searchHits") or (1 if rec.get("researchVerified") else 0)),
                }
            audit_cache[iid] = clean
        la.save_json(ap, audit_cache)

        changed_file = False
        for it in items:
            iid = it["id"]
            if iid in ym_skip:
                continue
            rec = recs.get(iid)
            if not rec or rec.get("skipped"):
                continue
            c = audit_cache[iid]
            if c.get("keywords") and not it.get("keywords"):
                it["keywords"] = c["keywords"]
                changed_file = True
            if c.get("changed"):
                if c.get("title"):
                    it["title"] = c["title"]
                    changed_file = True
                if c.get("caption"):
                    it["caption"] = c["caption"]
                    changed_file = True
                if c.get("keywords"):
                    merged_kws = list(dict.fromkeys([*(it.get("keywords") or []), *c["keywords"]]))[:6]
                    if merged_kws != list(it.get("keywords") or []):
                        it["keywords"] = merged_kws
                        changed_file = True
                cur_eids = [x for x in (it.get("eventIds") or []) if x in ev_by_id]
                for rm_t in c.get("removeEvents") or []:
                    eo = ev_by_title.get(rm_t)
                    if eo and eo["id"] in cur_eids:
                        cur_eids = [x for x in cur_eids if x != eo["id"]]
                        changed_file = True
                for add_t in c.get("addEvents") or []:
                    eo = ev_by_title.get(add_t)
                    if eo and eo["id"] not in cur_eids:
                        cur_eids.append(eo["id"])
                        changed_file = True
                if cur_eids != list(it.get("eventIds") or []):
                    it["eventIds"] = cur_eids
                    changed_file = True
            applied_items += 1
        if changed_file:
            la.save_json(mp, items)
            la.sync_events_for_month(ym, items, skip_ids)
            touched_yms.append(ym)

    if touched_yms:
        la.rebuild_search_index()

    print(
        f"MERGED_OK loaded={loaded_total} applied={applied_items} skipped={skipped_items} "
        f"touched_yms={len(touched_yms)} ({','.join(touched_yms)})"
    )


if __name__ == "__main__":
    merge_result_files(sys.argv[1:])
