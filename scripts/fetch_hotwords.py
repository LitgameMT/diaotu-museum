#!/usr/bin/env python3
"""
弔图博物馆 · 2026 年度热词与「本月新词速递」近一月语料闭环脚本
核心能力：
  1. 绝不搬运平台新闻热搜标题！
  2. 近 1 个月互联网泛二次元/梗文化真实语料池（scripts/data/corpus_pool/{ym}.jsonl）：
     - B站「每周必看」近 5 期（覆盖过去 ~35 天破圈爆款视频 + 简介 + 抽样高赞热评）；
     - B站 WBI 时间窗搜索（pubtime_begin_s = window_start ~ now，精准采集 11.23 以来新梗/二创/二游视频 + 热评）；
     - B站 6 大泛二次元分区榜 + 全站热门多页 + 高赞热门评论；
     - 抖音免签名二次元/热梗/二游搜索联想词（补全 webapp 参数已直连打通）；
     - 智谱 web_search 近 1 个月全网新梗雷达（search_pro_quark 优先，补全抖音/小红书/微博盲区）。
  3. 精细化词频引擎：
     - 启用词级 stop_forms（变体过滤 + 字符区间屏蔽）；
     - 全局按词长降序最长匹配消重（Non-overlapping Longest-Match）；
     - 短 ASCII 缩写词边界校验、纯数字/文件后缀/泛变体过滤。
  4. 「本月新词速递」老词拦截 + 智谱联网起源年份核验：
     - 结合 evergreen_blacklist.json、词库首次年份 y / 年月 d / 基准 hits、跨月快照拦截老词；
     - 对待上榜/待入库的未知新词调智谱 web_search（独立热词缓存与账本，绝不干扰馆藏审校）
       查证「什么梗 + 出自哪一年」，再由 LongCat-2.5 结合搜索摘要裁决真假新梗与准确梗义！
  5. LongCat-2.5 大额度分批挖掘（max_tokens=32000，2 路温和并发）+ 二次回完整语料池精确计数闭环。

运行方式:
  python scripts/fetch_hotwords.py --ym 2026-12 --window-start 2026-11-23 --web-corpus
  python scripts/fetch_hotwords.py --ym 2026-12 --skip-collect
  python scripts/fetch_hotwords.py --no-llm --no-search
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
HOTWORDS_PATH = DATA_DIR / "hotwords.json"

SCRIPT_DATA_DIR = PROJECT_ROOT / "scripts" / "data"
LEXICON_COMPACT = SCRIPT_DATA_DIR / "meme_lexicon_compact.json"
BLACKLIST_PATH = SCRIPT_DATA_DIR / "evergreen_blacklist.json"
REVIVED_WATCHLIST_PATH = SCRIPT_DATA_DIR / "revived_watchlist.json"
DISCOVERED_PATH = SCRIPT_DATA_DIR / "discovered_candidates.json"
POOL_DIR = SCRIPT_DATA_DIR / "corpus_pool"
SNAPSHOT_DIR = SCRIPT_DATA_DIR / "snapshots"
AI_CACHE_DIR = PROJECT_ROOT / "scripts" / ".ai_cache"
# 热词专用缓存与账本，避免与后台 longcat_audit.py 并发写入冲突
HW_SEARCH_CACHE_PATH = AI_CACHE_DIR / "hotwords_search_cache.json"
HW_SEARCH_USAGE_PATH = AI_CACHE_DIR / "hotwords_search_usage.json"
SHARED_SEARCH_CACHE_READONLY = AI_CACHE_DIR / "search_cache.json"
ENV_FILE = PROJECT_ROOT / ".env.local"

CORPUS_DIR = Path(r"F:\AI-sin\cn-corpus-2026-wordfreq")
CSV_ANNUAL = CORPUS_DIR / "out" / "最终排名_2026流行词.csv"
CSV_YWJZ = CORPUS_DIR / "out" / "最终_咬文嚼字十大命中.csv"

ZHIPU_SEARCH_URL = "https://open.bigmodel.cn/api/paas/v4/web_search"
DEFAULT_CORPUS_ENGINES = ["search_pro_quark", "search_std", "search_pro"]
DEFAULT_VERIFY_ENGINES = ["search_std", "search_pro_quark", "search_pro"]

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36"
)

CST_TZ = timezone(timedelta(hours=8))
MAX_POOL_DOCS = 14000
LONGCAT_MAX_TOKENS = 32000

MIXIN_KEY_ENC_TAB = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
    27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
    37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
    22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
]

# 过于宽泛的日常通用词（即便在词典中出现也不宜霸占梗词榜）
GENERIC_NOISE = {
    "可以", "没有", "不是", "真的", "一个", "这个", "那个", "觉得", "现在", "开始", "因为", "所以", "但是",
    "还是", "视频", "评论", "点赞", "关注", "投币", "收藏", "大家", "我们", "你们", "他们", "自己", "什么",
    "怎么", "老师", "朋友", "世界", "时间", "问题", "事情", "感觉", "意思", "出来", "起来", "好看", "好玩",
    "可爱", "开心", "厉害", "不错", "加油", "中国", "日本", "美国", "韩国", "游戏", "动画", "音乐", "剧情",
    "角色", "官方", "版本", "更新", "活动", "玩家", "网友", "粉丝", "博主", "人类", "男人", "女人", "孩子",
    "妈妈", "爸爸", "哥哥", "姐姐", "弟弟", "妹妹", "兄弟", "姐妹", "女生", "男生", "小狗", "小猫",
    "学校", "大学", "公司", "老板", "赚钱", "吃饭", "睡觉", "上班", "回家", "手机", "电脑", "照片", "图片",
    "成功", "失败", "喜欢", "讨厌", "重要", "特别", "完全", "其实", "已经", "一直", "直接", "突然", "最后",
    "随便", "清楚", "普通人", "毕业", "表情包", "鬼畜", "小白", "愚人节", "新年", "生日", "过年", "冬天",
    "夏天", "早上", "晚上", "今天", "明天", "昨天", "知道", "希望", "发现", "好像", "确实", "原来",
    "哈哈", "哈哈哈", "呜呜", "啊啊", "哦哦", "好的", "可以的", "谢谢", "感谢", "对不起", "不好意思",
    "什么鬼", "真的假的", "怎么回事", "为什么", "要不要", "能不能", "是不是", "有没有", "up主", "UP主",
    "沙县小吃", "大小姐", "及时止损", "坐姿", "蛤蟆", "运镜", "法老", "包工头", "烧心", "我也认",
    "世界巡演", "奥德赛", "钝感", "二次元", "热梗", "抽象梗", "梗指南", "网络热梗", "流行语", "表情",
    "皮肤", "地图", "主播", "弹幕", "画面", "特效", "台词", "配音", "BGM", "bgm", "建模", "画质",
    "剧情党", "男主", "女主", "反派", "主角", "配角", "第一集", "第二集", "结局", "伏笔", "彩蛋",
    "推荐", "安利", "宝藏", "神作", "神仙", "大佬", "兄弟们", "姐妹们", "家人们", "同学们", "老哥",
    "老铁", "宝宝", "老婆", "老公", "女儿", "儿子", "猫猫", "狗狗", "小伙", "姑娘", "小姐", "先生",
    "学校里", "宿舍", "教室", "食堂", "考试", "作业", "复习", "打工", "加班", "放假", "周末", "过节",
    "外卖", "奶茶", "咖啡", "火锅", "烧烤", "米饭", "泡面", "睡觉了", "起床", "熬夜", "失眠",
    "抖音", "快手", "微博", "贴吧", "小红书", "B站", "b站", "哔哩哔哩", "知乎", "推特", "微信", "QQ",
    "播放量", "热搜", "榜单", "排行榜", "评论区", "置顶", "收藏夹", "关注我", "点个赞", "一键三连",
    "jpg", "png", "gif", "jpeg", "webp", "mp4", "mkv", "pdf", "txt", "zip", "rar", "exe", "doc", "docx",
    "老玩家", "新玩家", "回合制", "开放世界", "二次元手游", "房间", "无所谓", "神了", "啊？", "不是吧",
}

BILI_PARTITIONS = [
    (1, "动画区"),
    (4, "游戏区"),
    (119, "鬼畜区"),
    (129, "舞蹈区"),
    (5, "娱乐区"),
    (160, "生活区"),
]

# WBI 时间窗搜索关键词（覆盖近 1 个月泛二次元/二游/鬼畜/抽象/新梗盘点）
WBI_SEARCH_KEYWORDS = [
    "新梗", "热梗", "抽象梗", "梗盘点", "鬼畜", "二创",
    "原神", "鸣潮", "星穹铁道", "绝区零", "三角洲行动", "无畏契约",
    "名场面", "整活", "流行语", "B站热梗",
]

DOUYIN_SUG_SEEDS = [
    "二次元热梗", "2026新梗", "12月新梗", "最近火的梗", "抽象梗", "鬼畜新梗",
    "原神新梗", "鸣潮热梗", "星穹铁道梗", "终末地", "绝区零",
    "三角洲行动梗", "无畏契约梗", "LOL热梗", "B站热梗", "抖音热梗",
]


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


def save_json(path: Path, data: Any, indent: int | None = 2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if indent is None:
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    else:
        text = json.dumps(data, ensure_ascii=False, indent=indent)
    path.write_text(text, encoding="utf-8")


def ym_to_months(ym: str) -> int:
    y, m = ym.split("-")
    return int(y) * 12 + int(m)


def shift_ym(ym: str, delta_months: int) -> str:
    total = ym_to_months(ym) + delta_months
    y = (total - 1) // 12
    m = (total - 1) % 12 + 1
    return f"{y:04d}-{m:02d}"


def strip_html(text: str) -> str:
    return re.sub(r"<[^>]+>", "", text or "").strip()


def load_evergreen_blacklist() -> set[str]:
    data = load_json(BLACKLIST_PATH, {})
    words: set[str] = set()
    cats = data.get("categories") or {}
    if isinstance(cats, dict):
        for lst in cats.values():
            if isinstance(lst, list):
                for w in lst:
                    ws = str(w).strip().lower()
                    if ws:
                        words.add(ws)
    for w in (data.get("words") or []):
        ws = str(w).strip().lower()
        if ws:
            words.add(ws)
    return words


def load_revived_watchlist() -> dict[str, dict[str, Any]]:
    """加载「老梗翻红 / 旧歌词二创爆火」观察清单，返回 {word_lower: item}。"""
    data = load_json(REVIVED_WATCHLIST_PATH, {})
    out: dict[str, dict[str, Any]] = {}
    for it in (data.get("items") or []):
        if not isinstance(it, dict):
            continue
        w = str(it.get("word") or "").strip()
        if not w:
            continue
        aliases = [str(a).strip() for a in (it.get("aliases") or []) if str(a).strip() and str(a).strip().lower() != w.lower()]
        out[w.lower()] = {
            "word": w,
            "aliases": aliases,
            "type": str(it.get("type") or "老梗翻红").strip()[:8],
            "reason": str(it.get("reason") or "近期二创/漫剧带火翻红").strip()[:48],
        }
    return out


def ensure_watchlist_in_lexicon(lexicon: list[dict[str, Any]], watchlist: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """确保翻红观察清单里的词条及其别名存在于当前匹配词库中（仅内存补充，不破坏原词库字段）。"""
    by_w = {str(e.get("w") or "").strip().lower(): e for e in lexicon}
    merged = list(lexicon)
    for wl, meta in watchlist.items():
        if wl in by_w:
            entry = dict(by_w[wl])
            existing_vs = list(entry.get("v") or [])
            for a in meta.get("aliases") or []:
                if a not in existing_vs and a.lower() != wl:
                    existing_vs.append(a)
            if existing_vs:
                entry["v"] = existing_vs
            # 用合并后的副本替换
            idx = merged.index(by_w[wl])
            merged[idx] = entry
        else:
            new_e: dict[str, Any] = {
                "w": meta["word"],
                "k": "old",
                "t": "watchlist",
            }
            if meta.get("aliases"):
                new_e["v"] = list(meta["aliases"])
            merged.append(new_e)
    return merged


def collect_watchlist_wbi_corpus(
    today: str,
    window_start: str,
    watchlist: dict[str, dict[str, Any]],
    max_reply_per_kw: int = 8,
) -> list[dict[str, Any]]:
    """针对翻红观察清单里的词，做轻量 B站 WBI 时间窗搜索补采（含标题简介与热评），验证近 1 个月真实热度。"""
    if not watchlist:
        return []
    bili_hdr = {"Referer": "https://www.bilibili.com/"}
    mixin = get_wbi_mixin_key(bili_hdr)
    if not mixin:
        return []
    try:
        ws_dt = datetime.strptime(window_start, "%Y-%m-%d").replace(tzinfo=CST_TZ)
    except Exception:
        ws_dt = datetime.now(CST_TZ) - timedelta(days=30)
    t_begin = int(ws_dt.timestamp())
    t_end = int(datetime.now(CST_TZ).timestamp())

    docs: list[dict[str, Any]] = []
    seen_aids: set[str] = set()
    reply_targets: list[tuple[str, str]] = []

    for meta in watchlist.values():
        kw = meta["word"]
        try:
            params = {
                "search_type": "video",
                "keyword": kw,
                "order": "click",
                "pubtime_begin_s": str(t_begin),
                "pubtime_end_s": str(t_end),
                "page": "1",
                "page_size": "20",
                "wts": str(int(time.time())),
            }
            qs = urllib.parse.urlencode(sorted(params.items()))
            w_rid = hashlib.md5((qs + mixin).encode("utf-8")).hexdigest()
            url = f"https://api.bilibili.com/x/web-interface/wbi/search/type?{qs}&w_rid={w_rid}"
            d = fetch_json_url(url, headers=bili_hdr, timeout=14)
            added_here = 0
            if d.get("code") == 0:
                for v in ((d.get("data") or {}).get("result") or []):
                    aid = str(v.get("aid") or "").strip()
                    if not aid or aid in seen_aids:
                        continue
                    seen_aids.add(aid)
                    title = strip_html(str(v.get("title") or ""))
                    desc = strip_html(str(v.get("description") or ""))[:220]
                    if desc in ("-", ""):
                        desc = ""
                    pub_day = _ts_to_date(v.get("pubdate"), today)
                    if title:
                        docs.append({
                            "id": make_doc_hash("标题简介", f"{aid}:{title}"),
                            "k": f"v-{aid}",
                            "s": f"翻红搜:{kw}",
                            "t": "标题简介",
                            "c": pub_day,
                            "x": f"{title} {desc}".strip(),
                        })
                        if added_here < max_reply_per_kw:
                            reply_targets.append((aid, f"翻红搜:{kw}"))
                            added_here += 1
            print(f"[WATCH-WBI] 「{kw}」 -> {added_here} videos", flush=True)
            time.sleep(0.22)
        except Exception as e:
            print(f"[WARN] Watchlist WBI 「{kw}」跳过: {e}", flush=True)

    for aid, src_label in reply_targets:
        try:
            url = f"https://api.bilibili.com/x/v2/reply/main?type=1&oid={aid}&mode=3&ps=20"
            d = fetch_json_url(url, headers=bili_hdr, timeout=10)
            replies = (d.get("data") or {}).get("replies") or []
            for rp in replies[:14]:
                msg = str(((rp.get("content") or {}).get("message")) or "").strip()
                msg = re.sub(r"\[[^\]]{1,12}\]", " ", msg)
                msg = re.sub(r"\s+", " ", msg).strip()
                if len(msg) < 3:
                    continue
                like = int(rp.get("like") or 0)
                rday = _ts_to_date(rp.get("ctime"), today)
                docs.append({
                    "id": make_doc_hash("热评", msg),
                    "k": f"v-{aid}",
                    "s": src_label,
                    "t": "热评",
                    "c": rday,
                    "l": like,
                    "x": msg[:220],
                })
            time.sleep(0.10)
        except Exception:
            continue

    return docs


def load_discovered_registry() -> dict[str, Any]:
    data = load_json(DISCOVERED_PATH, {})
    if not isinstance(data, dict):
        return {"updatedAt": "", "items": []}
    if not isinstance(data.get("items"), list):
        data["items"] = []
    return data


def load_prev_snapshots(current_ym: str) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if not SNAPSHOT_DIR.exists():
        return out
    cur_m = ym_to_months(current_ym)
    for p in sorted(SNAPSHOT_DIR.glob("*.json")):
        snap_ym = p.stem
        if not re.fullmatch(r"\d{4}-\d{2}", snap_ym):
            continue
        if ym_to_months(snap_ym) >= cur_m:
            continue
        snap = load_json(p, {})
        for rec in (snap.get("words") or []):
            wl = str(rec.get("word") or "").strip().lower()
            if not wl:
                continue
            out[wl].append({
                "ym": snap_ym,
                "tf": int(rec.get("tf") or 0),
                "df": int(rec.get("df") or 0),
            })
    return out


# ---------------- 智谱 web_search（独立热词缓存与账本，零干扰后台 longcat_audit.py） ----------------

def _norm_query(q: str) -> str:
    return re.sub(r"\s+", " ", (q or "").strip())[:70]


def call_zhipu_search(
    env: dict[str, str],
    query: str,
    engines: list[str],
    count: int = 5,
    recency: str = "noLimit",
    content_size: str = "medium",
) -> dict[str, Any]:
    key = env.get("ZHIPU_API_KEY", "").strip()
    q = _norm_query(query)
    if not key or not q:
        return {"results": [], "engine": "", "cached": False, "error": "missing_key_or_query"}

    cache_key = f"{q}||{recency}||{count}"
    hw_cache = load_json(HW_SEARCH_CACHE_PATH, {})
    if cache_key in hw_cache:
        hit = hw_cache[cache_key]
        return {"results": hit.get("results") or [], "engine": hit.get("engine", "cache"), "cached": True, "error": ""}

    # 只读参考馆藏审校共享缓存（完全匹配 query 时可省钱复用）
    shared_cache = load_json(SHARED_SEARCH_CACHE_READONLY, {})
    if recency == "noLimit" and q in shared_cache:
        hit = shared_cache[q]
        return {"results": hit.get("results") or [], "engine": hit.get("engine", "shared_cache"), "cached": True, "error": ""}

    usage = load_json(HW_SEARCH_USAGE_PATH, {
        "totalCalls": 0,
        "cacheHits": 0,
        "byEngine": {"search_std": 0, "search_pro": 0, "search_pro_quark": 0},
        "lastQuery": "",
        "updatedAt": "",
    })

    last_err = ""
    for eng in engines:
        body = json.dumps({
            "search_query": q,
            "search_engine": eng,
            "search_intent": False,
            "count": count,
            "content_size": content_size,
            "search_recency_filter": recency,
        }).encode("utf-8")
        req = urllib.request.Request(
            ZHIPU_SEARCH_URL,
            data=body,
            headers={
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=22) as r:
                d = json.loads(r.read().decode("utf-8", "ignore"))
                results = d.get("search_result") or []
                hw_cache[cache_key] = {
                    "query": q,
                    "engine": eng,
                    "recency": recency,
                    "ts": datetime.now(CST_TZ).strftime("%Y-%m-%d %H:%M"),
                    "results": results,
                }
                save_json(HW_SEARCH_CACHE_PATH, hw_cache, indent=None)
                usage["totalCalls"] = int(usage.get("totalCalls") or 0) + 1
                by_eng = usage.setdefault("byEngine", {})
                by_eng[eng] = int(by_eng.get(eng) or 0) + 1
                usage["lastQuery"] = q
                usage["lastEngine"] = eng
                usage["updatedAt"] = datetime.now(CST_TZ).strftime("%Y-%m-%d %H:%M:%S")
                save_json(HW_SEARCH_USAGE_PATH, usage, indent=2)
                return {"results": results, "engine": eng, "cached": False, "error": ""}
        except urllib.error.HTTPError as e:
            err_body = ""
            try:
                err_body = e.read().decode("utf-8", "ignore")[:180]
            except Exception:
                pass
            last_err = f"HTTP {e.code} ({eng}): {err_body}"
            if "1113" in err_body or e.code in (429, 400, 402):
                continue
            break
        except Exception as e:
            last_err = f"{eng}: {e}"
            continue

    return {"results": [], "engine": "", "cached": False, "error": last_err}


# ---------------- 年度榜 CSV ----------------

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


# ---------------- 网络采集（近 1 个月窗口） ----------------

def fetch_json_url(url: str, headers: dict[str, str] | None = None, timeout: int = 16) -> Any:
    hdrs = {"User-Agent": UA, "Accept": "application/json, text/plain, */*"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "ignore"))


def make_doc_hash(kind: str, text: str) -> str:
    norm = re.sub(r"\s+", " ", text).strip().lower()
    raw = f"{kind}::{norm[:140]}".encode("utf-8", "ignore")
    return hashlib.sha1(raw).hexdigest()[:16]


def get_wbi_mixin_key(bili_hdr: dict[str, str]) -> str:
    try:
        nav = fetch_json_url("https://api.bilibili.com/x/web-interface/nav", headers=bili_hdr, timeout=12)
        wbi = (nav.get("data") or {}).get("wbi_img") or {}
        img_key = wbi["img_url"].rsplit("/", 1)[1].split(".")[0]
        sub_key = wbi["sub_url"].rsplit("/", 1)[1].split(".")[0]
        raw = img_key + sub_key
        return "".join(raw[i] for i in MIXIN_KEY_ENC_TAB)[:32]
    except Exception as e:
        print(f"[WARN] WBI nav failed: {e}", flush=True)
        return ""


def _ts_to_date(ts: Any, fallback: str) -> str:
    try:
        val = int(ts or 0)
        if val > 1600000000:
            return datetime.fromtimestamp(val, tz=CST_TZ).strftime("%Y-%m-%d")
    except Exception:
        pass
    return fallback


def collect_bili_corpus(
    today: str,
    window_start: str,
    max_reply_videos: int = 140,
    popular_pages: int = 3,
    weekly_issues: int = 5,
    enable_wbi_search: bool = True,
) -> list[dict[str, Any]]:
    """
    近 1 个月 B站泛二次元与梗文化全量采集：
      1) 每周必看近 5 期（精准覆盖过去 ~35 天破圈爆款）
      2) WBI 时间窗搜索（pubtime_begin_s = window_start ~ now）
      3) 6 大泛二次元分区榜 + 全站热门多页
      4) 高赞热门评论抽样（优先近期/泛二次元/每周必看/搜索热视频）
    """
    docs: list[dict[str, Any]] = []
    seen_aids: set[str] = set()
    reply_targets: list[tuple[str, str, int]] = []  # (aid, src, priority)
    bili_hdr = {"Referer": "https://www.bilibili.com/"}

    def ingest_video(aid: str, title: str, desc: str, pub_day: str, part_name: str, priority: int) -> None:
        aid = str(aid or "").strip()
        if not aid or aid in seen_aids:
            return
        seen_aids.add(aid)
        title = strip_html(str(title or ""))
        desc = strip_html(str(desc or ""))[:220]
        if desc in ("-", ""):
            desc = ""
        if title:
            docs.append({
                "id": make_doc_hash("标题简介", f"{aid}:{title}"),
                "k": f"v-{aid}",
                "s": part_name,
                "t": "标题简介",
                "c": pub_day,
                "x": f"{title} {desc}".strip(),
            })
            if priority > 0:
                reply_targets.append((aid, part_name, priority))

    # 1) B站「每周必看」近 N 期（覆盖 window_start 以来每周全站爆款）
    try:
        sl = fetch_json_url("https://api.bilibili.com/x/web-interface/popular/series/list", headers=bili_hdr, timeout=14)
        issues = ((sl.get("data") or {}).get("list") or [])[:max(1, weekly_issues)]
        for iss in issues:
            num = iss.get("number")
            if not num:
                continue
            try:
                one = fetch_json_url(
                    f"https://api.bilibili.com/x/web-interface/popular/series/one?number={num}",
                    headers=bili_hdr,
                    timeout=14,
                )
                vlist = (one.get("data") or {}).get("list") or []
                for v in vlist:
                    pub_day = _ts_to_date(v.get("pubdate"), today)
                    ingest_video(
                        v.get("aid"), v.get("title"), v.get("desc"), pub_day,
                        f"每周必看#{num}", priority=3,
                    )
                time.sleep(0.18)
            except Exception as e:
                print(f"[WARN] 每周必看#{num}跳过: {e}", flush=True)
    except Exception as e:
        print(f"[WARN] 每周必看列表跳过: {e}", flush=True)

    # 2) WBI 时间窗搜索（精准覆盖 window_start ~ today）
    if enable_wbi_search:
        mixin = get_wbi_mixin_key(bili_hdr)
        if mixin:
            try:
                ws_dt = datetime.strptime(window_start, "%Y-%m-%d").replace(tzinfo=CST_TZ)
            except Exception:
                ws_dt = datetime.now(CST_TZ) - timedelta(days=30)
            t_begin = int(ws_dt.timestamp())
            t_end = int(datetime.now(CST_TZ).timestamp())
            for kw in WBI_SEARCH_KEYWORDS:
                try:
                    params = {
                        "search_type": "video",
                        "keyword": kw,
                        "order": "click",
                        "pubtime_begin_s": str(t_begin),
                        "pubtime_end_s": str(t_end),
                        "page": "1",
                        "page_size": "20",
                        "wts": str(int(time.time())),
                    }
                    qs = urllib.parse.urlencode(sorted(params.items()))
                    w_rid = hashlib.md5((qs + mixin).encode("utf-8")).hexdigest()
                    url = f"https://api.bilibili.com/x/web-interface/wbi/search/type?{qs}&w_rid={w_rid}"
                    d = fetch_json_url(url, headers=bili_hdr, timeout=14)
                    if d.get("code") == 0:
                        for v in ((d.get("data") or {}).get("result") or []):
                            pub_day = _ts_to_date(v.get("pubdate"), today)
                            pri = 3 if kw in ("新梗", "热梗", "抽象梗", "梗盘点", "流行语", "B站热梗", "鬼畜") else 2
                            ingest_video(
                                v.get("aid"), v.get("title"), v.get("description"), pub_day,
                                f"月搜:{kw}", priority=pri,
                            )
                    time.sleep(0.22)
                except Exception as e:
                    print(f"[WARN] WBI搜索「{kw}」跳过: {e}", flush=True)

    # 3) 泛二次元分区榜单
    for rid, part_name in BILI_PARTITIONS:
        url = f"https://api.bilibili.com/x/web-interface/ranking/v2?rid={rid}&type=all"
        try:
            d = fetch_json_url(url, headers=bili_hdr, timeout=14)
            vlist = ((d.get("data") or {}).get("list") or [])[:45]
            for v in vlist:
                pub_day = _ts_to_date(v.get("pubdate"), today)
                pri = 2 if rid in (1, 4, 119, 129, 5) else 1
                ingest_video(v.get("aid"), v.get("title"), v.get("desc"), pub_day, part_name, priority=pri)
            time.sleep(0.16)
        except Exception as e:
            print(f"[WARN] B站{part_name}采集跳过: {e}", flush=True)

    # 4) 全站热门多页
    for pn in range(1, max(1, popular_pages) + 1):
        url = f"https://api.bilibili.com/x/web-interface/popular?ps=40&pn={pn}"
        try:
            d = fetch_json_url(url, headers=bili_hdr, timeout=14)
            vlist = (d.get("data") or {}).get("list") or []
            for v in vlist:
                pub_day = _ts_to_date(v.get("pubdate"), today)
                ingest_video(v.get("aid"), v.get("title"), v.get("desc"), pub_day, "全站综合", priority=1 if pn == 1 else 0)
            time.sleep(0.16)
        except Exception as e:
            print(f"[WARN] B站热门第{pn}页跳过: {e}", flush=True)

    # 5) 采集高赞热门评论（按优先级排序，均匀覆盖每周必看/WBI新梗搜索/分区榜）
    reply_targets.sort(key=lambda x: x[2], reverse=True)
    for idx, (aid, part_name, _) in enumerate(reply_targets[:max_reply_videos]):
        try:
            url = f"https://api.bilibili.com/x/v2/reply/main?type=1&oid={aid}&mode=3&ps=20"
            d = fetch_json_url(url, headers=bili_hdr, timeout=10)
            replies = (d.get("data") or {}).get("replies") or []
            for rp in replies[:16]:
                msg = str(((rp.get("content") or {}).get("message")) or "").strip()
                msg = re.sub(r"\[[^\]]{1,12}\]", " ", msg)
                msg = re.sub(r"\s+", " ", msg).strip()
                if len(msg) < 3:
                    continue
                like = int(rp.get("like") or 0)
                rday = _ts_to_date(rp.get("ctime"), today)
                docs.append({
                    "id": make_doc_hash("热评", msg),
                    "k": f"v-{aid}",
                    "s": part_name,
                    "t": "热评",
                    "c": rday,
                    "l": like,
                    "x": msg[:220],
                })
            if (idx + 1) % 15 == 0:
                time.sleep(0.35)
            else:
                time.sleep(0.10)
        except Exception:
            continue

    return docs


def collect_douyin_sug_corpus(today: str) -> list[dict[str, Any]]:
    docs: list[dict[str, Any]] = []
    seen: set[str] = set()
    for seed in DOUYIN_SUG_SEEDS:
        try:
            q = urllib.parse.quote(seed)
            url = (
                "https://www.douyin.com/aweme/v1/web/search/sug/"
                "?device_platform=webapp&aid=6383&channel=channel_pc_web"
                f"&search_channel=aweme_general&source=normal_search&keyword={q}"
            )
            d = fetch_json_url(url, headers={"Referer": "https://www.douyin.com/"}, timeout=8)
            for item in (d.get("sug_list") or [])[:15]:
                w = str(item.get("content") or "").strip()
                if not w or w in seen:
                    continue
                seen.add(w)
                docs.append({
                    "id": make_doc_hash("联想词", w),
                    "k": f"dysug-{seed}",
                    "s": "抖音联想词",
                    "t": "联想词",
                    "c": today,
                    "x": w,
                })
            time.sleep(0.12)
        except Exception:
            continue
    return docs


def collect_web_corpus_via_zhipu(
    env: dict[str, str],
    ym_label: str,
    today: str,
    window_start: str,
) -> list[dict[str, Any]]:
    """
    通过智谱 web_search（search_pro_quark 优先）采集近 1 个月全网热梗报道与社区讨论摘要，
    打破单端 B 站盲区，补进抖音/小红书/微博的新梗线索。
    """
    if not env.get("ZHIPU_API_KEY"):
        return []
    queries = [
        f"{ym_label} 网络热梗 新梗 流行语 盘点",
        f"{window_start[5:]}到{today[5:]} 抖音 B站 新梗 抽象梗",
        f"{ym_label} 二次元 二游 新梗 原神 崩铁 鸣潮 绝区零",
        f"{ym_label} 鬼畜 名场面 热词 网络流行语",
    ]
    docs: list[dict[str, Any]] = []
    for qi, q in enumerate(queries):
        sr = call_zhipu_search(env, q, DEFAULT_CORPUS_ENGINES, count=10, recency="month", content_size="high")
        eng = sr.get("engine") or ""
        cached = sr.get("cached")
        results = sr.get("results") or []
        print(
            f"[WEB-CORPUS] q{qi+1} ({eng}{'·cached' if cached else ''}): {len(results)} results"
            + (f" err={sr['error']}" if sr.get("error") else ""),
            flush=True,
        )
        for ri, r in enumerate(results):
            title = strip_html(str(r.get("title") or ""))
            content = strip_html(str(r.get("content") or ""))[:420]
            pub = str(r.get("publish_date") or "").strip()[:10]
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", pub):
                pub = today
            text = f"{title} {content}".strip()
            if len(text) < 12:
                continue
            media = str(r.get("media") or "全网检索").strip()[:12]
            docs.append({
                "id": make_doc_hash("全网检索", f"{q}:{ri}:{title}"),
                "k": f"web-{qi+1}-{ri+1}",
                "s": f"智谱:{media}",
                "t": "全网检索",
                "c": pub,
                "x": text,
            })
        time.sleep(0.25)
    return docs


# ---------------- 增量语料池 ----------------

def load_corpus_pool(ym: str) -> list[dict[str, Any]]:
    pool_path = POOL_DIR / f"{ym}.jsonl"
    if not pool_path.exists():
        return []
    docs: list[dict[str, Any]] = []
    for line in pool_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            if isinstance(obj, dict) and obj.get("x"):
                docs.append(obj)
        except Exception:
            continue
    return docs


def merge_and_save_corpus_pool(
    ym: str,
    existing_docs: list[dict[str, Any]],
    new_docs: list[dict[str, Any]],
    save: bool = True,
) -> tuple[list[dict[str, Any]], int]:
    by_id: dict[str, dict[str, Any]] = {}
    for d in existing_docs:
        did = str(d.get("id") or make_doc_hash(str(d.get("t") or ""), str(d.get("x") or "")))
        d["id"] = did
        by_id[did] = d

    added = 0
    for d in new_docs:
        did = str(d.get("id") or make_doc_hash(str(d.get("t") or ""), str(d.get("x") or "")))
        d["id"] = did
        if did in by_id:
            if int(d.get("l") or 0) > int(by_id[did].get("l") or 0):
                by_id[did]["l"] = int(d["l"])
            continue
        by_id[did] = d
        added += 1

    merged = list(by_id.values())
    if len(merged) > MAX_POOL_DOCS:
        merged.sort(
            key=lambda d: (
                str(d.get("c") or ""),
                2 if d.get("t") == "全网检索" else (1 if d.get("t") in ("热评", "联想词") else 0),
                int(d.get("l") or 0),
                len(str(d.get("x") or "")),
            ),
            reverse=True,
        )
        merged = merged[:MAX_POOL_DOCS]

    if save:
        POOL_DIR.mkdir(parents=True, exist_ok=True)
        pool_path = POOL_DIR / f"{ym}.jsonl"
        lines = [json.dumps(d, ensure_ascii=False, separators=(",", ":")) for d in merged]
        pool_path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
    return merged, added


# ---------------- 词库与最长匹配词频引擎 ----------------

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


def _is_valid_ascii_boundary(txt: str, start: int, end: int) -> bool:
    if start > 0 and txt[start - 1].isascii() and txt[start - 1].isalnum():
        return False
    if end < len(txt) and txt[end].isascii() and txt[end].isalnum():
        return False
    return True


def _is_short_ascii(s: str) -> bool:
    return s.isascii() and len(s) <= 4 and any(ch.isalpha() for ch in s)


def _find_stop_ranges(txt: str, stop_forms: list[str]) -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    for sf in stop_forms:
        if not sf:
            continue
        pos = txt.find(sf)
        while pos != -1:
            ranges.append((pos, pos + len(sf)))
            pos = txt.find(sf, pos + 1)
    return ranges


def _overlaps_any(start: int, end: int, ranges: list[tuple[int, int]]) -> bool:
    for rs, re_ in ranges:
        if start < re_ and end > rs:
            return True
    return False


def build_clean_forms(entry: dict[str, Any]) -> tuple[list[tuple[str, bool]], list[str]]:
    word = str(entry.get("w") or "").strip()
    wl = word.lower()
    stop_forms = [
        str(s).strip().lower()
        for s in (entry.get("s") or [])
        if str(s).strip() and str(s).strip().lower() != wl
    ]
    stop_set = set(stop_forms)
    noise_lower = {g.lower() for g in GENERIC_NOISE}

    def _is_bad_form(fl: str) -> bool:
        if len(fl) < 2 or fl in noise_lower:
            return True
        if re.fullmatch(r"[a-z]{1,2}", fl):
            return True
        if re.fullmatch(r"[\d\s\W_]+", fl):
            return True
        return False

    forms: list[tuple[str, bool]] = []
    seen: set[str] = set()
    if not _is_bad_form(wl):
        forms.append((wl, True))
        seen.add(wl)

    for v in (entry.get("v") or []):
        vl = str(v).strip().lower()
        if not vl or vl in seen or vl in stop_set or _is_bad_form(vl):
            continue
        if len(wl) >= 5 and len(vl) <= 2 and not vl.isascii():
            continue
        forms.append((vl, False))
        seen.add(vl)

    return forms, stop_forms


def compute_wordfreq_longest_match(
    docs: list[dict[str, Any]],
    lexicon: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, set[str]]]:
    norm_docs = [
        (
            str(d.get("k") or d.get("id") or ""),
            str(d.get("s") or "语料"),
            str(d.get("t") or "正文"),
            str(d.get("c") or ""),
            str(d.get("x") or "").lower(),
        )
        for d in docs
        if d.get("x")
    ]
    full_blob = "\n".join(t for _, _, _, _, t in norm_docs)

    active_entries: list[dict[str, Any]] = []
    active_forms: list[tuple[str, int, bool]] = []
    entry_stops: dict[int, list[str]] = {}
    noise_lower = {g.lower() for g in GENERIC_NOISE}

    for entry in lexicon:
        word = str(entry.get("w") or "").strip()
        if not word or word.lower() in noise_lower or len(word) < 2:
            continue
        forms, stop_forms = build_clean_forms(entry)
        hit_forms = [(f, is_pri) for f, is_pri in forms if f in full_blob]
        if not hit_forms:
            continue
        eidx = len(active_entries)
        active_entries.append(entry)
        if stop_forms:
            entry_stops[eidx] = stop_forms
        for f, is_pri in hit_forms:
            active_forms.append((f, eidx, is_pri))

    active_forms.sort(key=lambda item: (len(item[0]), 1 if item[2] else 0), reverse=True)

    stats: dict[int, dict[str, Any]] = {}
    doc_to_words: dict[str, set[str]] = defaultdict(set)

    for doc_id, src, kind, day, txt in norm_docs:
        txt_len = len(txt)
        if txt_len < 2:
            continue
        used = bytearray(txt_len)
        stop_cache: dict[int, list[tuple[int, int]]] = {}
        for form, eidx, _ in active_forms:
            if len(form) > txt_len or form not in txt:
                continue
            check_ascii = _is_short_ascii(form)
            s_ranges: list[tuple[int, int]] | None = None
            if eidx in entry_stops:
                if eidx not in stop_cache:
                    stop_cache[eidx] = _find_stop_ranges(txt, entry_stops[eidx])
                s_ranges = stop_cache[eidx]

            flen = len(form)
            pos = txt.find(form)
            matched_here = 0
            while pos != -1:
                end = pos + flen
                if not any(used[pos:end]):
                    ok = True
                    if check_ascii and not _is_valid_ascii_boundary(txt, pos, end):
                        ok = False
                    elif s_ranges and _overlaps_any(pos, end, s_ranges):
                        ok = False
                    if ok:
                        for j in range(pos, end):
                            used[j] = 1
                        matched_here += 1
                pos = txt.find(form, pos + 1)

            if matched_here > 0:
                st = stats.get(eidx)
                if st is None:
                    st = {
                        "tf": 0,
                        "doc_ids": set(),
                        "days": set(),
                        "src_counter": Counter(),
                        "kind_counter": Counter(),
                        "sample": "",
                    }
                    stats[eidx] = st
                st["tf"] += matched_here
                st["doc_ids"].add(doc_id)
                if day:
                    st["days"].add(day)
                st["src_counter"][src] += matched_here
                st["kind_counter"][kind] += matched_here
                if not st["sample"] and 4 <= txt_len <= 120:
                    st["sample"] = txt
                w_lower = str(active_entries[eidx].get("w") or "").strip().lower()
                if w_lower:
                    doc_to_words[doc_id].add(w_lower)

    results: list[dict[str, Any]] = []
    for eidx, st in stats.items():
        entry = active_entries[eidx]
        word = str(entry.get("w") or "").strip()
        tf = int(st["tf"])
        df = len(st["doc_ids"])
        if tf < 1 or df < 1:
            continue
        top_src = st["src_counter"].most_common(1)[0][0] if st["src_counter"] else "语料"
        wl = word.lower()
        cooccur_words: set[str] = set()
        for did in st["doc_ids"]:
            cooccur_words.update(doc_to_words.get(did) or set())
        cooccur_words.discard(wl)
        seed_cooccur = len(cooccur_words)

        weight = df * 3 + min(tf, df * 4)
        results.append({
            "word": word,
            "tf": tf,
            "df": df,
            "seen_days": len(st["days"]),
            "seed_cooccur": seed_cooccur,
            "score": tf,
            "weight": weight,
            "top_src": top_src,
            "title_hits": st["kind_counter"].get("标题简介", 0),
            "reply_hits": st["kind_counter"].get("热评", 0),
            "sug_hits": st["kind_counter"].get("联想词", 0),
            "web_hits": st["kind_counter"].get("全网检索", 0),
            "lex_kind": str(entry.get("k") or ""),
            "lex_tier": str(entry.get("t") or ""),
            "lex_y": entry.get("y"),
            "lex_d": str(entry.get("d") or ""),
            "lex_h": int(entry.get("h") or 0),
            "first_seen": str(entry.get("first_seen") or ""),
            "origin": str(entry.get("origin") or ""),
            "sample": str(st["sample"])[:90],
        })

    results.sort(key=lambda x: (x["weight"], x["df"], x["tf"]), reverse=True)
    return results, doc_to_words


def classify_word_age(
    hit: dict[str, Any],
    current_ym: str,
    blacklist: set[str],
    prev_snapshots: dict[str, list[dict[str, Any]]],
    revived_watchlist: dict[str, dict[str, Any]] | None = None,
) -> tuple[str, str]:
    """
    判定词条在 current_ym 的状态：
      - old: 常青老词/过气老梗，拦截不上主榜
      - revived: 老梗翻红 / 旧歌词二创爆火，允许上榜并标「翻红」
      - new: 本月新发现或近 2 个月内首次出现的新词
      - candidate: 低基线待核候选词
    """
    wl = hit["word"].lower()
    if wl in blacklist:
        return "old", "常青老词名单"

    # 1) 显式观察清单中的翻红老梗 / 旧歌词二创（如 扎啤 / 我真的特别爱你 / 我等着你回来）
    if revived_watchlist and wl in revived_watchlist:
        meta = revived_watchlist[wl]
        return "revived", meta.get("reason") or meta.get("type") or "翻红热梗"

    cur_y = int(current_ym.split("-")[0])
    recent_cutoff = shift_ym(current_ym, -2)

    if hit.get("first_seen") == current_ym or (hit.get("origin") == "discovered" and hit.get("first_seen", "") >= recent_cutoff):
        return "new", "新词闭环入库"

    # 2) 数据驱动的「老梗集中翻红」自动判据：
    #    - 相比往月快照飙升 >= 2.0 倍且跨 >= 3 视频
    #    - 或近 1 个月单月命中达到年度基准 >= 25% 且 df >= 4, tf >= 6（区分「集中翻红」与「全年长尾存量词」）
    prev = prev_snapshots.get(wl) or []
    prev_max_tf = max((r["tf"] for r in prev), default=0)
    if prev_max_tf >= 2 and hit["tf"] >= prev_max_tf * 2.0 and hit["df"] >= 3:
        return "revived", f"较往月翻红({prev_max_tf}→{hit['tf']})"

    lex_h = int(hit.get("lex_h") or 0)
    if lex_h >= 20 and hit["df"] >= 4 and hit["tf"] >= max(6, int(lex_h * 0.25)):
        pct = min(999, int(round(hit["tf"] * 100.0 / max(lex_h, 1))))
        return "revived", f"近月集中翻红(占全年基准{pct}%)"

    lex_d = hit.get("lex_d") or ""
    if re.fullmatch(r"\d{4}-\d{2}", lex_d):
        if ym_to_months(lex_d) >= ym_to_months(recent_cutoff):
            return "new", f"近期入库({lex_d})"
        return "old", f"往期词({lex_d})"

    lex_y = hit.get("lex_y")
    if isinstance(lex_y, int) and lex_y < cur_y:
        return "old", f"往年老梗({lex_y})"

    if prev and prev_max_tf >= 3 and hit["tf"] < prev_max_tf * 2.0:
        return "old", f"往月已热({prev[0]['ym']})"

    if hit.get("lex_tier") == "core" and lex_h >= 50:
        return "old", f"年度旧热词(基准{lex_h})"

    if hit.get("lex_tier") == "core" and lex_h >= 25 and not lex_d:
        return "old", f"高基线老词(基准{lex_h})"

    if hit.get("lex_kind") == "new" and lex_y == cur_y:
        return "new", "年度新梗"

    return "candidate", "低基线待核"


# ---------------- LongCat-2.5 调用（max_tokens=32000） ----------------

def _call_longcat_json(env: dict[str, str], prompt: str, max_tokens: int = LONGCAT_MAX_TOKENS) -> list[dict[str, Any]]:
    key = env.get("LONGCAT_API_KEY", "")
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model = env.get("LONGCAT_MODEL", "LongCat-2.5")
    if not key:
        return []
    strategies: list[dict[str, Any]] = [
        {"enable_thinking": False},
        {},
    ]
    for attempt, extra in enumerate(strategies):
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": 0.25,
            "messages": [{"role": "user", "content": prompt}],
        }
        payload.update(extra)
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            base + "/chat/completions",
            data=body,
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        )
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=210) as r:
                d = json.loads(r.read().decode("utf-8"))
                ch = d["choices"][0]
                msg = ch["message"]
                finish = ch.get("finish_reason")
                txt = (msg.get("content") or "").strip()
                rlen = len(msg.get("reasoning_content") or "")
                elapsed = round(time.time() - t0, 1)
                print(
                    f"[LLM-DEBUG] attempt={attempt+1} extra={list(extra.keys())[0] if extra else 'default'} "
                    f"elapsed={elapsed}s finish={finish} content_len={len(txt)} reasoning_len={rlen}",
                    flush=True,
                )
                txt = re.sub(r"^```(?:json)?\s*", "", txt)
                txt = re.sub(r"\s*```$", "", txt)
                start = txt.find("[")
                end = txt.rfind("]")
                if start != -1 and end > start:
                    arr = json.loads(txt[start:end + 1])
                    if isinstance(arr, list):
                        return [x for x in arr if isinstance(x, dict)]
                print(f"[WARN] LongCat JSON not found (preview={txt[:140]!r})", flush=True)
        except Exception as e:
            print(f"[WARN] LongCat attempt {attempt+1} failed after {round(time.time()-t0, 1)}s: {e}", flush=True)
        if attempt == 0:
            time.sleep(2.5)
    return []


def select_fresh_samples_for_llm(
    docs: list[dict[str, Any]],
    old_words_set: set[str],
    max_replies: int = 120,
    max_titles: int = 70,
    max_sugs: int = 50,
    max_webs: int = 36,
) -> tuple[list[str], list[str], list[str], list[str]]:
    titles: list[dict[str, Any]] = []
    replies: list[dict[str, Any]] = []
    sugs: list[dict[str, Any]] = []
    webs: list[dict[str, Any]] = []
    for d in docs:
        t = d.get("t")
        x = str(d.get("x") or "").strip()
        if not x:
            continue
        if t == "热评" and 5 <= len(x) <= 68:
            replies.append(d)
        elif t == "标题简介" and 8 <= len(x) <= 95:
            titles.append(d)
        elif t == "联想词" and 3 <= len(x) <= 24:
            sugs.append(d)
        elif t == "全网检索" and len(x) >= 20:
            webs.append(d)

    replies.sort(key=lambda d: (str(d.get("c") or ""), int(d.get("l") or 0)), reverse=True)
    picked_replies: list[str] = []
    seen_pref: set[str] = set()
    for d in replies:
        x = str(d["x"]).strip()
        xl = x.lower()
        if len(x) <= 6 and any(ow == xl.strip("！!。?？~ ") for ow in old_words_set):
            continue
        pref = xl[:10]
        if pref in seen_pref:
            continue
        seen_pref.add(pref)
        picked_replies.append(f"[{d.get('s','')}] {x}")
        if len(picked_replies) >= max_replies:
            break

    titles.sort(key=lambda d: (str(d.get("c") or ""), 1 if "新梗" in str(d.get("s") or "") or "热梗" in str(d.get("s") or "") else 0), reverse=True)
    picked_titles: list[str] = []
    seen_t: set[str] = set()
    for d in titles:
        x = str(d["x"])[:54].strip()
        if x[:14] in seen_t:
            continue
        seen_t.add(x[:14])
        picked_titles.append(f"[{d.get('s','')}] {x}")
        if len(picked_titles) >= max_titles:
            break

    picked_sugs: list[str] = []
    for d in sugs:
        x = str(d["x"]).strip()
        if x and x not in picked_sugs:
            picked_sugs.append(x)
        if len(picked_sugs) >= max_sugs:
            break

    picked_webs: list[str] = []
    for d in webs[:max_webs]:
        picked_webs.append(f"[{d.get('s','')}] {str(d['x'])[:180]}")

    return picked_titles, picked_replies, picked_sugs, picked_webs


def _parse_llm_candidates(arr: list[dict[str, Any]], default_source: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    era_map = {"新": "本月新词", "本月新词": "本月新词", "近": "近期新词", "近期新词": "近期新词", "老": "老梗", "老梗": "老梗"}
    for item in arr:
        w = str(item.get("w") or item.get("word") or "").strip()
        if not (2 <= len(w) <= 10):
            continue
        raw_era = str(item.get("e") or item.get("era") or "近期新词").strip()
        era = era_map.get(raw_era, raw_era[:6])
        raw_aliases = item.get("a") or item.get("aliases") or []
        aliases = [
            str(a).strip() for a in raw_aliases
            if str(a).strip() and 2 <= len(str(a).strip()) <= 12 and str(a).strip().lower() != w.lower()
        ][:3]
        out.append({
            "word": w,
            "aliases": aliases,
            "tag": str(item.get("t") or item.get("tag") or "新热梗").strip()[:8],
            "source": str(item.get("s") or item.get("source") or default_source).strip()[:10],
            "era": era,
            "note": str(item.get("n") or item.get("note") or "").strip()[:56],
        })
    return out


def discover_new_memes_with_llm(
    env: dict[str, str],
    ym_label: str,
    window_start: str,
    docs: list[dict[str, Any]],
    suppressed_old: list[dict[str, Any]],
    blacklist: set[str],
    rejected_words: set[str],
) -> tuple[list[dict[str, Any]], str]:
    """
    分批大额度挖掘（max_tokens=32000，2 路温和并发）：
      - 批 1：智谱近 1 个月全网热梗检索摘要（若有）
      - 批 2：近 1 个月 B站热门/每周必看/WBI新梗搜索标题 + 抖音联想词
      - 批 3：高赞热评采样前 55 条
      - 批 4：高赞热评采样后 55 条
    """
    old_words_set = blacklist | {h["word"].lower() for h in suppressed_old} | rejected_words
    picked_titles, picked_replies, picked_sugs, picked_webs = select_fresh_samples_for_llm(docs, old_words_set)

    blocked_preview = "、".join(
        list(dict.fromkeys([h["word"] for h in suppressed_old[:18]] + ["破防", "绷住", "哈基米", "回答我", "只因", "保底", "乌鸦坐飞机", "掉小珍珠"]))[:26]
    )

    batches: list[tuple[str, str, str]] = []
    if picked_webs:
        batches.append((
            "全网检索摘要",
            "\n".join(f"- {w}" for w in picked_webs[:22])[:3200],
            "全网报道",
        ))
    if picked_titles or picked_sugs:
        b_titles = "\n".join(f"- {t}" for t in picked_titles[:55])
        sug_str = "、".join(picked_sugs[:45]) or "（无）"
        batches.append((
            "标题/抖音联想",
            f"【抖音联想】{sug_str}\n\n【近一月B站视频标题】\n{b_titles[:2200]}",
            "标题高频",
        ))
    if picked_replies[:55]:
        batches.append((
            "热评批1",
            "\n".join(f"- {r}" for r in picked_replies[:55])[:2000],
            "热评高频",
        ))
    if picked_replies[55:110]:
        batches.append((
            "热评批2",
            "\n".join(f"- {r}" for r in picked_replies[55:110])[:2000],
            "热评高频",
        ))

    def _run_batch(batch_tuple: tuple[str, str, str]) -> tuple[str, list[dict[str, Any]]]:
        batch_name, batch_text, default_src = batch_tuple
        prompt = (
            f"从下面 **{window_start} 至 {ym_label}** 互联网泛二次元/梗文化语料（{batch_name}）里提取 **8~12 个 2~8 字简短原词新梗/新流行语/新二创称呼**。\n"
            f"硬规则：\n"
            f"1. `w` 必须是下面文本里**原封不动出现**的 2~8 字短词（后续脚本会回完整语料池做精确计数，改写会导致 0 次被剔除）。\n"
            f"2. 只选 2026 年下半年尤其是近 1~2 个月的新梗、热词、二游/番剧/鬼畜新名场面；**严禁**老梗（如{blocked_preview}等往年老词）、普通日常名词或长标题。\n"
            f"3. `e` 标 `新`/`近`/`老`；`t` 2~4 字分类；`n` 14 字内语境说明。\n\n"
            f"{batch_text}\n\n"
            f'只输出JSON数组：[{{"w":"原词","e":"新","t":"新热梗","n":"简短语境"}}]'
        )
        print(f"[LLM] Extracting batch: {batch_name} ({len(batch_text)} chars)...", flush=True)
        arr = _call_longcat_json(env, prompt, max_tokens=LONGCAT_MAX_TOKENS)
        parsed = _parse_llm_candidates(arr, default_src)
        print(f"[LLM] Batch {batch_name} -> {len(parsed)} candidates", flush=True)
        return batch_name, parsed

    all_cands: list[dict[str, Any]] = []
    seen: set[str] = set()
    with ThreadPoolExecutor(max_workers=2) as pool:
        futs = [pool.submit(_run_batch, b) for b in batches]
        for fut in as_completed(futs):
            try:
                _, parsed = fut.result()
                for c in parsed:
                    wl = c["word"].lower()
                    if wl not in seen:
                        seen.add(wl)
                        all_cands.append(c)
            except Exception as e:
                print(f"[WARN] Batch worker failed: {e}", flush=True)

    return all_cands, f"{env.get('LONGCAT_MODEL', 'LongCat-2.5')} 分批挖掘"


def verify_candidates_origin_with_web(
    env: dict[str, str],
    candidates_to_verify: list[dict[str, Any]],
    current_ym: str,
    max_verify: int = 18,
) -> dict[str, dict[str, Any]]:
    """
    智谱 web_search 起源年份核验闭环：
      1. 对待核验的候选新词逐个查「{word} 什么梗 出自哪一年」（带永久缓存去重）；
      2. 将全部摘要汇总给 LongCat-2.5（max_tokens=32000）一次性裁决是否老梗、起源年份与准确梗义。
    返回: {word_lower: {"is_old": bool, "origin": str, "note": str, "web_verified": bool}}
    """
    if not env.get("ZHIPU_API_KEY") or not env.get("LONGCAT_API_KEY") or not candidates_to_verify:
        return {}

    picked = candidates_to_verify[:max_verify]
    evidence_blocks: list[str] = []
    web_hit_words: set[str] = set()

    for idx, c in enumerate(picked, start=1):
        w = c["word"]
        wl = w.lower()
        q = f"{w} 什么梗 出自哪一年"
        sr = call_zhipu_search(env, q, DEFAULT_VERIFY_ENGINES, count=4, recency="noLimit", content_size="medium")
        results = sr.get("results") or []
        eng = sr.get("engine") or ""
        cached = sr.get("cached")
        if results:
            web_hit_words.add(wl)
            snippets = []
            for r in results[:3]:
                t = strip_html(str(r.get("title") or ""))[:48]
                ct = strip_html(str(r.get("content") or ""))[:140]
                pub = str(r.get("publish_date") or "").strip()[:10]
                snippets.append(f"  - [{pub or '未知日期'}] {t}: {ct}")
            evidence_blocks.append(f"{idx}. 「{w}」（当前语料:{c.get('tf',0)}次/{c.get('df',0)}视频）\n" + "\n".join(snippets))
            print(f"[WEB-VERIFY] {w}: {len(results)} hits ({eng}{'·cached' if cached else ''})", flush=True)
        else:
            evidence_blocks.append(f"{idx}. 「{w}」（当前语料:{c.get('tf',0)}次/{c.get('df',0)}视频）\n  - （未检出明确词条，可能是小圈子新梗/二创称呼）")
            print(f"[WEB-VERIFY] {w}: 0 hits ({sr.get('error') or 'empty'})", flush=True)
        if not cached:
            time.sleep(0.18)

    cur_y = int(current_ym.split("-")[0])
    recent_ym = shift_ym(current_ym, -3)
    prompt = (
        f"你是「弔图博物馆」的梗文化考据审校员。当前月份是 **{current_ym}**。\n"
        f"下面是我用智谱搜索查到的 {len(picked)} 个候选热梗的起源证据。请严格判定每个词是否为「过气老梗/常规词」或「翻红老梗」：\n"
        f"- **is_old=true, revived=false**：该梗/台词/动画名场面在 **{recent_ym} 之前** 就已广为人知且最近没有重新爆火（如成龙历险记老台词、早年流行语、普通游戏名词/商业术语）→ 判 true！\n"
        f"- **is_old=false, revived=true**：虽然起源于 **{recent_ym} 之前**（或是老歌旧歌词），但证据显示**最近 1~2 个月因新漫剧/二创/新视频BGM再次翻红爆火**！\n"
        f"- **is_old=false, revived=false**：确实是 **{recent_ym} ~ {current_ym}** 新兴流行、或当期新版本/新二创刚火起来的梗/黑话/称呼！\n\n"
        + "\n".join(evidence_blocks) + "\n\n"
        "严格只输出 JSON 数组，每条含 word、is_old(布尔)、revived(布尔)、origin(如 \"2001\"/\"2023\"/\"2026-12\"/\"未知\")、note(12~26字准确梗义或翻红原因)：\n"
        '[{"word":"词名","is_old":false,"revived":true,"origin":"2023","note":"核实后的梗义或翻红原因"}]'
    )
    arr = _call_longcat_json(env, prompt, max_tokens=LONGCAT_MAX_TOKENS)
    out: dict[str, dict[str, Any]] = {}
    for item in arr:
        w = str(item.get("word") or "").strip()
        if not w:
            continue
        wl = w.lower()
        out[wl] = {
            "is_old": bool(item.get("is_old")) and not bool(item.get("revived")),
            "revived": bool(item.get("revived")),
            "origin": str(item.get("origin") or "未知").strip()[:12],
            "note": str(item.get("note") or "").strip()[:56],
            "web_verified": wl in web_hit_words,
        }
    return out


# ---------------- 二次精确计数与闭环入库 ----------------

def verify_and_close_loop(
    env: dict[str, str],
    docs: list[dict[str, Any]],
    lexicon: list[dict[str, Any]],
    llm_candidates: list[dict[str, Any]],
    blacklist: set[str],
    prev_snapshots: dict[str, list[dict[str, Any]]],
    discovered_reg: dict[str, Any],
    current_ym: str,
    enable_web_verify: bool = True,
    allow_lexicon_write: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], dict[str, int]]:
    cur_y = int(current_ym.split("-")[0])
    rejected_words = {
        str(it.get("word") or "").strip().lower()
        for it in (discovered_reg.get("items") or [])
        if it.get("status") == "rejected"
    }
    existing_words = {str(e.get("w") or "").strip().lower() for e in lexicon}
    noise_lower = {g.lower() for g in GENERIC_NOISE}

    llm_meta_map: dict[str, dict[str, Any]] = {}
    temp_lexicon = list(lexicon)
    candidate_entries_added: list[dict[str, Any]] = []

    for c in llm_candidates:
        w = c["word"]
        wl = w.lower()
        llm_meta_map[wl] = c
        if c["era"] == "老梗" or wl in blacklist or wl in rejected_words or wl in noise_lower:
            continue
        if wl in existing_words:
            continue
        new_entry = {
            "w": w,
            "k": "new",
            "t": "discovered",
            "y": cur_y,
            "d": current_ym,
            "first_seen": current_ym,
            "origin": "discovered",
        }
        if c["aliases"]:
            new_entry["v"] = c["aliases"]
        temp_lexicon.append(new_entry)
        candidate_entries_added.append(new_entry)
        existing_words.add(wl)

    # 1) 在完整近一月语料池上做二次精确计数
    all_hits, _ = compute_wordfreq_longest_match(docs, temp_lexicon)
    hit_by_w = {h["word"].lower(): h for h in all_hits}

    # 2) 筛选出「有真实命中、未在黑名单/已驳回、且尚未做过智谱起源核验」的高优候选，送去智谱联网验年份！
    reg_by_w = {str(it.get("word") or "").strip().lower(): it for it in (discovered_reg.get("items") or [])}
    to_web_verify: list[dict[str, Any]] = []
    seen_verify: set[str] = set()
    # 候选来源 A：本轮新增候选词（有精确 tf > 0）
    for entry in candidate_entries_added:
        wl = entry["w"].lower()
        h = hit_by_w.get(wl)
        if not h or h["tf"] <= 0:
            continue
        age_st, _ = classify_word_age(h, current_ym, blacklist, prev_snapshots)
        if age_st == "old":
            continue
        if wl not in seen_verify and not (reg_by_w.get(wl) or {}).get("web_checked"):
            seen_verify.add(wl)
            to_web_verify.append(h)
    # 候选来源 B：discovered_candidates.json 里之前未做过联网核验但已入库或待审的词
    for it in (discovered_reg.get("items") or []):
        wl = str(it.get("word") or "").strip().lower()
        if not wl or it.get("status") == "rejected" or it.get("web_checked") or wl in seen_verify:
            continue
        h = hit_by_w.get(wl)
        if h and h["tf"] > 0:
            seen_verify.add(wl)
            to_web_verify.append(h)

    to_web_verify.sort(key=lambda h: (h["df"], h["tf"], h.get("web_hits", 0)), reverse=True)

    verdicts: dict[str, dict[str, Any]] = {}
    if enable_web_verify and to_web_verify:
        print(f"[WEB-VERIFY] Checking origin year for top {min(len(to_web_verify), 18)} candidates...", flush=True)
        verdicts = verify_candidates_origin_with_web(env, to_web_verify, current_ym, max_verify=18)

    zero_dropped = 0
    web_rejected = 0
    newly_saved = 0
    now_str = datetime.now(CST_TZ).strftime("%Y-%m-%d %H:%M")
    lex_by_w = {str(e.get("w") or "").strip().lower(): e for e in lexicon}

    # 更新已有记录的联网裁决结果（若之前误入库了老梗，从词库移除标记并写入 rejected！）
    for wl, vd in verdicts.items():
        if wl in llm_meta_map:
            if vd["is_old"]:
                llm_meta_map[wl]["era"] = "老梗"
            if vd["note"]:
                llm_meta_map[wl]["note"] = vd["note"]
        if wl in reg_by_w:
            rec = reg_by_w[wl]
            rec["web_checked"] = True
            rec["origin_year"] = vd["origin"]
            if vd["note"]:
                rec["note"] = vd["note"]
            if vd["is_old"]:
                rec["status"] = "rejected"
                rec["reject_reason"] = f"web_verify_old({vd['origin']})"
                web_rejected += 1
                # 若之前自动写入过 meme_lexicon_compact.json 且标记为 discovered，清理掉其新词身份
                if allow_lexicon_write and wl in lex_by_w and lex_by_w[wl].get("origin") == "discovered":
                    lex_by_w[wl].pop("first_seen", None)
                    lex_by_w[wl].pop("origin", None)
                    if re.fullmatch(r"\d{4}", vd["origin"]):
                        lex_by_w[wl]["y"] = int(vd["origin"])
                        lex_by_w[wl].pop("d", None)

    for entry in candidate_entries_added:
        w = entry["w"]
        wl = w.lower()
        meta = llm_meta_map.get(wl) or {}
        h = hit_by_w.get(wl)
        if not h or h["tf"] <= 0:
            zero_dropped += 1
            continue

        vd = verdicts.get(wl)
        if vd and vd["is_old"]:
            if wl not in reg_by_w:
                rec = {
                    "word": w,
                    "aliases": meta.get("aliases") or [],
                    "first_seen": current_ym,
                    "last_seen": current_ym,
                    "tf": h["tf"],
                    "df": h["df"],
                    "seen_days": h["seen_days"],
                    "seed_cooccur": h["seed_cooccur"],
                    "tag": meta.get("tag") or "老梗",
                    "source": meta.get("source") or h["top_src"],
                    "era": "老梗",
                    "origin_year": vd["origin"],
                    "web_checked": True,
                    "note": vd["note"] or meta.get("note") or "",
                    "sample": h.get("sample") or "",
                    "status": "rejected",
                    "reject_reason": f"web_verify_old({vd['origin']})",
                }
                discovered_reg["items"].append(rec)
                reg_by_w[wl] = rec
            continue

        age_st, _ = classify_word_age(h, current_ym, blacklist, prev_snapshots)
        if age_st == "old":
            continue

        qualifies_save = (
            h["tf"] >= 2
            and (
                h["df"] >= 2
                or (h["tf"] >= 3 and h["seed_cooccur"] >= 1)
                or h["sug_hits"] >= 2
                or h.get("web_hits", 0) >= 1
            )
        )
        # 若有智谱核验，只有非老梗才能 auto_added
        if vd and vd["is_old"]:
            qualifies_save = False

        if qualifies_save and wl not in lex_by_w:
            if allow_lexicon_write:
                lexicon.append(entry)
                lex_by_w[wl] = entry
            newly_saved += 1

        status = "auto_added" if qualifies_save else "pending"
        if wl in reg_by_w:
            rec = reg_by_w[wl]
            if rec.get("status") != "rejected":
                rec["last_seen"] = current_ym
                rec["tf"] = max(int(rec.get("tf") or 0), h["tf"])
                rec["df"] = max(int(rec.get("df") or 0), h["df"])
                rec["seen_days"] = max(int(rec.get("seen_days") or 0), h["seen_days"])
                rec["seed_cooccur"] = max(int(rec.get("seed_cooccur") or 0), h["seed_cooccur"])
                rec["status"] = "auto_added" if rec.get("status") == "auto_added" else status
                if vd:
                    rec["web_checked"] = True
                    rec["origin_year"] = vd["origin"]
                    if vd["note"]:
                        rec["note"] = vd["note"]
        else:
            rec = {
                "word": w,
                "aliases": meta.get("aliases") or [],
                "first_seen": current_ym,
                "last_seen": current_ym,
                "tf": h["tf"],
                "df": h["df"],
                "seen_days": h["seen_days"],
                "seed_cooccur": h["seed_cooccur"],
                "tag": meta.get("tag") or "新热梗",
                "source": meta.get("source") or h["top_src"],
                "era": meta.get("era") or "近期新词",
                "origin_year": vd["origin"] if vd else "待核",
                "web_checked": bool(vd),
                "note": (vd["note"] if vd and vd["note"] else meta.get("note") or ""),
                "sample": h.get("sample") or "",
                "status": status,
            }
            discovered_reg["items"].append(rec)
            reg_by_w[wl] = rec

    if allow_lexicon_write and (newly_saved > 0 or web_rejected > 0):
        save_json(LEXICON_COMPACT, lexicon, indent=None)
    if allow_lexicon_write and (candidate_entries_added or verdicts):
        discovered_reg["updatedAt"] = now_str
        discovered_reg["items"].sort(
            key=lambda r: (r.get("status") != "rejected", r.get("last_seen", ""), int(r.get("df") or 0), int(r.get("tf") or 0)),
            reverse=True,
        )
        save_json(DISCOVERED_PATH, discovered_reg, indent=2)

    stats = {
        "zero_dropped": zero_dropped,
        "web_checked": len(verdicts),
        "web_rejected": web_rejected,
        "newly_saved": newly_saved,
    }
    return all_hits, llm_meta_map, stats


def build_monthly_new_items(
    all_hits: list[dict[str, Any]],
    llm_meta_map: dict[str, dict[str, Any]],
    current_ym: str,
    blacklist: set[str],
    prev_snapshots: dict[str, list[dict[str, Any]]],
    discovered_reg: dict[str, Any],
    revived_watchlist: dict[str, dict[str, Any]] | None = None,
    limit: int = 15,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    reg_by_w = {str(it.get("word") or "").strip().lower(): it for it in (discovered_reg.get("items") or [])}
    rejected_words = {wl for wl, r in reg_by_w.items() if r.get("status") == "rejected"}
    watchlist = revived_watchlist or {}

    ranked_new: list[tuple[float, int, dict[str, Any], str, str]] = []
    suppressed_old: list[dict[str, Any]] = []

    for h in all_hits:
        w = h["word"]
        wl = w.lower()
        if h["tf"] < 1 or not (2 <= len(w) <= 10):
            continue
        if wl in rejected_words and wl not in watchlist:
            suppressed_old.append({**h, "old_reason": reg_by_w[wl].get("reject_reason") or "联网/人工驳回"})
            continue

        llm_meta = llm_meta_map.get(wl) or {}
        if llm_meta.get("era") == "老梗" and wl not in watchlist:
            suppressed_old.append({**h, "old_reason": "判老梗"})
            continue

        age_st, age_reason = classify_word_age(h, current_ym, blacklist, prev_snapshots, watchlist)
        if age_st == "old":
            suppressed_old.append({**h, "old_reason": age_reason})
            continue

        reg_rec = reg_by_w.get(wl) or {}
        is_revived = (age_st == "revived") or bool(reg_rec.get("revived")) or bool(llm_meta.get("revived"))
        is_llm_picked = bool(llm_meta)
        is_reg_fresh = reg_rec.get("status") in ("auto_added", "pending") and reg_rec.get("first_seen") == current_ym
        if h["tf"] < 2 and not is_llm_picked and not is_reg_fresh and age_st not in ("new", "revived"):
            continue

        if is_revived:
            tier_rank = 3 if (wl in watchlist or h["df"] >= 4) else 2
            fresh_boost = 1.55
        elif h.get("first_seen") == current_ym or (is_llm_picked and llm_meta.get("era") == "本月新词") or is_reg_fresh:
            tier_rank = 3
            fresh_boost = 1.65
        elif age_st == "new" or is_llm_picked:
            tier_rank = 2
            fresh_boost = 1.35
        else:
            tier_rank = 1
            fresh_boost = 1.0

        base_score = (
            h["df"] * 4.0
            + min(h["tf"], max(h["df"], 1) * 4)
            + h["seen_days"] * 2.0
            + min(h["seed_cooccur"], 12) * 1.2
            + (3.0 if h["sug_hits"] > 0 else 0.0)
            + (3.5 if h.get("web_hits", 0) > 0 else 0.0)
        )
        final_rank_score = base_score * fresh_boost
        ranked_new.append((final_rank_score, tier_rank, h, "revived" if is_revived else age_st, age_reason))

    ranked_new.sort(key=lambda x: (x[1] >= 2, x[0], x[2]["df"], x[2]["tf"]), reverse=True)
    suppressed_old.sort(key=lambda x: (x["df"], x["tf"]), reverse=True)

    items: list[dict[str, Any]] = []
    for _, tier_rank, h, age_st, age_reason in ranked_new[:limit]:
        w = h["word"]
        wl = w.lower()
        llm_meta = llm_meta_map.get(wl) or {}
        reg_rec = reg_by_w.get(wl) or {}
        watch_meta = watchlist.get(wl) or {}
        is_revived = (age_st == "revived")

        if is_revived:
            tag = str(watch_meta.get("type") or "翻红热梗").strip()[:8]
        else:
            default_tag = "本月新词" if tier_rank == 3 else ("近期新梗" if age_st == "new" else "低基线新词")
            tag = str(llm_meta.get("tag") or reg_rec.get("tag") or default_tag).strip()[:8]
        source = str(llm_meta.get("source") or reg_rec.get("source") or h["top_src"]).strip()[:10]
        raw_note = str(watch_meta.get("reason") or llm_meta.get("note") or reg_rec.get("note") or "").strip()

        stat_parts = [f"命中 {h['tf']} 次", f"跨 {h['df']} 视频"]
        if h["seen_days"] > 1:
            stat_parts.append(f"{h['seen_days']} 天")
        if h["sug_hits"] > 0:
            stat_parts.append(f"抖音联想{h['sug_hits']}")
        if h.get("web_hits", 0) > 0:
            stat_parts.append(f"全网{h['web_hits']}")
        stat_prefix = " · ".join(stat_parts)
        note = f"{stat_prefix} · {raw_note}" if raw_note else f"{stat_prefix}（{age_reason} · 标题{h['title_hits']}/热评{h['reply_hits']}）"

        item_obj: dict[str, Any] = {
            "rank": len(items) + 1,
            "word": w,
            "score": h["tf"],
            "df": h["df"],
            "seenDays": h["seen_days"],
            "isNew": (not is_revived) and tier_rank >= 2,
            "tag": tag,
            "source": source,
            "note": note[:86],
        }
        if is_revived:
            item_obj["revived"] = True
        items.append(item_obj)

    return items, suppressed_old


def save_monthly_snapshot(
    ym: str,
    now_str: str,
    docs: list[dict[str, Any]],
    all_hits: list[dict[str, Any]],
    blacklist: set[str],
    prev_snapshots: dict[str, list[dict[str, Any]]],
    new_items: list[dict[str, Any]],
    suppressed_old: list[dict[str, Any]],
) -> None:
    SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
    days = sorted({str(d.get("c") or "") for d in docs if d.get("c")})
    words_slim = []
    for h in all_hits[:600]:
        age_st, _ = classify_word_age(h, ym, blacklist, prev_snapshots)
        words_slim.append({
            "word": h["word"],
            "tf": h["tf"],
            "df": h["df"],
            "seen_days": h["seen_days"],
            "seed_cooccur": h["seed_cooccur"],
            "title_hits": h["title_hits"],
            "reply_hits": h["reply_hits"],
            "sug_hits": h["sug_hits"],
            "web_hits": h.get("web_hits", 0),
            "age": age_st,
        })
    days = sorted({str(d.get("c") or "") for d in docs if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(d.get("c") or ""))})
    recent_days = [d for d in days if d >= f"{shift_ym(ym, -1)}-23"]
    span_days = recent_days or days
    snap = {
        "ym": ym,
        "updatedAt": now_str,
        "poolDocs": len(docs),
        "poolChars": sum(len(str(d.get("x") or "")) for d in docs),
        "corpusDays": len(span_days),
        "windowSpan": f"{span_days[0]} ~ {span_days[-1]}" if span_days else "",
        "days": span_days,
        "topNewWords": [it["word"] for it in new_items],
        "filteredOldCount": len(suppressed_old),
        "words": words_slim,
    }
    save_json(SNAPSHOT_DIR / f"{ym}.json", snap, indent=2)


def main() -> None:
    now_dt = datetime.now(CST_TZ)
    default_start = (now_dt - timedelta(days=30)).strftime("%Y-%m-%d")

    parser = argparse.ArgumentParser(description="Monthly ACG/meme new-word closed-loop pipeline")
    parser.add_argument("--no-llm", action="store_true", help="Pure word-frequency without LongCat")
    parser.add_argument("--no-search", action="store_true", help="Disable Zhipu web_search verification & web corpus")
    parser.add_argument("--web-corpus", action="store_true", help="Force Zhipu monthly web corpus collection")
    parser.add_argument("--no-lexicon-write", action="store_true", help="Do not write discovered words back to lexicon")
    parser.add_argument("--no-pool-save", action="store_true", help="Do not persist corpus pool or snapshot")
    parser.add_argument("--skip-collect", action="store_true", help="Reuse existing monthly corpus pool")
    parser.add_argument("--refresh-watchlist", action="store_true", help="Run lightweight WBI backfill only for revived_watchlist.json")
    parser.add_argument("--ym", type=str, default=now_dt.strftime("%Y-%m"))
    parser.add_argument("--window-start", type=str, default=default_start, help="Backfill start date YYYY-MM-DD")
    parser.add_argument("--max-reply-videos", type=int, default=140)
    parser.add_argument("--popular-pages", type=int, default=3)
    parser.add_argument("--weekly-issues", type=int, default=5)
    args = parser.parse_args()

    env = load_env()
    existing = load_json(HOTWORDS_PATH, {})
    now_str = now_dt.strftime("%Y-%m-%d %H:%M")
    today = now_dt.strftime("%Y-%m-%d")
    annual = build_annual_from_csv(existing.get("annual"))

    y, mo = args.ym.split("-")
    ym_label = f"{int(y)}年{int(mo)}月"
    print(f"[CORPUS] {ym_label} new-word pipeline (window: {args.window_start} ~ {today})...", flush=True)

    revived_watchlist = load_revived_watchlist()

    # 1. 近 1 个月互联网语料采集 + 合并当月增量语料池
    existing_pool = load_corpus_pool(args.ym)
    if args.skip_collect and existing_pool:
        if args.refresh_watchlist and revived_watchlist:
            watch_docs = collect_watchlist_wbi_corpus(today, args.window_start, revived_watchlist)
            all_docs, added_count = merge_and_save_corpus_pool(
                args.ym,
                existing_pool,
                watch_docs,
                save=(not args.no_pool_save),
            )
        else:
            all_docs, added_count = existing_pool, 0
        print(f"[POOL] Reusing existing pool (--skip-collect): {len(all_docs)} docs (+{added_count} watch)", flush=True)
    else:
        bili_docs = collect_bili_corpus(
            today=today,
            window_start=args.window_start,
            max_reply_videos=args.max_reply_videos,
            popular_pages=args.popular_pages,
            weekly_issues=args.weekly_issues,
            enable_wbi_search=True,
        )
        watch_docs = collect_watchlist_wbi_corpus(today, args.window_start, revived_watchlist) if revived_watchlist else []
        dy_docs = collect_douyin_sug_corpus(today)
        web_docs: list[dict[str, Any]] = []
        existing_web_count = sum(1 for d in existing_pool if d.get("t") == "全网检索")
        if not args.no_search and (args.web_corpus or existing_web_count < 10):
            web_docs = collect_web_corpus_via_zhipu(env, ym_label, today, args.window_start)
        all_docs, added_count = merge_and_save_corpus_pool(
            args.ym,
            existing_pool,
            bili_docs + watch_docs + dy_docs + web_docs,
            save=(not args.no_pool_save),
        )

    total_chars = sum(len(str(d.get("x") or "")) for d in all_docs)
    n_titles = sum(1 for d in all_docs if d.get("t") == "标题简介")
    n_replies = sum(1 for d in all_docs if d.get("t") == "热评")
    n_sugs = sum(1 for d in all_docs if d.get("t") == "联想词")
    n_webs = sum(1 for d in all_docs if d.get("t") == "全网检索")
    days_sorted = sorted({
        str(d.get("c") or "") for d in all_docs
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(d.get("c") or "")) and str(d.get("c") or "") >= args.window_start
    })
    pool_days = len(days_sorted)
    span_str = f"{days_sorted[0][5:]}~{days_sorted[-1][5:]}" if days_sorted else today[5:]
    print(
        f"[POOL] {args.ym}: total={len(all_docs)} docs (+{added_count} new, {total_chars:,} chars, {pool_days} days [{span_str}]) | "
        f"视频={n_titles}, 热评={n_replies}, 抖音联想={n_sugs}, 全网={n_webs}",
        flush=True,
    )

    # 2. 首轮最长匹配消重词频 + 老词拦截 / 翻红判定
    lexicon = ensure_watchlist_in_lexicon(load_lexicon(), revived_watchlist)
    blacklist = load_evergreen_blacklist()
    prev_snapshots = load_prev_snapshots(args.ym)
    discovered_reg = load_discovered_registry()

    initial_hits, _ = compute_wordfreq_longest_match(all_docs, lexicon) if lexicon else ([], {})
    old_hits_preview: list[dict[str, Any]] = []
    fresh_hits_preview: list[dict[str, Any]] = []
    revived_hits_preview: list[dict[str, Any]] = []
    rejected_words = {
        str(it.get("word") or "").strip().lower()
        for it in (discovered_reg.get("items") or [])
        if it.get("status") == "rejected"
    }
    for h in initial_hits:
        wl = h["word"].lower()
        if wl in rejected_words and wl not in revived_watchlist:
            old_hits_preview.append({**h, "old_reason": "已驳回"})
            continue
        st, reason = classify_word_age(h, args.ym, blacklist, prev_snapshots, revived_watchlist)
        if st == "old":
            old_hits_preview.append({**h, "old_reason": reason})
        elif st == "revived":
            revived_hits_preview.append({**h, "revived_reason": reason})
            fresh_hits_preview.append(h)
        else:
            fresh_hits_preview.append(h)

    print(
        f"[FREQ-1] Lexicon={len(lexicon)}, matched={len(initial_hits)}, "
        f"old_blocked={len(old_hits_preview)}, revived={len(revived_hits_preview)}, fresh_cand={len(fresh_hits_preview)}",
        flush=True,
    )
    if revived_hits_preview:
        print("[REVIVED-1] " + ", ".join(f"{h['word']}({h['tf']}/{h['df']}v)" for h in revived_hits_preview[:12]), flush=True)
    if old_hits_preview:
        print("[OLD-BLOCK] " + ", ".join(f"{h['word']}({h['tf']})" for h in old_hits_preview[:15]), flush=True)
    if fresh_hits_preview:
        print("[FRESH-1] " + ", ".join(f"{h['word']}({h['tf']})" for h in fresh_hits_preview[:15]), flush=True)

    sources_used = [f"B站({n_titles}视频/{n_replies}热评)"]
    if n_sugs:
        sources_used.append(f"抖音联想({n_sugs})")
    if n_webs:
        sources_used.append(f"智谱全网({n_webs})")
    sources_used.append(f"近月池{len(all_docs)}条/{pool_days}天")
    sources_used.append(f"梗词库({len(lexicon)})")

    # 3. LongCat-2.5 分批新词挖掘 + 二次精确计数 + 智谱起源年份核验闭环
    llm_meta_map: dict[str, dict[str, Any]] = {}
    all_hits = initial_hits
    loop_stats = {"zero_dropped": 0, "web_checked": 0, "web_rejected": 0, "newly_saved": 0}
    mode_label = "纯词频·老词拦截"

    if not args.no_llm and all_docs and env.get("LONGCAT_API_KEY"):
        llm_candidates, llm_label = discover_new_memes_with_llm(
            env=env,
            ym_label=ym_label,
            window_start=args.window_start,
            docs=all_docs,
            suppressed_old=old_hits_preview,
            blacklist=blacklist,
            rejected_words=rejected_words,
        )
        print(f"[LLM] Proposed {len(llm_candidates)} unique new-word candidates", flush=True)
        all_hits, llm_meta_map, loop_stats = verify_and_close_loop(
            env=env,
            docs=all_docs,
            lexicon=lexicon,
            llm_candidates=llm_candidates,
            blacklist=blacklist,
            prev_snapshots=prev_snapshots,
            discovered_reg=discovered_reg,
            current_ym=args.ym,
            enable_web_verify=(not args.no_search),
            allow_lexicon_write=(not args.no_lexicon_write),
        )
        print(f"[LOOP] {loop_stats}", flush=True)
        sources_used.append(f"{llm_label}+二次计数")
        if loop_stats["web_checked"] > 0:
            sources_used.append(f"智谱年份核验({loop_stats['web_checked']})")
        mode_label = "近月闭环·智谱核验" if loop_stats["web_checked"] > 0 else "近月闭环·二次计数"
    else:
        sources_used.append("纯词频·老词拦截")

    # 4. 组装「本月新词速递」Top 15（含新词 + 翻红老梗/旧歌）
    items, suppressed_old = build_monthly_new_items(
        all_hits=all_hits,
        llm_meta_map=llm_meta_map,
        current_ym=args.ym,
        blacklist=blacklist,
        prev_snapshots=prev_snapshots,
        discovered_reg=discovered_reg,
        revived_watchlist=revived_watchlist,
        limit=15,
    )
    revived_items = [it["word"] for it in items if it.get("revived")]
    if not items and existing.get("monthly", {}).get("items"):
        print("[WARN] No new-word items met threshold; preserving previous items.", flush=True)
        items = existing["monthly"]["items"]

    # 5. 保存跨月快照
    if not args.no_pool_save:
        save_monthly_snapshot(
            ym=args.ym,
            now_str=now_str,
            docs=all_docs,
            all_hits=all_hits,
            blacklist=blacklist,
            prev_snapshots=prev_snapshots,
            new_items=items,
            suppressed_old=suppressed_old,
        )

    data = {
        "updatedAt": now_str,
        "annual": annual,
        "monthly": {
            "label": f"{y[-2:]}年{int(mo)}月新词速递",
            "ym": args.ym,
            "updatedAt": now_str,
            "paused": False,
            "mode": mode_label,
            "windowSpan": span_str,
            "sources": sources_used,
            "poolDocs": len(all_docs),
            "poolChars": total_chars,
            "corpusDays": pool_days,
            "filteredOldCount": len(suppressed_old),
            "revivedCount": len(revived_items),
            "revivedWords": revived_items,
            "newDiscoveredCount": loop_stats["newly_saved"],
            "webVerifiedCount": loop_stats["web_checked"],
            "webRejectedCount": loop_stats["web_rejected"],
            "suppressedOldPreview": [h["word"] for h in suppressed_old[:14]],
            "items": items,
        },
    }
    save_json(HOTWORDS_PATH, data, indent=2)
    print(
        f"[DONE] Saved {HOTWORDS_PATH}: label={data['monthly']['label']} items={len(items)} "
        f"revived={len(revived_items)} filtered_old={len(suppressed_old)} web_rejected={loop_stats['web_rejected']} newly_saved={loop_stats['newly_saved']}",
        flush=True,
    )
    if items:
        preview = ", ".join(f"{it['word']}({it['score']}/{it['df']}v)" for it in items)
        print(f"[TOP] {preview}", flush=True)


if __name__ == "__main__":
    main()
