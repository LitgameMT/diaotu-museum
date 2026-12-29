#!/usr/bin/env python3
"""
弔图博物馆 · LongCat-2.5 深度梗验核与纠错脚本（消耗 LongCat 月度会员额度 + 按需调用智谱付费联网搜索）
目标:
  把 原图 + GLM-OCR 文字 + 旧标题/注释 + 旧专题标签 喂给 LongCat-2.5，
  采用三阶段「按需联网核查」流水线：
    Stage 1) LongCat-2.5 看图初审，仅在涉及真实人物动态/新闻/时事/特定台词/不确定梗时给出 searchQuery
    Stage 2) 当 searchQuery 非空时，调用智谱 web_search（本地缓存去重，引擎池 search_std -> search_pro -> search_pro_quark 自动回退）
    Stage 3) 将检索摘要喂回 LongCat-2.5，结合原图核实定稿，杜绝脑补幻觉

用法:
  python scripts/longcat_audit.py --months 2026-02,2026-01 --priority-only --apply --workers 3
  python scripts/longcat_audit.py --months 2026-02 --only-ids DT-202602-001 --force-ids DT-202602-001
  python scripts/longcat_audit.py --all --reverse --workers 3 --apply --no-search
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
MANUAL_REV_FILE = CACHE_DIR / "manual_revisions.json"
SEARCH_CACHE_FILE = CACHE_DIR / "search_cache.json"
SEARCH_USAGE_FILE = CACHE_DIR / "search_usage.json"
ENV_FILE = PROJECT_ROOT / ".env.local"

ZHIPU_SEARCH_URL = "https://open.bigmodel.cn/api/paas/v4/web_search"
TAVILY_SEARCH_URL = "https://api.tavily.com/search"
DEFAULT_SEARCH_ENGINES = ["search_std", "search_pro", "search_pro_quark"]
ENGINE_QUOTAS = {
    "search_std": 500,
    "search_pro": 250,
    "search_pro_quark": 250,
}

PROTECTED_IDS_DEFAULT = {
    "DT-202406-001",
    "DT-202512-001",
    "DT-202611-001",
    "DT-202601-004",
    "DT-202401-001",
    "DT-202401-008",
}

# 明显由弱视觉模型产生的泛泛套话/高频误认线索（用于 --priority-only 快速先修最差的）
SUSPECT_PATTERN = re.compile(
    r"这幅作品|这幅画描绘|这幅图通过|图片展示了一个|这张照片捕捉了|展现了.*?的|反映了.*?的|"
    r"可能代表了|体现了.*?文化|原神|精灵之战|表达了对|幽默地暗示|引发了观众的好奇心|"
    r"画面描绘了|图中展示了一|令人印象深刻|情感纽带|视觉效果"
)

_rate_lock = threading.Lock()
_last_call_ts = 0.0
_search_rate_lock = threading.Lock()
_last_search_ts = 0.0
_search_state_lock = threading.Lock()
_save_lock = threading.Lock()
_net_lock = threading.Lock()
_net_fail_streak = 0
_exhausted_engines: set[str] = set()
# 国内官方 API（美团龙猫 / 智谱）强制直连，彻底绕过本地代理(如 127.0.0.1:7892)重启/关闭导致的 WinError 10061
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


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
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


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


def _try_parse_json_dict(raw: str) -> dict[str, Any] | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        fixed = re.sub(r",\s*([}\]])", r"\1", raw)
        try:
            obj = json.loads(fixed)
            return obj if isinstance(obj, dict) else None
        except json.JSONDecodeError:
            return None


def _iter_balanced_json_objects(text: str) -> list[str]:
    """扫描文本中的顶层平衡 {...} 片段，跳过 JSON 字符串内部的引号与转义括号。"""
    objs: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        if text[i] != "{":
            i += 1
            continue
        start = i
        depth = 0
        in_str = False
        esc = False
        while i < n:
            ch = text[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        objs.append(text[start : i + 1])
                        i += 1
                        break
            i += 1
        else:
            break
    return objs


def extract_json_obj(text: str) -> dict[str, Any] | None:
    text = (text or "").strip()
    if not text:
        return None
    # 1) 优先直接解析整体文本
    obj = _try_parse_json_dict(text)
    if obj is not None:
        return obj
    # 2) 从末尾逆向尝试 fenced code block（避免推理文本前部出现示例块）
    fenced = re.findall(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    for blk in reversed(fenced):
        obj = _try_parse_json_dict(blk)
        if obj is not None:
            return obj
    # 3) 去掉首尾围栏后再试一次整体解析
    stripped = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    stripped = re.sub(r"\s*```$", "", stripped).strip()
    obj = _try_parse_json_dict(stripped)
    if obj is not None:
        return obj
    # 4) 按平衡花括号逆向尝试（优先取末尾完整 JSON，避开前文说明文字里的花括号）
    for cand in reversed(_iter_balanced_json_objects(stripped)):
        obj = _try_parse_json_dict(cand)
        if obj is not None:
            return obj
    return None


def _log_json_parse_fail(
    model: str,
    finish_reason: str,
    content_raw: str,
    reason_raw: str,
    usage: Any,
) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        dbg_file = CACHE_DIR / "longcat_json_fail.log"
        # 防止调试日志无限膨胀：超过 2 MB 时保留后半段
        if dbg_file.exists() and dbg_file.stat().st_size > 2 * 1024 * 1024:
            tail = dbg_file.read_text(encoding="utf-8", errors="ignore")[-512 * 1024 :]
            dbg_file.write_text(tail, encoding="utf-8")
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        c_tail = content_raw[-300:].replace("\n", "\\n")
        r_tail = reason_raw[-300:].replace("\n", "\\n")
        line = (
            f"[{ts}] model={model} finish={finish_reason} "
            f"content_len={len(content_raw)} reason_len={len(reason_raw)} usage={usage}\n"
            f"  content_tail: {c_tail}\n"
            f"  reason_tail:  {r_tail}\n"
        )
        with _save_lock:
            with dbg_file.open("a", encoding="utf-8") as f:
                f.write(line)
    except Exception:
        pass


def throttle(min_interval: float = 0.35) -> None:
    global _last_call_ts
    with _rate_lock:
        now = time.time()
        wait = _last_call_ts + min_interval - now
        if wait > 0:
            time.sleep(wait)
        _last_call_ts = time.time()


def throttle_search(min_interval: float = 0.35) -> None:
    global _last_search_ts
    with _search_rate_lock:
        now = time.time()
        wait = _last_search_ts + min_interval - now
        if wait > 0:
            time.sleep(wait)
        _last_search_ts = time.time()


def _normalize_query(q: str) -> str:
    return re.sub(r"\s+", " ", (q or "").strip())[:68]


def _load_search_state() -> tuple[dict[str, Any], dict[str, Any]]:
    cache = load_json(SEARCH_CACHE_FILE, {})
    usage = load_json(
        SEARCH_USAGE_FILE,
        {
            "totalCalls": 0,
            "cacheHits": 0,
            "byEngine": {e: 0 for e in DEFAULT_SEARCH_ENGINES},
            "quotas": dict(ENGINE_QUOTAS),
            "exhausted": [],
            "lastQuery": "",
            "lastEngine": "",
            "updatedAt": "",
        },
    )
    if not isinstance(cache, dict):
        cache = {}
    if not isinstance(usage, dict):
        usage = {"totalCalls": 0, "cacheHits": 0, "byEngine": {}, "quotas": dict(ENGINE_QUOTAS), "exhausted": []}
    return cache, usage


def _urlopen_tavily(req: urllib.request.Request, timeout: int = 25):
    """Tavily 为海外接口：优先走系统代理，若代理未开则自动回退直连。"""
    try:
        return urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError:
        raise
    except Exception:
        return _DIRECT_OPENER.open(req, timeout=timeout)


def call_tavily_search(
    env: dict[str, str],
    query: str,
    count: int = 5,
) -> dict[str, Any]:
    """
    Tavily REST API 联网搜索（共享搜索缓存与用量统计，智谱配额耗尽后自动兜底）。
    返回: {"results": [...], "engine": str, "cached": bool, "error": str}
    """
    q = _normalize_query(query)
    if len(q) < 2:
        return {"results": [], "engine": "", "cached": False, "error": "empty_query"}
    api_key = env.get("TAVILY_API_KEY", "").strip()
    if not api_key:
        return {"results": [], "engine": "", "cached": False, "error": "missing_tavily_key"}

    with _search_state_lock:
        cache, usage = _load_search_state()
        if q in cache:
            rec = cache[q]
            usage["cacheHits"] = int(usage.get("cacheHits", 0)) + 1
            usage["lastQuery"] = q
            usage["lastEngine"] = f"{rec.get('engine', '')}(cache)"
            usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
            save_json(SEARCH_USAGE_FILE, usage)
            return {
                "results": rec.get("results") or [],
                "engine": rec.get("engine") or "cache",
                "cached": True,
                "error": "",
            }
        if "tavily" in (set(_exhausted_engines) | set(usage.get("exhausted") or [])):
            return {"results": [], "engine": "", "cached": False, "error": "tavily_exhausted"}

    payload = {
        "query": q,
        "search_depth": "basic",
        "max_results": min(count + 4, 10),
        "include_answer": False,
        "include_raw_content": False,
    }
    req = urllib.request.Request(
        TAVILY_SEARCH_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "diaotu-museum-audit/1.0",
        },
    )
    last_err = ""
    for attempt in range(2):
        throttle_search(0.35)
        try:
            with _urlopen_tavily(req, timeout=25) as r:
                d = json.loads(r.read().decode("utf-8", "ignore"))
                out: list[dict[str, str]] = []
                seen_keys: set[str] = set()
                for sr in (d.get("results") or []):
                    title = str(sr.get("title") or "").strip()
                    content = re.sub(r"\s+", " ", str(sr.get("content") or "")).strip()[:280]
                    pub = str(sr.get("published_date") or "").strip()
                    url = str(sr.get("url") or "").strip()
                    media = re.sub(r"^https?://(www\.)?", "", url).split("/")[0] if url else ""
                    if not (title or content):
                        continue
                    # 标题/摘要前缀去重，避免 BBC 中文、萌娘镜像等重复结果白占前 N 个坑位
                    norm_title = re.sub(r"[\s\-_|·—]+", "", title.lower())[:28]
                    norm_snip = re.sub(r"\s+", "", content.lower())[:42]
                    dedup_key = norm_title or norm_snip
                    if dedup_key in seen_keys or (norm_snip and norm_snip in seen_keys):
                        continue
                    seen_keys.add(dedup_key)
                    if norm_snip:
                        seen_keys.add(norm_snip)
                    out.append({
                        "title": title,
                        "content": content,
                        "publish_date": pub,
                        "media": media,
                    })
                    if len(out) >= count:
                        break
                with _search_state_lock:
                    cache, usage = _load_search_state()
                    cache[q] = {
                        "engine": "tavily",
                        "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                        "results": out,
                    }
                    save_json(SEARCH_CACHE_FILE, cache)
                    by_eng = usage.setdefault("byEngine", {})
                    by_eng["tavily"] = int(by_eng.get("tavily", 0)) + 1
                    usage["totalCalls"] = int(usage.get("totalCalls", 0)) + 1
                    usage["lastQuery"] = q
                    usage["lastEngine"] = "tavily"
                    usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
                    save_json(SEARCH_USAGE_FILE, usage)
                return {"results": out, "engine": "tavily", "cached": False, "error": ""}
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "ignore")
            last_err = f"tavily:HTTP{e.code}"
            if e.code in (401, 402, 403, 432, 433) or "quota" in body.lower() or "credit" in body.lower() or "usage limit" in body.lower():
                with _search_state_lock:
                    _exhausted_engines.add("tavily")
                    _, usage = _load_search_state()
                    usage["exhausted"] = sorted(set(usage.get("exhausted") or []) | {"tavily"})
                    usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
                    save_json(SEARCH_USAGE_FILE, usage)
                break
            if e.code in (429, 500, 502, 503, 504) and attempt == 0:
                time.sleep(2.0)
                continue
            break
        except Exception as e:
            last_err = f"tavily:{type(e).__name__}"
            if attempt == 0:
                time.sleep(1.5)
                continue
            break
    return {"results": [], "engine": "", "cached": False, "error": last_err or "tavily_failed"}


def call_zhipu_search(
    env: dict[str, str],
    query: str,
    engines: list[str],
    count: int = 5,
) -> dict[str, Any]:
    """
    带缓存与引擎池回退的联网搜索：优先使用智谱 web_search（search_std -> search_pro -> search_pro_quark），
    配额耗尽或缺失密钥时自动无缝切换至 Tavily REST API。
    返回: {"results": [...], "engine": str, "cached": bool, "error": str}
    """
    q = _normalize_query(query)
    if len(q) < 2:
        return {"results": [], "engine": "", "cached": False, "error": "empty_query"}
    api_key = env.get("ZHIPU_API_KEY", "").strip()
    has_tavily = bool(env.get("TAVILY_API_KEY", "").strip())

    # 如果显式只指定了 tavily，或智谱 key 缺失且已配 tavily，直接走 tavily
    if engines == ["tavily"] or (not api_key and has_tavily):
        return call_tavily_search(env, q, count=count)
    if not api_key:
        return {"results": [], "engine": "", "cached": False, "error": "missing_zhipu_key"}

    with _search_state_lock:
        cache, usage = _load_search_state()
        if q in cache:
            rec = cache[q]
            usage["cacheHits"] = int(usage.get("cacheHits", 0)) + 1
            usage["lastQuery"] = q
            usage["lastEngine"] = f"{rec.get('engine', '')}(cache)"
            usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
            save_json(SEARCH_USAGE_FILE, usage)
            return {
                "results": rec.get("results") or [],
                "engine": rec.get("engine") or "cache",
                "cached": True,
                "error": "",
            }
        exhausted = set(_exhausted_engines) | set(usage.get("exhausted") or [])

    last_err = ""
    tried_tavily = False
    for eng in engines:
        if eng == "tavily":
            tried_tavily = True
            tr = call_tavily_search(env, q, count=count)
            if not tr.get("error"):
                return tr
            last_err = tr.get("error") or last_err
            continue
        if eng in exhausted:
            continue
        payload = {
            "search_query": q,
            "search_engine": eng,
            "search_intent": False,
            "count": count,
            "content_size": "medium",
            "search_recency_filter": "noLimit",
        }
        req = urllib.request.Request(
            ZHIPU_SEARCH_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        )
        for attempt in range(2):
            throttle_search(0.35)
            try:
                with _DIRECT_OPENER.open(req, timeout=25) as r:
                    d = json.loads(r.read().decode("utf-8", "ignore"))
                    out: list[dict[str, str]] = []
                    for sr in (d.get("search_result") or [])[:count]:
                        title = str(sr.get("title") or "").strip()
                        content = re.sub(r"\s+", " ", str(sr.get("content") or "")).strip()[:280]
                        pub = str(sr.get("publish_date") or "").strip()
                        media = str(sr.get("media") or "").strip()
                        if title or content:
                            out.append({
                                "title": title,
                                "content": content,
                                "publish_date": pub,
                                "media": media,
                            })
                    with _search_state_lock:
                        cache, usage = _load_search_state()
                        cache[q] = {
                            "engine": eng,
                            "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                            "results": out,
                        }
                        save_json(SEARCH_CACHE_FILE, cache)
                        by_eng = usage.setdefault("byEngine", {})
                        by_eng[eng] = int(by_eng.get(eng, 0)) + 1
                        usage["totalCalls"] = int(usage.get("totalCalls", 0)) + 1
                        usage["quotas"] = dict(ENGINE_QUOTAS)
                        usage["lastQuery"] = q
                        usage["lastEngine"] = eng
                        usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
                        save_json(SEARCH_USAGE_FILE, usage)
                    return {"results": out, "engine": eng, "cached": False, "error": ""}
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "ignore")
                last_err = f"{eng}:HTTP{e.code}"
                # 1113 = 余额不足或无可用资源包；尝试切换下一个引擎
                if "1113" in body or "余额不足" in body or "资源包" in body:
                    with _search_state_lock:
                        _exhausted_engines.add(eng)
                        exhausted.add(eng)
                        _, usage = _load_search_state()
                        ex_list = sorted(set(usage.get("exhausted") or []) | {eng})
                        usage["exhausted"] = ex_list
                        usage["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
                        save_json(SEARCH_USAGE_FILE, usage)
                    break
                if e.code in (429, 500, 502, 503, 504) and attempt == 0:
                    time.sleep(2.0)
                    continue
                break
            except Exception as e:
                last_err = f"{eng}:{type(e).__name__}"
                if attempt == 0:
                    time.sleep(1.5)
                    continue
                break

    # 智谱引擎全部耗尽或暂不可用时，自动无缝回退至 Tavily
    if not tried_tavily and has_tavily and "tavily" not in exhausted:
        tr = call_tavily_search(env, q, count=count)
        if not tr.get("error"):
            return tr
        last_err = tr.get("error") or last_err

    return {"results": [], "engine": "", "cached": False, "error": last_err or "all_engines_exhausted"}


def wait_for_network_recovery(base_url: str, max_wait_sec: int = 1800) -> bool:
    """当连续出现网络/代理波动(URLError)时原地暂停等待恢复，绝不空滑跳过整个队列。"""
    probe_url = base_url.rstrip("/") + "/models"
    waited = 0
    while waited < max_wait_sec:
        print(f"[NET_WAIT] 网络/代理连接连续失败，暂停 30s 等待恢复 (已等 {waited}s)...", flush=True)
        time.sleep(30)
        waited += 30
        try:
            req = urllib.request.Request(probe_url, method="GET")
            with _DIRECT_OPENER.open(req, timeout=12):
                print(f"[NET_OK] 网络已恢复 (共等待 {waited}s)，继续执行验核。", flush=True)
                return True
        except urllib.error.HTTPError:
            # 收到 401/403/404 说明 TCP/TLS 已完全通畅
            print(f"[NET_OK] 网络已恢复 (共等待 {waited}s)，继续执行验核。", flush=True)
            return True
        except Exception as e:
            print(f"[NET_WAIT] 探测仍失败: {type(e).__name__}: {e}", flush=True)
    return False


DEFAULT_LONGCAT_FALLBACK = "LongCat-2.6-Flash-Preview"
_exhausted_longcat_models: set[str] = set()
_longcat_model_lock = threading.Lock()


def _is_longcat_quota_error(http_code: int, body: str) -> bool:
    if http_code == 402:
        return True
    low = (body or "").lower()
    keywords = (
        "quota",
        "insufficient",
        "balance",
        "credit",
        "billing",
        "exhaust",
        "usage limit",
        "exceeded your",
        "no available package",
        "out of token",
        "token limit",
        "额度",
        "余额",
        "不足",
        "耗尽",
        "用完",
        "套餐",
        "资源包",
        "欠费",
        "1113",
    )
    return any(k in low for k in keywords)


def _get_longcat_model_chain(env: dict[str, str]) -> list[str]:
    primary = env.get("LONGCAT_MODEL", "LongCat-2.5").strip() or "LongCat-2.5"
    fb_raw = env.get("LONGCAT_FALLBACK_MODELS", DEFAULT_LONGCAT_FALLBACK)
    fbs = [x.strip() for x in fb_raw.split(",") if x.strip()]
    chain: list[str] = []
    for m in [primary, *fbs]:
        if m not in chain:
            chain.append(m)
    return chain


def call_longcat(env: dict[str, str], b64: str | None, prompt: str, retries: int = 3) -> dict[str, Any]:
    global _net_fail_streak
    base = env.get("LONGCAT_BASE_URL", "https://api.longcat.chat/openai/v1").rstrip("/")
    model_chain = _get_longcat_model_chain(env)
    key = env["LONGCAT_API_KEY"]
    content: list[dict[str, Any]] = [{"type": "text", "text": prompt}]
    if b64:
        content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})

    last_err = ""
    for model in model_chain:
        with _longcat_model_lock:
            if model in _exhausted_longcat_models:
                continue
        max_tokens = int(env.get("LONGCAT_MAX_TOKENS", "8000") or "8000")
        payload = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": 0.25,
            "messages": [{"role": "user", "content": content}],
        }
        req = urllib.request.Request(
            base + "/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Authorization": "Bearer " + key,
                "Content-Type": "application/json",
                "Connection": "close",
            },
        )
        switched_model = False
        for attempt in range(retries):
            throttle(0.55)
            try:
                with _DIRECT_OPENER.open(req, timeout=210) as r:
                    with _net_lock:
                        _net_fail_streak = 0
                    d = json.loads(r.read().decode("utf-8"))
                    choice = d["choices"][0]
                    finish_reason = str(choice.get("finish_reason") or "")
                    msg = choice["message"]
                    content_raw = str(msg.get("content") or "").strip()
                    reason_raw = str(msg.get("reasoning_content") or "").strip()
                    parsed = extract_json_obj(content_raw) if content_raw else None
                    if not parsed and reason_raw:
                        parsed = extract_json_obj(reason_raw)
                    if parsed:
                        return parsed
                    _log_json_parse_fail(model, finish_reason, content_raw, reason_raw, d.get("usage"))
                    last_err = f"json_parse_fail({finish_reason or 'empty'})"
                    # 若已被长度截断，仍重试有限次但拉长间隔；普通格式问题快速重试
                    time.sleep((4.0 if finish_reason == "length" else 2.0) * (attempt + 1))
            except urllib.error.HTTPError as e:
                with _net_lock:
                    _net_fail_streak = 0
                err = e.read().decode("utf-8", "ignore")
                if "security_audit_fail" in err or "security_error" in err:
                    return {"skipped": "security_audit"}
                last_err = f"HTTP_{e.code}"
                # 额度耗尽/余额不足：立即标记该模型并无缝退行到下一个备用模型（如 LongCat-2.6-Flash-Preview）
                if _is_longcat_quota_error(e.code, err):
                    with _longcat_model_lock:
                        already = model in _exhausted_longcat_models
                        _exhausted_longcat_models.add(model)
                    if not already:
                        idx = model_chain.index(model)
                        nxt = model_chain[idx + 1] if idx + 1 < len(model_chain) else "NONE"
                        print(f"[MODEL_FALLBACK] {model} quota exhausted ({last_err}) -> switching to {nxt}", flush=True)
                    switched_model = True
                    break
                if e.code in (429, 500, 502, 503, 504):
                    time.sleep(3.0 * (attempt + 1))
                    continue
                return {"__retryable__": True, "__err__": last_err}
            except Exception as e:
                reason = getattr(e, "reason", None)
                short_reason = str(reason)[:60] if reason is not None else str(e)[:60]
                last_err = f"{type(e).__name__}:{short_reason}" if short_reason else type(e).__name__
                is_net = isinstance(e, (urllib.error.URLError, TimeoutError, ConnectionError, OSError))
                if is_net:
                    need_wait = False
                    with _net_lock:
                        _net_fail_streak += 1
                        if _net_fail_streak >= 4:
                            need_wait = True
                    if need_wait:
                        recovered = wait_for_network_recovery(base)
                        with _net_lock:
                            _net_fail_streak = 0 if recovered else _net_fail_streak
                        if recovered:
                            continue
                if attempt == retries - 1:
                    return {"__retryable__": True, "__err__": last_err}
                if is_net:
                    # RemoteDisconnected / 连接重置时拉长退避（15s -> 30s），避免连续撞上上游限流/断连
                    wait_s = 15.0 * (2 ** attempt)
                    time.sleep(min(wait_s, 60.0))
                else:
                    time.sleep(3.0 * (attempt + 1))
        if switched_model:
            continue
        # 若只是 json_parse_fail 或临时错误耗尽重试，不标记为配额耗尽，直接返回交给上层记录
        return {"__retryable__": True, "__err__": last_err or "max_retries"}
    return {"__retryable__": True, "__err__": last_err or "all_longcat_models_exhausted"}


def _clean_keywords(raw: Any) -> list[str]:
    if isinstance(raw, str):
        parts = re.split(r"[\s,，、;；/|]+", raw)
    elif isinstance(raw, list):
        parts = [str(x) for x in raw]
    else:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        tok = p.strip().strip("#").strip()
        if not tok or len(tok) > 18:
            continue
        low = tok.lower()
        if low in seen:
            continue
        seen.add(low)
        out.append(tok)
        if len(out) >= 6:
            break
    return out


def _clean_audit_obj(res: dict[str, Any]) -> dict[str, Any]:
    return {
        "changed": bool(res.get("changed", False)),
        "title": str(res.get("title") or "").strip()[:26],
        "caption": str(res.get("caption") or "").strip()[:240],
        "addEvents": [str(x).strip() for x in (res.get("addEvents") or []) if str(x).strip()],
        "removeEvents": [str(x).strip() for x in (res.get("removeEvents") or []) if str(x).strip()],
        "keywords": _clean_keywords(res.get("keywords")),
        "reason": str(res.get("reason") or "").strip()[:160],
    }


def audit_one(
    env: dict[str, str],
    it: dict[str, Any],
    ocr_txt: str,
    event_titles: list[str],
    old_event_titles: list[str],
    enable_search: bool = True,
    search_engines: list[str] | None = None,
) -> dict[str, Any]:
    engines = search_engines or list(DEFAULT_SEARCH_ENGINES)
    img_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["thumbPath"]
    if not img_path.exists():
        img_path = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["fullPath"]
    if not img_path.exists():
        return {"skipped": "missing_file"}
    try:
        full_p = ASSETS_PARENT / f"diaotu-assets-{it['year']}" / it["fullPath"]
        use_p = full_p if full_p.exists() else img_path
        b64 = img_to_jpeg_b64(use_p, max_side=860, quality=82)
    except Exception:
        return {"skipped": "bad_image"}

    topic_str = "、".join(event_titles)
    old_ev_str = "、".join(old_event_titles) if old_event_titles else "（无）"
    search_hint = ""
    search_json_field = ""
    if enable_search:
        search_hint = (
            "5. **严禁对现实人物或近期事件脑补原因！** 如果画面涉及现实人物动态（如某人去世/翻车/塌房/官宣/“XX已死”）、"
            "2023-2026年具体新闻热搜、你不完全确定的梗/台词/角色/作品出处，"
            "请在 searchQuery 中填写 **精炼的 2~5 个中文关键词**（如 `张雪峰 2026 新闻学`），我会自动联网查证再让你定稿；"
            "只有一眼就能完全确定、且不依赖现实新闻的自洽笑话/日常猫狗图，searchQuery 才留空 `\"\"`（节约搜索配额）。\n"
        )
        search_json_field = ',"searchQuery":"需要联网核实才填2到5个关键词，无需搜索留空"'

    prompt1 = (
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
        "4. 旧专题标签有没有误标或漏标？\n"
        f"{search_hint}\n"
        "如果旧标题、注释和标签都已准确到位且点破笑点，请输出 changed=false；"
        "只要有任何错认、漏梗或敷衍描述，必须输出 changed=true 并给出更精准的重写！\n"
        "注意：重写后的 title 和 caption 是给博物馆游客直接看的成品文案，**绝不要出现“旧注误认”“已修正”“原标注漏梗”等审校元话语**（纠错说明只写进 reason 字段）。\n"
        "严格只输出以下纯 JSON（不要 markdown 代码块）：\n"
        '{"changed":true,"title":"6到14字","caption":"30到95字直击笑点与出处的考据注释","addEvents":[],"removeEvents":[],"keywords":["3到6个检索关键词：作品/角色/热梗/事件"],"reason":"一句话说明纠错或补挖的深层梗"'
        f"{search_json_field}"
        "}"
    )

    res1 = call_longcat(env, b64, prompt1)
    if res1.get("skipped") or res1.get("__retryable__"):
        return res1

    draft = _clean_audit_obj(res1)
    sq = _normalize_query(str(res1.get("searchQuery") or ""))
    if not enable_search or len(sq) < 2:
        draft["researchVerified"] = False
        draft["searchQuery"] = ""
        draft["searchEngine"] = ""
        return draft

    # Stage 2: 按需调用智谱 web_search
    sr = call_zhipu_search(env, sq, engines, count=5)
    hits = sr.get("results") or []
    eng_used = sr.get("engine") or ""
    if not hits:
        draft["researchVerified"] = False
        draft["searchQuery"] = sq
        draft["searchEngine"] = eng_used or sr.get("error", "")
        draft["searchHits"] = 0
        return draft

    # Stage 3: 把检索事实 + 原图 + 初稿喂回 LongCat-2.5 核实定稿
    snippets = "\n".join(
        f"- [{h.get('publish_date') or '日期未知'} / {h.get('media') or '来源'}] {h.get('title','')}: {h.get('content','')}"
        for h in hits
    )
    prompt2 = (
        "你是「弔图博物馆」首席考据审校官。刚才你对这张展品发起了一轮联网核查，请**严格以联网检索到的现实事实为准**完成最终定稿，绝不可继续沿用任何与检索结果矛盾的猜测或幻觉！\n\n"
        f"展品编号：{it['catalogNo']}（断代：{it['ym']}）\n"
        f"OCR 文字：{ocr_txt[:420] if ocr_txt else '（无明显文字）'}\n"
        f"旧 AI 标题：{it.get('title') or '（空）'}\n"
        f"旧 AI 注释：{it.get('caption') or '（空）'}\n"
        f"初审草稿标题：{draft['title']}\n"
        f"初审草稿注释：{draft['caption']}\n"
        f"旧专题标签：{old_ev_str}\n"
        f"可选常设专题词表（严禁编造词表外的名称）：{topic_str}\n\n"
        f"联网检索词：{sq}\n"
        f"联网检索结果：\n{snippets}\n\n"
        "请结合原图与以上检索事实重新判断是否需要修正（相对「旧 AI 标题/注释/标签」判断 changed）：\n"
        "- 若检索结果揭示了关键背景（如真实人物逝世时间、重大事件、原作名场面、热梗来历），必须在 title/caption 中精准点破笑点与史实！\n"
        "- title 和 caption 是给游客看的成品文案，**绝不要出现“旧注误认”“据搜索结果”“已修正”等元话语**（核查说明只写进 reason）。\n"
        "- 严格只输出纯 JSON（不要 markdown 代码块）：\n"
        '{"changed":true,"title":"6到14字","caption":"35到105字直击笑点与史实的考据注释","addEvents":[],"removeEvents":[],"keywords":["3到6个检索关键词：作品/角色/热梗/事件"],"reason":"一句话说明纠错或联网查证的关键事实"}'
    )
    res2 = call_longcat(env, b64, prompt2)
    if res2.get("skipped") or res2.get("__retryable__"):
        # Stage 3 失败时退回初审草稿，但不标 verified
        draft["researchVerified"] = False
        draft["searchQuery"] = sq
        draft["searchEngine"] = eng_used
        draft["searchHits"] = len(hits)
        return draft

    final = _clean_audit_obj(res2)
    final["researchVerified"] = True
    final["searchQuery"] = sq
    final["searchEngine"] = eng_used
    final["searchCached"] = bool(sr.get("cached"))
    final["searchHits"] = len(hits)
    return final


def sync_events_for_month(ym: str, items: list[dict[str, Any]], protected_ids: set[str]) -> None:
    """重读磁盘最新 events.json，仅反向增量同步指定月份的专题归属，绝不覆盖中途新建/改名/删除的专题。"""
    latest_events = load_json(DATA_DIR / "events.json", [])
    ev_by_id = {e["id"]: e for e in latest_events}
    prefix = f"DT-{ym.replace('-', '')}-"
    # 仅清空本月份非受保护条目的旧映射，再按当前 items 的 eventIds 重建
    for ev in latest_events:
        ev["itemIds"] = [
            x for x in (ev.get("itemIds") or [])
            if not x.startswith(prefix) or x in protected_ids
        ]
    for it in items:
        if it["id"] in protected_ids:
            continue
        for eid in (it.get("eventIds") or []):
            if eid in ev_by_id:
                ev_by_id[eid]["itemIds"].append(it["id"])
    for ev in latest_events:
        ev["itemIds"] = sorted(set(ev.get("itemIds") or []))
    save_json(DATA_DIR / "events.json", latest_events)


def rebuild_search_index() -> None:
    months = load_json(DATA_DIR / "months.json", [])
    idx = []
    for m in months:
        mp = ITEMS_DIR / f"{m['key']}.json"
        if not mp.exists():
            continue
        for it in load_json(mp, []):
            entry = {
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
            }
            if it.get("keywords"):
                entry["keywords"] = it["keywords"]
            idx.append(entry)
    save_json(DATA_DIR / "search-index.json", idx)


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit & upgrade AI meme annotations using LongCat-2.5")
    parser.add_argument("--months", type=str, default="", help="Comma separated YYYY-MM")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--reverse", action="store_true", help="Newest months first")
    parser.add_argument("--priority-only", action="store_true", help="Only audit items matching suspect weak/generic phrases")
    parser.add_argument(
        "--full-years",
        type=str,
        default="",
        help="Comma separated years that ignore --priority-only and audit ALL items, e.g. 2020,2021,2022",
    )
    parser.add_argument("--only-ids", type=str, default="", help="Comma separated catalog/item IDs")
    parser.add_argument("--force-ids", type=str, default="", help="Comma separated IDs to re-audit even if cached")
    parser.add_argument("--skip-ids", type=str, default="", help="Additional IDs to preserve untouched")
    parser.add_argument("--no-search", action="store_true", help="Disable Zhipu paid web_search verification")
    parser.add_argument(
        "--search-engines",
        type=str,
        default=",".join(DEFAULT_SEARCH_ENGINES),
        help="Fallback engine order, e.g. search_std,search_pro,search_pro_quark",
    )
    parser.add_argument("--limit", type=int, default=0, help="Max items per month (0 = all)")
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    enable_search = not args.no_search
    search_engines = [x.strip() for x in args.search_engines.split(",") if x.strip()] or list(DEFAULT_SEARCH_ENGINES)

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
    force_ids = {x.strip() for x in args.force_ids.split(",") if x.strip()}
    full_years = {x.strip() for x in args.full_years.split(",") if x.strip()}
    manual_revs = load_json(MANUAL_REV_FILE, {})
    manual_exempt_ids = set(manual_revs.keys()) if isinstance(manual_revs, dict) else set()
    skip_ids = (
        set(PROTECTED_IDS_DEFAULT)
        | manual_exempt_ids
        | {x.strip() for x in args.skip_ids.split(",") if x.strip()}
    ) - force_ids
    if manual_exempt_ids:
        print(
            f"[EXEMPT] Loaded {len(manual_exempt_ids)} human-reviewed exempt items from manual_revisions.json "
            f"(AI audit will skip them unless in --force-ids).",
            flush=True,
        )

    events = load_json(DATA_DIR / "events.json", [])
    ev_by_id = {e["id"]: e for e in events}
    ev_by_title = {e["title"]: e for e in events}
    event_titles = [e["title"] for e in events]

    total_audited = 0
    total_changed = 0
    total_failed = 0
    total_verified = 0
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
            if it.get("humanVerified") and it["id"] not in force_ids:
                continue
            if only_ids and it["id"] not in only_ids:
                continue
            if it["id"] in audit_cache and it["id"] not in force_ids:
                continue
            is_full_year = ym[:4] in full_years
            if args.priority_only and not is_full_year and not only_ids and it["id"] not in force_ids:
                blob = f"{it.get('title', '')} {it.get('caption', '')}"
                if not SUSPECT_PATTERN.search(blob) and (it.get("caption") or "").strip():
                    continue
            candidates.append(it)
        if args.limit > 0:
            candidates = candidates[: args.limit]

        if candidates:
            print(
                f"[AUDIT] {ym}: checking {len(candidates)}/{len(items)} items "
                f"(LongCat-2.5, workers={args.workers}, mode={'FULL' if ym[:4] in full_years or not args.priority_only else 'priority'}, "
                f"web_search={'ON:' + '>'.join(search_engines) if enable_search else 'OFF'})...",
                flush=True,
            )
            mt0 = time.time()
            done = 0
            changed_m = 0
            failed_m = 0
            verified_m = 0
            with ThreadPoolExecutor(max_workers=args.workers) as ex:
                fut_map = {
                    ex.submit(
                        audit_one,
                        env,
                        it,
                        ocr_map.get(it["id"], ""),
                        event_titles,
                        [ev_by_id[eid]["title"] for eid in it.get("eventIds", []) if eid in ev_by_id],
                        enable_search,
                        search_engines,
                    ): it
                    for it in candidates
                }
                for fut in as_completed(fut_map):
                    it = fut_map[fut]
                    try:
                        res = fut.result()
                    except Exception as e:
                        res = {"__retryable__": True, "__err__": type(e).__name__}
                    done += 1
                    if res.get("__retryable__"):
                        failed_m += 1
                        print(
                            f"  [{ym}] {done}/{len(candidates)} {it['id']} RETRYABLE({res.get('__err__','err')})",
                            flush=True,
                        )
                        continue
                    with _save_lock:
                        audit_cache[it["id"]] = res
                        save_json(audit_cache_path, audit_cache)
                    if res.get("changed"):
                        changed_m += 1
                    if res.get("researchVerified"):
                        verified_m += 1
                    web_tag = ""
                    if res.get("searchQuery"):
                        flag = "cache" if res.get("searchCached") else ("ok" if res.get("researchVerified") else "miss")
                        web_tag = f" web={res.get('searchEngine','?')}/{flag}:\"{res['searchQuery'][:18]}\""
                    if res.get("skipped"):
                        print(f"  [{ym}] {done}/{len(candidates)} {it['id']} SKIP({res['skipped']})", flush=True)
                    else:
                        print(
                            f"  [{ym}] {done}/{len(candidates)} {it['id']} "
                            f"up={'Y' if res.get('changed') else 'N'}{web_tag} "
                            f"(upgraded={changed_m}, web={verified_m}, {time.time()-mt0:.1f}s)",
                            flush=True,
                        )
            total_audited += done - failed_m
            total_changed += changed_m
            total_failed += failed_m
            total_verified += verified_m

        if args.apply:
            # 每次落盘前重读最新磁盘 items 与 events，避免长跑期间覆盖人工批注或线上新专题
            disk_items: list[dict[str, Any]] = load_json(mp, items)
            latest_events = load_json(DATA_DIR / "events.json", [])
            ev_by_title = {e["title"]: e for e in latest_events}
            ev_by_id_live = {e["id"]: e for e in latest_events}
            file_changed = False
            for it in disk_items:
                if it["id"] in skip_ids:
                    continue
                if it.get("humanVerified") and it["id"] not in force_ids:
                    continue
                rec = audit_cache.get(it["id"])
                if not rec or rec.get("skipped"):
                    continue
                # 无论 changed 真假，只要产出了新索引关键词且原条为空/需要补充，均写入 keywords
                rec_kws = _clean_keywords(rec.get("keywords"))
                if not rec_kws and rec.get("searchQuery"):
                    rec_kws = _clean_keywords(rec.get("searchQuery"))
                if rec_kws and not it.get("keywords"):
                    it["keywords"] = rec_kws
                    file_changed = True
                if not rec.get("changed"):
                    continue
                if rec.get("title"):
                    it["title"] = rec["title"]
                    file_changed = True
                if rec.get("caption"):
                    it["caption"] = rec["caption"]
                    file_changed = True
                if rec_kws and it.get("keywords") != rec_kws:
                    merged_kws = list(dict.fromkeys([*(it.get("keywords") or []), *rec_kws]))[:6]
                    if merged_kws != list(it.get("keywords") or []):
                        it["keywords"] = merged_kws
                        file_changed = True
                cur_eids = [x for x in (it.get("eventIds") or []) if x in ev_by_id_live]
                for rm_title in rec.get("removeEvents") or []:
                    ev_obj = ev_by_title.get(rm_title)
                    if ev_obj and ev_obj["id"] in cur_eids:
                        cur_eids = [x for x in cur_eids if x != ev_obj["id"]]
                        file_changed = True
                for add_title in rec.get("addEvents") or []:
                    ev_obj = ev_by_title.get(add_title)
                    if ev_obj and ev_obj["id"] not in cur_eids:
                        cur_eids.append(ev_obj["id"])
                        file_changed = True
                if cur_eids != list(it.get("eventIds") or []):
                    file_changed = True
                it["eventIds"] = cur_eids
            if file_changed:
                save_json(mp, disk_items)
                sync_events_for_month(ym, disk_items, skip_ids)
                rebuild_search_index()
                print(f"  [SAVED] {ym} updated with LongCat-2.5 audit fixes (events & search-index synced)", flush=True)

    print(
        f"\n=== LONGCAT AUDIT DONE ({time.time()-t_all:.1f}s): "
        f"audited={total_audited}, upgraded={total_changed}, web_verified={total_verified}, failed={total_failed} ===",
        flush=True,
    )


if __name__ == "__main__":
    main()
