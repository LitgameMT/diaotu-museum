#!/usr/bin/env python3
"""
弔图博物馆 · 2026 年度热词与当月热词自动抓取脚本
参考文档: F:/AI-sin/cn-corpus-2026-wordfreq/交接文档.md

运行方式:
  python scripts/fetch_hotwords.py                  # 生成/更新 public/data/hotwords.json
  python scripts/fetch_hotwords.py --no-llm         # 仅抓公开热榜，不调用 LongCat 提炼
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
HOTWORDS_PATH = DATA_DIR / "hotwords.json"
ENV_FILE = PROJECT_ROOT / ".env.local"

CORPUS_DIR = Path(r"F:\AI-sin\cn-corpus-2026-wordfreq")
CSV_ANNUAL = CORPUS_DIR / "out" / "最终排名_2026流行词.csv"
CSV_YWJZ = CORPUS_DIR / "out" / "最终_咬文嚼字十大命中.csv"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def load_env() -> dict[str, str]:
    env = dict(os.environ)
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env.setdefault(k.strip(), v.strip())
    return env


def load_json(path: Path, default: Any) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
    return default


def build_annual_from_csv(existing: dict[str, Any] | None) -> dict[str, Any]:
    if not CSV_ANNUAL.exists():
        if existing and existing.get("items"):
            return existing
        return {
            "label": "26年年度热词",
            "period": "2026 全年",
            "source": "cn-corpus-2026-wordfreq",
            "corpusNote": "语料 424.1 万字符（主口径 276.4 万）",
            "items": [],
            "yaowenjiaozi": [],
        }

    items: list[dict[str, Any]] = []
    with CSV_ANNUAL.open("r", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            word = (row.get("词") or "").strip()
            if not word:
                continue
            rank = int(row.get("排名") or len(items) + 1)
            score = int(float(row.get("主口径") or 0))
            dy = int(float(row.get("抖音") or 0))
            title = int(float(row.get("标题/简介") or 0))
            cmt = int(float(row.get("评论") or 0))
            tier = (row.get("层级") or "").strip()
            src_tag = "抖音主导" if dy > score * 0.45 else ("B站主导" if dy < score * 0.1 else "双端共热")
            items.append({
                "rank": rank,
                "word": word,
                "score": score,
                "tag": tier or src_tag,
                "source": src_tag,
                "note": f"主口径 {score} 次（标题 {title} · 评论 {cmt} · 抖音 {dy}）",
            })
            if len(items) >= 30:
                break

    ywjz: list[dict[str, Any]] = []
    if CSV_YWJZ.exists():
        with CSV_YWJZ.open("r", encoding="utf-8-sig", newline="") as f:
            for idx, row in enumerate(csv.DictReader(f), start=1):
                word = (row.get("流行语") or "").strip()
                if not word:
                    continue
                score = int(float(row.get("主口径") or 0))
                with_dm = int(float(row.get("含弹幕") or 0))
                ywjz.append({
                    "rank": idx,
                    "word": word,
                    "score": score,
                    "tag": "咬文嚼字",
                    "source": "《咬文嚼字》十大流行语",
                    "note": f"主口径 {score} 次（含弹幕 {with_dm} 次）" if score > 0 else "偏政策/产业语汇，UGC 较少出现",
                })

    return {
        "label": "26年年度热词",
        "period": "2026 年度实测（快照 2026-12-03）",
        "source": "B站 + 抖音 + 知乎 + 梗Wiki 7,287 词库",
        "corpusNote": "语料 424.1 万字符（主口径 276.4 万），词库种子 + 共现邻域法实测",
        "items": items,
        "yaowenjiaozi": ywjz,
    }


def fetch_json_url(url: str, headers: dict[str, str] | None = None, timeout: int = 18) -> Any:
    hdrs = {"User-Agent": UA, "Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def fetch_zhihu_hot(limit: int = 30) -> list[dict[str, str]]:
    try:
        d = fetch_json_url(f"https://api.zhihu.com/topstory/hot-lists/total?limit={limit}")
        out = []
        for x in (d.get("data") or [])[:limit]:
            t = x.get("target") or {}
            title = str(t.get("title") or "").strip()
            if title:
                out.append({"title": title, "source": "知乎热榜", "url": f"https://www.zhihu.com/question/{t.get('id', '')}" if t.get("id") else ""})
        return out
    except Exception as e:
        print(f"[WARN] zhihu hot failed: {e}", flush=True)
        return []


def fetch_bili_popular(limit: int = 30) -> list[dict[str, str]]:
    try:
        d = fetch_json_url(
            f"https://api.bilibili.com/x/web-interface/popular?ps={limit}&pn=1",
            headers={"Referer": "https://www.bilibili.com/"},
        )
        out = []
        for x in ((d.get("data") or {}).get("list") or [])[:limit]:
            title = str(x.get("title") or "").strip()
            bvid = str(x.get("bvid") or "").strip()
            if title:
                out.append({
                    "title": title,
                    "source": "B站热门",
                    "url": f"https://www.bilibili.com/video/{bvid}" if bvid else "",
                })
        return out
    except Exception as e:
        print(f"[WARN] bili popular failed: {e}", flush=True)
        return []


def fetch_douyin_hot(limit: int = 25) -> list[dict[str, str]]:
    try:
        d = fetch_json_url(
            "https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383",
            headers={"Referer": "https://www.douyin.com/hot"},
        )
        out = []
        for x in ((d.get("data") or {}).get("word_list") or [])[:limit]:
            w = str(x.get("word") or "").strip()
            if w:
                out.append({"title": w, "source": "抖音热榜", "url": f"https://www.douyin.com/search/{w}"})
        return out
    except Exception as e:
        print(f"[INFO] douyin direct skipped (needs cookie): {e}", flush=True)
        return []


def extract_with_zhipu_search(env: dict[str, str], ym_label: str) -> list[dict[str, str]]:
    key = env.get("ZHIPU_API_KEY", "")
    if not key:
        return []
    out = []
    for q in [f"{ym_label} 网络热梗 流行语", f"{ym_label} B站 抖音 热门梗"]:
        try:
            body = json.dumps({"search_query": q, "search_engine": "search_std", "count": 5}).encode("utf-8")
            req = urllib.request.Request(
                "https://open.bigmodel.cn/api/paas/v4/web_search",
                data=body,
                headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=20) as r:
                d = json.loads(r.read().decode("utf-8", "ignore"))
                for sr in d.get("search_result") or []:
                    title = str(sr.get("title") or "").strip()
                    content = str(sr.get("content") or "").strip()[:180]
                    if title:
                        out.append({"title": f"{title} — {content}", "source": "联网检索", "url": str(sr.get("link") or "")})
        except Exception as e:
            print(f"[WARN] web_search failed: {e}", flush=True)
    return out


def _call_longcat_distill(env: dict[str, str], prompt: str) -> list[dict[str, Any]]:
    import time
    key = env.get("LONGCAT_API_KEY", "")
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model = env.get("LONGCAT_MODEL", "LongCat-2.5")
    if not key:
        return []
    body = json.dumps({
        "model": model,
        "max_tokens": 8000,
        "temperature": 0.3,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    req = urllib.request.Request(
        base + "/chat/completions",
        data=body,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=150) as r:
                d = json.loads(r.read().decode("utf-8"))
                txt = (d["choices"][0]["message"].get("content") or "").strip()
                txt = re.sub(r"^```(?:json)?\s*", "", txt)
                txt = re.sub(r"\s*```$", "", txt)
                m = re.search(r"\[[\s\S]*\]", txt)
                if m:
                    arr = json.loads(m.group(0))
                    results = [
                        {
                            "rank": idx,
                            "word": str(item.get("word") or "").strip(),
                            "tag": str(item.get("tag") or "热议").strip(),
                            "source": str(item.get("source") or "热榜聚合").strip(),
                            "note": str(item.get("note") or "").strip(),
                        }
                        for idx, item in enumerate(arr[:18], start=1)
                        if str(item.get("word") or "").strip()
                    ]
                    if len(results) >= 8:
                        return results
        except Exception as e:
            print(f"[WARN] LongCat distill attempt {attempt+1} failed: {e}", flush=True)
            if attempt == 0:
                time.sleep(3.0)
    return []


def _call_zhipu_distill(env: dict[str, str], prompt: str) -> list[dict[str, Any]]:
    import time
    zhipu_key = env.get("ZHIPU_API_KEY", "")
    if not zhipu_key:
        return []
    for attempt, mname in enumerate(["glm-4v-flash", "glm-4.6v-flash", "glm-4v-flash"]):
        try:
            payload: dict[str, Any] = {
                "model": mname,
                "max_tokens": 1800,
                "temperature": 0.3,
                "messages": [{"role": "user", "content": prompt}],
            }
            if mname == "glm-4.6v-flash":
                payload["thinking"] = {"type": "disabled"}
            req = urllib.request.Request(
                "https://open.bigmodel.cn/api/paas/v4/chat/completions",
                data=json.dumps(payload).encode("utf-8"),
                headers={"Authorization": "Bearer " + zhipu_key, "Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=40) as r:
                d = json.loads(r.read().decode("utf-8"))
                txt = (d["choices"][0]["message"].get("content") or "").strip()
                m = re.search(r"\[[\s\S]*\]", txt)
                if m:
                    arr = json.loads(m.group(0))
                    results = [
                        {
                            "rank": idx,
                            "word": str(item.get("word") or "").strip(),
                            "tag": str(item.get("tag") or "热议").strip(),
                            "source": str(item.get("source") or "热榜聚合").strip(),
                            "note": str(item.get("note") or "").strip(),
                        }
                        for idx, item in enumerate(arr[:18], start=1)
                        if str(item.get("word") or "").strip()
                    ]
                    if len(results) >= 8:
                        return results
        except Exception as e:
            print(f"[WARN] Zhipu distill attempt {attempt+1} failed: {e}", flush=True)
            time.sleep(3.0 * (attempt + 1))
    return []


def distill_with_llm(
    env: dict[str, str],
    raw_entries: list[dict[str, str]],
    ym_label: str,
    provider: str = "longcat",
) -> tuple[list[dict[str, Any]], str]:
    if not raw_entries:
        return [], ""
    sample_lines = "\n".join(f"{i+1}. [{e['source']}] {e['title'][:90]}" for i, e in enumerate(raw_entries[:75]))
    prompt = (
        f"你是中文互联网热梗研究者。以下是 {ym_label} 实时抓取的知乎热榜、B站热门、抖音热榜与联网热梗检索摘录：\n"
        f"{sample_lines}\n\n"
        "请从中提炼出 **15 个最有传播度、适合收入「弔图博物馆」的当月热词/热梗/圈层热门话题短语**（每个 2~10 字，优先保留梗感强、二次元/游戏/体育/科技/生活趣事、网络讨论度高、能反映当月时代切片的词；**必须剔除火灾爆炸伤亡等沉重事故新闻与硬性通稿**）。\n"
        "严格只输出纯 JSON 数组，不要 markdown 围栏：\n"
        '[{"word":"词名","source":"B站热门/知乎热榜/抖音热榜/联网检索","tag":"热梗或话题","note":"15~32字简明背景说明"}]'
    )

    order = ["longcat", "zhipu"] if provider == "longcat" else ["zhipu", "longcat"]
    for p in order:
        if p == "longcat":
            res = _call_longcat_distill(env, prompt)
            if res:
                return res, f"{env.get('LONGCAT_MODEL', 'LongCat-2.5')} 提炼"
        else:
            res = _call_zhipu_distill(env, prompt)
            if res:
                return res, "智谱 GLM 兜底提炼"
    return [], ""


BLOCK_WORDS = ("爆炸", "遇难", "身亡", "死", "事故调查", "坠机", "火灾", "地震")


def fallback_clean_items(raw_entries: list[dict[str, str]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for e in raw_entries:
        if any(bw in e["title"] for bw in BLOCK_WORDS):
            continue
        title = re.sub(r"【[^】]*】|《|》|\s+", " ", e["title"]).strip()
        short = title[:16] + ("…" if len(title) > 16 else "")
        if not short or short in seen:
            continue
        seen.add(short)
        out.append({
            "rank": len(out) + 1,
            "word": short,
            "tag": "热榜",
            "source": e["source"],
            "note": e["title"][:48],
            "url": e.get("url", ""),
        })
        if len(out) >= 15:
            break
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-llm", action="store_true")
    parser.add_argument("--provider", choices=["longcat", "zhipu"], default="longcat", help="Primary LLM provider (default: longcat)")
    parser.add_argument("--ym", type=str, default="2026-12")
    args = parser.parse_args()

    env = load_env()
    existing = load_json(HOTWORDS_PATH, {})
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    annual = build_annual_from_csv(existing.get("annual"))

    y, mo = args.ym.split("-")
    ym_label = f"{int(y)}年{int(mo)}月"
    print(f"[FETCH] Gathering hotwords for {ym_label}...", flush=True)

    zhihu = fetch_zhihu_hot(25)
    bili = fetch_bili_popular(25)
    douyin = fetch_douyin_hot(20)
    web = extract_with_zhipu_search(env, ym_label) if not args.no_llm else []

    sources_used = []
    if bili:
        sources_used.append(f"B站热门({len(bili)})")
    if zhihu:
        sources_used.append(f"知乎热榜({len(zhihu)})")
    if douyin:
        sources_used.append(f"抖音热榜({len(douyin)})")
    if web:
        sources_used.append(f"联网热梗检索({len(web)})")

    raw_all = douyin + bili + web + zhihu
    items: list[dict[str, Any]] = []
    if not args.no_llm and raw_all:
        items, llm_label = distill_with_llm(env, raw_all, ym_label, provider=args.provider)
        if items:
            sources_used.append(llm_label or "AI 提炼")
    if not items:
        items = fallback_clean_items(raw_all)
    if not items and existing.get("monthly", {}).get("items"):
        items = existing["monthly"]["items"]

    data = {
        "updatedAt": now_str,
        "annual": annual,
        "monthly": {
            "label": f"{y[-2:]}年{int(mo)}月月度热词",
            "ym": args.ym,
            "updatedAt": now_str,
            "paused": False,
            "sources": sources_used or ["本地快照"],
            "items": items,
        },
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    HOTWORDS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[DONE] Saved {HOTWORDS_PATH}: annual={len(annual.get('items', []))}, monthly={len(items)} ({', '.join(sources_used)})", flush=True)


if __name__ == "__main__":
    main()
