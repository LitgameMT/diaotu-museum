#!/usr/bin/env python3
"""
弔图博物馆 · 2026 年度热词与当月泛二次元/梗文化词频分析脚本
方法论（遵循 F:/AI-sin/cn-corpus-2026-wordfreq/交接文档.md）:
  - 不搬运平台新闻热搜标题！
  - 从 B站动画/游戏/鬼畜/娱乐/生活/全站热门视频（标题+简介）+ 高赞热门评论 + 抖音免签名联想词
    采集当月真实 UGC 语料，
  - 用 5,600+ 条「梗 Wiki + 梗指南」精简词库做词频统计（tf / df），
  - 再由 LongCat-2.5 结合词频命中与真实热评语料，提炼 15 个「泛二次元 / 网络用语 / 梗文化」关键词！
  - 即使无 LLM（如 --no-llm 或 GitHub Actions 无 Key），也只输出语料真实词频命中的梗词，绝不退回新闻热榜。

运行方式:
  python scripts/fetch_hotwords.py
  python scripts/fetch_hotwords.py --no-llm
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
HOTWORDS_PATH = DATA_DIR / "hotwords.json"
LEXICON_COMPACT = PROJECT_ROOT / "scripts" / "data" / "meme_lexicon_compact.json"
ENV_FILE = PROJECT_ROOT / ".env.local"

CORPUS_DIR = Path(r"F:\AI-sin\cn-corpus-2026-wordfreq")
CSV_ANNUAL = CORPUS_DIR / "out" / "最终排名_2026流行词.csv"
CSV_YWJZ = CORPUS_DIR / "out" / "最终_咬文嚼字十大命中.csv"

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# 过于宽泛的日常通用词（即便在词典中出现也不宜霸占梗词榜）
GENERIC_NOISE = {
    "可以", "没有", "不是", "真的", "一个", "这个", "那个", "觉得", "现在", "开始", "因为", "所以", "但是",
    "还是", "视频", "评论", "点赞", "关注", "投币", "收藏", "大家", "我们", "你们", "他们", "自己", "什么",
    "怎么", "老师", "朋友", "世界", "时间", "问题", "事情", "感觉", "意思", "出来", "起来", "好看", "好玩",
    "可爱", "开心", "厉害", "不错", "加油", "中国", "日本", "美国", "韩国", "游戏", "动画", "音乐", "剧情",
    "角色", "官方", "版本", "更新", "活动", "玩家", "网友", "粉丝", "博主", "人类", "男人", "女人", "孩子",
    "妈妈", "爸爸", "哥哥", "姐姐", "弟弟", "妹妹", "兄弟", "姐妹", "男人", "女生", "男生", "小狗", "小猫",
    "学校", "大学", "公司", "老板", "赚钱", "吃饭", "睡觉", "上班", "回家", "手机", "电脑", "照片", "图片",
    "成功", "失败", "喜欢", "讨厌", "重要", "特别", "完全", "其实", "已经", "一直", "直接", "突然", "最后",
    "随便", "清楚", "普通人", "毕业", "表情包", "鬼畜", "小白", "愚人节", "新年", "生日", "过年", "冬天",
    "夏天", "早上", "晚上", "今天", "明天", "昨天", "知道", "希望", "发现", "好像", "确实", "原来",
}

# B 站泛二次元 & 亚文化核心分区
BILI_PARTITIONS = [
    (1, "动画区"),
    (4, "游戏区"),
    (119, "鬼畜区"),
    (129, "舞蹈区"),
    (5, "娱乐区"),
    (160, "生活区"),
    (0, "全站综合"),
]

# 抖音免签名搜索联想词种子（聚焦泛二次元与梗文化）
DOUYIN_SUG_SEEDS = ["二次元", "热梗", "抽象梗", "鬼畜", "原神", "鸣潮", "终末地", "星穹铁道", "梗"]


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


def fetch_json_url(url: str, headers: dict[str, str] | None = None, timeout: int = 16) -> Any:
    hdrs = {"User-Agent": UA, "Accept": "application/json"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def collect_bili_corpus(max_reply_videos: int = 48) -> tuple[list[dict[str, str]], list[str]]:
    """
    采集 B站泛二次元分区（动画/游戏/鬼畜/舞蹈/娱乐/生活/全站）热门视频的标题、简介与高赞评论语料。
    返回: (docs=[{"text":..., "src":..., "aid":..., "doc_id":...}], sample_comments)
    """
    docs: list[dict[str, str]] = []
    seen_aids: set[str] = set()
    reply_targets: list[tuple[str, str]] = []
    bili_hdr = {"Referer": "https://www.bilibili.com/"}

    for rid, part_name in BILI_PARTITIONS:
        url = (
            f"https://api.bilibili.com/x/web-interface/ranking/v2?rid={rid}&type=all"
            if rid > 0
            else "https://api.bilibili.com/x/web-interface/popular?ps=40&pn=1"
        )
        try:
            d = fetch_json_url(url, headers=bili_hdr, timeout=14)
            vlist = ((d.get("data") or {}).get("list") or [])[:45]
            for v in vlist:
                aid = str(v.get("aid") or "").strip()
                if not aid or aid in seen_aids:
                    continue
                seen_aids.add(aid)
                title = str(v.get("title") or "").strip()
                desc = str(v.get("desc") or "").strip()[:160]
                tname = str(v.get("tname") or part_name).strip()
                if title:
                    docs.append({
                        "doc_id": f"v-{aid}",
                        "src": part_name,
                        "sub": tname,
                        "kind": "标题简介",
                        "text": f"{title} {desc}".strip(),
                    })
                # 优先抓泛二次元分区的高赞评论（动画/游戏/鬼畜/舞蹈/娱乐）
                if rid in (1, 4, 119, 129, 5):
                    reply_targets.append((aid, part_name))
            time.sleep(0.18)
        except Exception as e:
            print(f"[WARN] B站{part_name}采集跳过: {e}", flush=True)

    # 采集高赞真实热评（最能产出网络用语与抽象新梗）
    comment_samples: list[str] = []
    for idx, (aid, part_name) in enumerate(reply_targets[:max_reply_videos]):
        try:
            url = f"https://api.bilibili.com/x/v2/reply/main?type=1&oid={aid}&mode=3&ps=20"
            d = fetch_json_url(url, headers=bili_hdr, timeout=10)
            replies = (d.get("data") or {}).get("replies") or []
            for rp in replies[:18]:
                msg = str(((rp.get("content") or {}).get("message")) or "").strip()
                msg = re.sub(r"\[[^\]]{1,12}\]", " ", msg)  # 去掉 B站表情包占位符
                msg = re.sub(r"\s+", " ", msg).strip()
                if len(msg) < 3:
                    continue
                docs.append({
                    "doc_id": f"v-{aid}",
                    "src": part_name,
                    "sub": part_name,
                    "kind": "热评",
                    "text": msg[:200],
                })
                if 5 <= len(msg) <= 45 and len(comment_samples) < 260:
                    comment_samples.append(f"[{part_name}] {msg}")
            if (idx + 1) % 12 == 0:
                time.sleep(0.35)
            else:
                time.sleep(0.12)
        except Exception:
            continue

    return docs, comment_samples


def collect_douyin_sug_corpus() -> list[dict[str, str]]:
    """抖音免签名搜索联想词（聚焦二次元/热梗/二游），不通则静默跳过。"""
    docs: list[dict[str, str]] = []
    seen: set[str] = set()
    for seed in DOUYIN_SUG_SEEDS:
        try:
            q = urllib.parse.quote(seed)
            url = f"https://www.douyin.com/aweme/v1/web/search/sug/?keyword={q}&source=normal_search"
            d = fetch_json_url(url, headers={"Referer": "https://www.douyin.com/"}, timeout=8)
            for item in (d.get("sug_list") or [])[:15]:
                w = str(item.get("content") or "").strip()
                if w and w not in seen:
                    seen.add(w)
                    docs.append({
                        "doc_id": f"dysug-{seed}",
                        "src": "抖音联想词",
                        "sub": seed,
                        "kind": "联想词",
                        "text": w,
                    })
            time.sleep(0.12)
        except Exception:
            continue
    return docs


def load_lexicon() -> list[dict[str, Any]]:
    data = load_json(LEXICON_COMPACT, [])
    if isinstance(data, list) and data:
        return data
    fallback_path = CORPUS_DIR / "meme_lexicon_2026.json"
    if fallback_path.exists():
        raw = load_json(fallback_path, {})
        out = []
        for it in (raw.get("items") or []):
            if it.get("tier") == "noise":
                continue
            w = str(it.get("word") or "").strip()
            if 2 <= len(w) <= 12:
                out.append({"w": w, "v": list(it.get("variants") or [])[:5], "k": it.get("kind", "")})
        return out
    return []


def compute_lexicon_wordfreq(
    docs: list[dict[str, str]],
    lexicon: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    基于梗词库对采集语料做词频统计（tf = 总命中次数，df = 跨视频/联想词组覆盖数）。
    返回按综合权重排序的候选列表。
    """
    # 先把所有文本按 lower 预拼好供快速子串筛选，避免逐词扫描数千条 doc 过慢
    norm_docs = [
        (d["doc_id"], d["src"], d["kind"], d["text"].lower())
        for d in docs
        if d.get("text")
    ]
    full_blob = "\n".join(t for _, _, _, t in norm_docs)

    results: list[dict[str, Any]] = []
    for entry in lexicon:
        word = str(entry.get("w") or "").strip()
        if not word or word in GENERIC_NOISE or len(word) < 2:
            continue
        forms = [word] + [str(v).strip() for v in (entry.get("v") or []) if str(v).strip()]
        # 去重保持顺序
        uniq_forms: list[str] = []
        for f in forms:
            fl = f.lower()
            if len(fl) >= 2 and fl not in GENERIC_NOISE and fl not in uniq_forms:
                uniq_forms.append(fl)
        # 快速过滤：全语料一次没出现的词直接跳过
        hit_forms = [f for f in uniq_forms if f in full_blob]
        if not hit_forms:
            continue

        tf = 0
        doc_ids: set[str] = set()
        src_counter: Counter[str] = Counter()
        kind_counter: Counter[str] = Counter()
        sample = ""
        for doc_id, src, kind, txt in norm_docs:
            cnt = 0
            for f in hit_forms:
                c = txt.count(f)
                if c > 0:
                    cnt += c
            if cnt > 0:
                tf += cnt
                doc_ids.add(doc_id)
                src_counter[src] += cnt
                kind_counter[kind] += cnt
                if not sample and 4 <= len(txt) <= 80:
                    sample = txt

        df = len(doc_ids)
        # 过滤只在一个视频评论区刷屏的噪音
        if tf < 2 or df < 1:
            continue
        # 若只是纯英文两字母缩写（如 gg/bb/ok/id）且命中太少易误报，跳过
        if re.fullmatch(r"[a-z]{1,2}", word.lower()):
            continue

        top_src = src_counter.most_common(1)[0][0] if src_counter else "语料"
        # 泛二次元与跨视频覆盖权重：更偏向在多个视频里被反复讨论的梗词
        weight = df * 3 + min(tf, df * 4)
        results.append({
            "word": word,
            "tf": tf,
            "df": df,
            "score": tf,
            "weight": weight,
            "top_src": top_src,
            "title_hits": kind_counter.get("标题简介", 0),
            "reply_hits": kind_counter.get("热评", 0),
            "sug_hits": kind_counter.get("联想词", 0),
            "lex_kind": entry.get("k", ""),
            "sample": sample[:60],
        })

    results.sort(key=lambda x: (x["weight"], x["df"], x["tf"]), reverse=True)
    return results


def _call_longcat_distill(env: dict[str, str], prompt: str) -> list[dict[str, Any]]:
    key = env.get("LONGCAT_API_KEY", "")
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model = env.get("LONGCAT_MODEL", "LongCat-2.5")
    if not key:
        return []
    body = json.dumps({
        "model": model,
        "max_tokens": 8000,
        "temperature": 0.25,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    req = urllib.request.Request(
        base + "/chat/completions",
        data=body,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
    )
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=160) as r:
                d = json.loads(r.read().decode("utf-8"))
                txt = (d["choices"][0]["message"].get("content") or "").strip()
                txt = re.sub(r"^```(?:json)?\s*", "", txt)
                txt = re.sub(r"\s*```$", "", txt)
                m = re.search(r"\[[\s\S]*\]", txt)
                if m:
                    arr = json.loads(m.group(0))
                    out = []
                    for item in arr:
                        w = str(item.get("word") or "").strip()
                        if not w or len(w) > 12:
                            continue
                        out.append({
                            "rank": len(out) + 1,
                            "word": w,
                            "score": int(item.get("score") or 0),
                            "tag": str(item.get("tag") or "梗文化").strip()[:8],
                            "source": str(item.get("source") or "语料词频").strip()[:10],
                            "note": str(item.get("note") or "").strip()[:56],
                        })
                        if len(out) >= 15:
                            break
                    if len(out) >= 8:
                        return out
        except Exception as e:
            print(f"[WARN] LongCat distill attempt {attempt+1} failed: {e}", flush=True)
            if attempt == 0:
                time.sleep(3.0)
    return []


def distill_keywords_from_corpus(
    env: dict[str, str],
    freq_hits: list[dict[str, Any]],
    comment_samples: list[str],
    ym_label: str,
    total_chars: int,
) -> tuple[list[dict[str, Any]], str]:
    hit_lines = "\n".join(
        f"{i+1}. 「{h['word']}」 | 总频 {h['tf']} 次 / 跨 {h['df']} 视频 | 标题{h['title_hits']}·热评{h['reply_hits']}·联想{h['sug_hits']} | 主源:{h['top_src']}"
        for i, h in enumerate(freq_hits[:55])
    )
    cmt_lines = "\n".join(f"- {c}" for c in comment_samples[:120])

    prompt = (
        f"你是「弔图博物馆」的泛二次元与中文互联网梗文化词频研究员。\n"
        f"以下是 **{ym_label}** 从 B站动画/游戏/鬼畜/舞蹈/娱乐/生活区热门视频标题简介 + 高赞真实网友热评 + 抖音二次元联想词 采集的真实语料（约 {total_chars:,} 字符）：\n\n"
        "【A. 5,625 条梗词库硬词频命中 Top 55】\n"
        f"{hit_lines if hit_lines else '（词库暂无高置信命中）'}\n\n"
        "【B. 本月高赞网友热评采样（供挖掘词库尚未收录的新梗/网络用语）】\n"
        f"{cmt_lines[:3800]}\n\n"
        "请严格按照以下准则，从 A 的真实词频与 B 的网友讨论中筛选并提炼 **15 个关键词**：\n"
        "1. **必须是简短关键词 / 梗名 / 网络用语（2~8 字）**，绝不要写成新闻长标题或完整句子！\n"
        "2. **强倾向泛二次元、二游/游戏梗、鬼畜二创、抽象梗、网络流行用语**；剔除时政、社会案件、体育赛程通稿、日常普通动词。\n"
        "3. **保留真实热度信息**：优先选 A 中跨视频覆盖高（df 高）的真梗词，也可补充 B 热评中明显刷屏但词库漏收的新梗（此时 score 填估算讨论热度 0 即可，tag 标「新热梗」）。\n"
        "4. note 字段简明说明该词在本月语料中网友都在聊什么或梗义（12~34 字），若有频次数据请自然写上如「命中 18 次 / 9 视频」。\n\n"
        "严格只输出纯 JSON 数组，不要 markdown 围栏：\n"
        '[{"word":"关键词","score":18,"tag":"抽象梗/二游圈/鬼畜区/网络用语/泛二次元/新热梗","source":"动画区/游戏区/鬼畜区/热评高频/抖音联想","note":"12~34字说明梗义或讨论语境"}]'
    )

    items = _call_longcat_distill(env, prompt)
    if not items:
        return [], ""

    # 若 AI 输出的词在硬词频里存在，回填精确 tf 分数防止模型编数字
    tf_map = {h["word"].lower(): h for h in freq_hits}
    for idx, it in enumerate(items, start=1):
        it["rank"] = idx
        h = tf_map.get(it["word"].lower())
        if h:
            it["score"] = h["tf"]
            if f"{h['tf']}" not in it["note"]:
                it["note"] = f"命中 {h['tf']} 次（跨 {h['df']} 视频）· {it['note']}"[:60]
    return items, f"{env.get('LONGCAT_MODEL', 'LongCat-2.5')} 语料提炼"


def build_pure_wordfreq_items(freq_hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """无 LLM 时的纯词频输出：只出真正的梗词词频排行，绝不搬运新闻热搜！"""
    out: list[dict[str, Any]] = []
    for h in freq_hits:
        w = h["word"]
        if len(w) < 2 or len(w) > 10:
            continue
        tag = "二游/梗" if h["reply_hits"] >= h["title_hits"] else "语料高频"
        if h["lex_kind"] == "new":
            tag = "新梗"
        elif h["lex_kind"] == "old":
            tag = "经典梗"
        out.append({
            "rank": len(out) + 1,
            "word": w,
            "score": h["tf"],
            "tag": tag,
            "source": h["top_src"],
            "note": f"语料命中 {h['tf']} 次（跨 {h['df']} 视频 · 标题 {h['title_hits']} / 热评 {h['reply_hits']}）",
        })
        if len(out) >= 15:
            break
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Analyze monthly ACG/meme corpus keyword frequencies")
    parser.add_argument("--no-llm", action="store_true", help="Pure lexicon word-frequency without LongCat")
    parser.add_argument("--ym", type=str, default=datetime.now().strftime("%Y-%m"))
    parser.add_argument("--max-reply-videos", type=int, default=90)
    args = parser.parse_args()

    env = load_env()
    existing = load_json(HOTWORDS_PATH, {})
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    annual = build_annual_from_csv(existing.get("annual"))

    y, mo = args.ym.split("-")
    ym_label = f"{int(y)}年{int(mo)}月"
    print(f"[CORPUS] Collecting ACG/meme UGC corpus for {ym_label}...", flush=True)

    bili_docs, comment_samples = collect_bili_corpus(max_reply_videos=args.max_reply_videos)
    dy_docs = collect_douyin_sug_corpus()
    all_docs = bili_docs + dy_docs
    total_chars = sum(len(d.get("text") or "") for d in all_docs)
    n_titles = sum(1 for d in bili_docs if d["kind"] == "标题简介")
    n_replies = sum(1 for d in bili_docs if d["kind"] == "热评")
    print(
        f"[CORPUS] Collected {len(all_docs)} texts ({total_chars:,} chars): "
        f"B站视频={n_titles}, B站热评={n_replies}, 抖音联想={len(dy_docs)}",
        flush=True,
    )

    lexicon = load_lexicon()
    freq_hits = compute_lexicon_wordfreq(all_docs, lexicon) if lexicon else []
    print(f"[FREQ] Lexicon size={len(lexicon)}, matched meme keywords={len(freq_hits)}", flush=True)
    if freq_hits:
        preview = ", ".join(f"{h['word']}({h['tf']})" for h in freq_hits[:18])
        print(f"[FREQ] Top hits: {preview}", flush=True)

    sources_used = [f"B站泛二次元({n_titles}视频/{n_replies}热评)"]
    if dy_docs:
        sources_used.append(f"抖音联想({len(dy_docs)})")
    sources_used.append(f"梗词库({len(lexicon)})")
    sources_used.append(f"语料{total_chars // 10000:.1f}万字")

    items: list[dict[str, Any]] = []
    if not args.no_llm and (freq_hits or comment_samples):
        items, llm_label = distill_keywords_from_corpus(env, freq_hits, comment_samples, ym_label, total_chars)
        if items:
            sources_used.append(llm_label)
    if not items and freq_hits:
        items = build_pure_wordfreq_items(freq_hits)
        sources_used.append("纯词频统计")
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
            "sources": sources_used,
            "items": items,
        },
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    HOTWORDS_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[DONE] Saved {HOTWORDS_PATH}: monthly={len(items)} ({' · '.join(sources_used)})", flush=True)


if __name__ == "__main__":
    main()
