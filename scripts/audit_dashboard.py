#!/usr/bin/env python3
"""
弔图博物馆 · LongCat-2.5 验核实时进度看板（零依赖本地网页）
启动后访问: http://127.0.0.1:8787/
"""
from __future__ import annotations

import json
import mimetypes
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent
CACHE_DIR = PROJECT_ROOT / "scripts" / ".ai_cache"
AUDIT_DIR = CACHE_DIR / "longcat_audit"
SEARCH_USAGE_FILE = CACHE_DIR / "search_usage.json"
LOG_FILE = CACHE_DIR / "longcat_audit_2026.log"
ERR_FILE = CACHE_DIR / "longcat_audit_2026.err"

SUSPECT_PATTERN = re.compile(
    r"这幅作品|这幅画描绘|这幅图通过|图片展示了一个|这张照片捕捉了|展现了.*?的|反映了.*?的|"
    r"可能代表了|体现了.*?文化|原神|精灵之战|表达了对|幽默地暗示|引发了观众的好奇心|"
    r"画面描绘了|图中展示了一|令人印象深刻|情感纽带|视觉效果"
)

PORT = 8787

HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>LongCat 验核实时进度 · 弔图博物馆</title>
<style>
  :root {
    --bg: #f6f1e7; --card: #fbf8f2; --sub: #ede5d6; --ink: #1e1b18;
    --muted: #5b5044; --border: #d7cab3; --accent: #b43326; --gold: #947236;
    --ok: #2f7d4d; --soft: rgba(180,51,38,.09);
  }
  [data-theme="dark"] {
    --bg: #141210; --card: #211c17; --sub: #1b1815; --ink: #f1e9db;
    --muted: #b4a794; --border: #3a332a; --accent: #d95344; --gold: #c9a55c;
    --ok: #59b377; --soft: rgba(217,83,68,.16);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--ink); line-height: 1.5;
  }
  .wrap { max-width: 1220px; margin: 0 auto; padding: 20px; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    flex-wrap: wrap; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 18px;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .seal {
    width: 34px; height: 34px; border-radius: 5px; background: var(--accent); color: #fbf8f2;
    display: grid; place-items: center; font-weight: 700; font-size: 18px;
  }
  h1 { margin: 0; font-size: 20px; }
  .sub { font-size: 13px; color: var(--muted); }
  .ctrls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  button {
    border: 1px solid var(--border); background: var(--card); color: var(--ink);
    padding: 6px 12px; border-radius: 4px; cursor: pointer; font-size: 13px;
  }
  button.active { border-color: var(--accent); background: var(--soft); color: var(--accent); font-weight: 600; }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
    border-radius: 999px; font-size: 13px; font-weight: 600;
    background: var(--sub); border: 1px solid var(--border);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .dot.run { background: var(--ok); box-shadow: 0 0 0 4px rgba(47,125,77,.2); animation: pulse 1.6s infinite; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi {
    background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 14px 16px;
  }
  .kpi .k { font-size: 13px; color: var(--muted); }
  .kpi .v { font-size: 28px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .kpi .v.accent { color: var(--accent); }
  .kpi .v.ok { color: var(--ok); }
  .panel {
    background: var(--card); border: 1px solid var(--border); border-radius: 6px;
    padding: 16px; margin-bottom: 16px;
  }
  .panel h2 { margin: 0 0 12px; font-size: 15px; display: flex; justify-content: space-between; align-items: center; }
  .bar-bg { height: 10px; background: var(--sub); border-radius: 999px; overflow: hidden; border: 1px solid var(--border); }
  .bar-fg { height: 100%; background: linear-gradient(90deg, var(--accent), var(--gold)); transition: width .35s ease; }
  .months-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 10px; }
  .m-card {
    padding: 10px; border: 1px solid var(--border); border-radius: 5px; background: var(--bg);
    cursor: pointer;
  }
  .m-card.sel { border-color: var(--accent); background: var(--soft); }
  .m-head { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  .m-meta { font-size: 12px; color: var(--muted); margin-top: 5px; display: flex; justify-content: space-between; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; }
  .item-card {
    display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 12px;
    padding: 12px; border: 1px solid var(--border); border-radius: 5px; background: var(--bg);
  }
  .item-card img {
    width: 96px; height: 96px; object-fit: cover; border-radius: 4px;
    border: 1px solid var(--border); background: var(--sub);
  }
  .it-id { font-size: 12px; color: var(--muted); display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 3px; background: var(--accent); color: #fff; }
  .badge.same { background: var(--muted); }
  .badge.skip { background: var(--gold); }
  .badge.web { background: #1f5e8c; }
  .it-search { font-size: 11px; color: #1f5e8c; margin: 3px 0 0; }
  [data-theme="dark"] .badge.web { background: #3b82b6; }
  [data-theme="dark"] .it-search { color: #79b8e6; }
  .it-title { font-weight: 700; margin: 3px 0; font-size: 14px; }
  .it-cap { font-size: 13px; color: var(--ink); margin: 0; }
  .it-reason { font-size: 12px; color: var(--accent); margin: 5px 0 0; padding-top: 5px; border-top: 1px dashed var(--border); }
  pre.log {
    margin: 0; padding: 12px; background: var(--sub); border: 1px solid var(--border);
    border-radius: 5px; font-size: 12px; max-height: 260px; overflow: auto; white-space: pre-wrap;
    font-family: ui-monospace, Consolas, monospace;
  }
  @media (max-width: 760px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .cards { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="seal">审</div>
      <div>
        <h1>LongCat-2.5 验核实时进度</h1>
        <div class="sub" id="updated">正在加载状态…</div>
      </div>
    </div>
    <div class="ctrls">
      <span class="pill"><span class="dot" id="runDot"></span><span id="runTxt">检测中</span></span>
      <button id="toggleAuto" class="active">自动刷新：开 (3s)</button>
      <button id="filterChanged" class="active">仅看已纠错升级</button>
      <button id="refreshNow">立即刷新</button>
      <button id="themeBtn">深色</button>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="k">2026 优先条目完成</div><div class="v" id="kDone">-</div></div>
    <div class="kpi"><div class="k">已纠错 / 挖深层梗</div><div class="v accent" id="kUp">-</div></div>
    <div class="kpi"><div class="k">联网搜索用量（缓存命中）</div><div class="v" id="kSearch" style="color:#1f5e8c">-</div></div>
    <div class="kpi"><div class="k">进度 / 保留·跳过</div><div class="v ok" id="kPct">-</div></div>
  </section>

  <section class="panel">
    <h2><span>2026 各月验核进度（点击月份可筛选下方卡片）</span><span class="sub" id="totalBarTxt"></span></h2>
    <div class="bar-bg" style="margin-bottom:14px"><div class="bar-fg" id="totalBar" style="width:0%"></div></div>
    <div class="months-grid" id="monthsGrid"></div>
  </section>

  <section class="panel">
    <h2>
      <span id="cardsTitle">最新 LongCat-2.5 验核结果</span>
      <span class="sub" id="cardsMeta"></span>
    </h2>
    <div class="cards" id="cardsGrid"></div>
  </section>

  <section class="panel">
    <h2><span>后台日志（longcat_audit_2026.log）</span><span class="sub" id="pidTxt"></span></h2>
    <pre class="log" id="logBox"></pre>
  </section>
</div>

<script>
  let autoOn = true;
  let onlyChanged = true;
  let selMonth = '';
  let timer = null;

  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  async function load() {
    const qs = new URLSearchParams();
    if (selMonth) qs.set('month', selMonth);
    if (onlyChanged) qs.set('changed', '1');
    const res = await fetch('/api/status?' + qs.toString(), { cache: 'no-store' });
    const d = await res.json();

    const su = d.searchUsage || {};
    const engTxt = su.byEngine ? Object.entries(su.byEngine).map(([k,v]) => `${k.replace('search_','')}:${v}`).join(' · ') : '';
    $('updated').textContent = `更新时间：${d.now} ｜ 全馆已缓存审校 ${d.allAudited} 条` + (engTxt ? ` ｜ 智谱搜索 ${engTxt}` : '');
    $('runDot').className = 'dot' + (d.running ? ' run' : '');
    $('runTxt').textContent = d.running ? `运行中 (PID ${d.pids.join(',')})` : '已空闲 / 已完成';
    $('pidTxt').textContent = d.errTail ? '检测到 stderr 输出' : 'stdout 实时追踪';

    const pct = d.targetTotal > 0 ? Math.min(100, d.targetDone / d.targetTotal * 100) : 0;
    $('kDone').textContent = `${d.targetDone} / ${d.targetTotal}`;
    $('kUp').textContent = d.upgraded;
    $('kSearch').textContent = `${su.totalCalls || 0} / 1000 (${su.cacheHits || 0})`;
    $('kPct').textContent = `${pct.toFixed(1)}%`;
    $('totalBar').style.width = pct.toFixed(1) + '%';
    $('totalBarTxt').textContent = (d.etaText ? `预计剩余：${d.etaText} ｜ ` : '') + `保留 ${d.kept} / 跳过 ${d.skipped} ｜ 已联网查证 ${d.webVerified || 0} 条`;

    $('monthsGrid').innerHTML = d.months.map((m) => {
      const mp = m.target > 0 ? Math.min(100, m.done / m.target * 100) : 100;
      const cls = 'm-card' + (selMonth === m.ym ? ' sel' : '');
      return `<div class="${cls}" data-ym="${m.ym}">
        <div class="m-head"><span>${m.ym}</span><span>${m.done}/${m.target}</span></div>
        <div class="bar-bg"><div class="bar-fg" style="width:${mp.toFixed(1)}%"></div></div>
        <div class="m-meta"><span>升级 ${m.upgraded}</span><span>${mp.toFixed(0)}%</span></div>
      </div>`;
    }).join('');
    document.querySelectorAll('.m-card').forEach((el) => {
      el.onclick = () => {
        const ym = el.getAttribute('data-ym');
        selMonth = selMonth === ym ? '' : ym;
        load();
      };
    });

    $('cardsTitle').textContent = (selMonth ? `${selMonth} ` : '全月 ') + (onlyChanged ? '已纠错升级展品' : '最近审校展品');
    $('cardsMeta').textContent = `展示 ${d.recent.length} 条`;
    $('cardsGrid').innerHTML = d.recent.length === 0
      ? '<div class="sub">当前筛选下暂无记录，请稍候等待批次落盘…</div>'
      : d.recent.map((it) => {
          const badge = it.skipped
            ? `<span class="badge skip">跳过:${esc(it.skipped)}</span>`
            : it.changed
              ? `<span class="badge">已升级</span>`
              : `<span class="badge same">保留</span>`;
          const webBadge = it.researchVerified
            ? `<span class="badge web">已联网·${esc(it.searchEngine || 'web')}</span>`
            : '';
          return `<div class="item-card">
            <img src="/asset?year=${it.year}&path=${encodeURIComponent(it.thumbPath)}" alt="${esc(it.id)}" loading="lazy" />
            <div>
              <div class="it-id"><strong>${esc(it.id)}</strong>${badge}${webBadge}</div>
              <div class="it-title">${esc(it.title || '（无标题变化）')}</div>
              <p class="it-cap">${esc(it.caption || '')}</p>
              ${it.searchQuery ? `<p class="it-search">检索词：${esc(it.searchQuery)}</p>` : ''}
              ${it.reason ? `<p class="it-reason">考据理由：${esc(it.reason)}</p>` : ''}
            </div>
          </div>`;
        }).join('');

    $('logBox').textContent = d.logTail + (d.errTail ? '\n\n--- STDERR ---\n' + d.errTail : '');
    $('logBox').scrollTop = $('logBox').scrollHeight;
  }

  $('toggleAuto').onclick = () => {
    autoOn = !autoOn;
    $('toggleAuto').classList.toggle('active', autoOn);
    $('toggleAuto').textContent = autoOn ? '自动刷新：开 (3s)' : '自动刷新：暂停';
    if (autoOn) { load(); timer = setInterval(load, 3000); }
    else { clearInterval(timer); timer = null; }
  };
  $('filterChanged').onclick = () => {
    onlyChanged = !onlyChanged;
    $('filterChanged').classList.toggle('active', onlyChanged);
    $('filterChanged').textContent = onlyChanged ? '仅看已纠错升级' : '显示全部已审校';
    load();
  };
  $('refreshNow').onclick = () => load();
  $('themeBtn').onclick = () => {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'light' : 'dark');
    $('themeBtn').textContent = dark ? '深色' : '浅色';
  };

  load();
  timer = setInterval(load, 3000);
</script>
</body>
</html>
"""


def find_running_pids() -> list[int]:
    try:
        out = subprocess.check_output(
            [
                "powershell", "-NoProfile", "-Command",
                "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*longcat_audit.py*' } | Select-Object -ExpandProperty ProcessId",
            ],
            text=True,
            timeout=6,
            stderr=subprocess.DEVNULL,
        )
        return [int(x.strip()) for x in out.splitlines() if x.strip().isdigit()]
    except Exception:
        return []


def read_text_smart(path: Path) -> str:
    if not path.exists():
        return ""
    raw = path.read_bytes()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="ignore")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("gbk", errors="ignore")


def compute_target_counts(months: list[str]) -> dict[str, int]:
    """用缓存 + 当前 log 中 reporting 行准确得出目标件数。"""
    targets: dict[str, int] = {}
    for ym in months:
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            targets[ym] = 0
            continue
        arr = json.loads(mp.read_text(encoding="utf-8"))
        c = 0
        for it in arr:
            if it["id"] in {"DT-202406-001", "DT-202512-001", "DT-202611-001"}:
                continue
            blob = f"{it.get('title','')} {it.get('caption','')}"
            if SUSPECT_PATTERN.search(blob) or not (it.get("caption") or "").strip():
                c += 1
        targets[ym] = c
    # 若日志已经打印了精确 checking N/M，则以日志里的 N+已有缓存 为准
    if LOG_FILE.exists():
        log_txt = read_text_smart(LOG_FILE)
        for m in re.finditer(r"\[AUDIT\]\s+(\d{4}-\d{2}):\s+checking\s+(\d+)/(\d+)", log_txt):
            ym, n = m.group(1), int(m.group(2))
            if ym in targets and n > 0:
                ap = AUDIT_DIR / f"{ym}.json"
                base = 1 if ym == "2026-11" and ap.exists() else 0
                targets[ym] = max(targets[ym], n + base)
    return targets


def tail_file(path: Path, max_lines: int = 40) -> str:
    if not path.exists():
        return "（暂无日志）"
    lines = read_text_smart(path).splitlines()
    return "\n".join(lines[-max_lines:])


def build_status(month_filter: str, only_changed: bool) -> dict[str, Any]:
    from datetime import datetime
    months_2026 = ["2026-11", "2026-10", "2026-09", "2026-07", "2026-06", "2026-05", "2026-04", "2026-03", "2026-02", "2026-01"]
    targets = compute_target_counts(months_2026)

    month_stats = []
    target_total = 0
    target_done = 0
    upgraded_total = 0
    kept_total = 0
    skipped_total = 0
    web_verified_total = 0
    all_audited = 0

    recent_candidates: list[tuple[float, dict[str, Any]]] = []
    item_thumb_cache: dict[str, tuple[int, str, str, str]] = {}

    # 扫描全部已存在的 audit 缓存
    audit_files = sorted(AUDIT_DIR.glob("*.json")) if AUDIT_DIR.exists() else []
    by_ym_cache: dict[str, dict[str, Any]] = {}
    for af in audit_files:
        try:
            d = json.loads(af.read_text(encoding="utf-8"))
        except Exception:
            continue
        by_ym_cache[af.stem] = d
        all_audited += len(d)

    for ym in months_2026:
        d = by_ym_cache.get(ym, {})
        done = len(d)
        up = sum(1 for v in d.values() if v.get("changed"))
        sk = sum(1 for v in d.values() if v.get("skipped"))
        wv = sum(1 for v in d.values() if v.get("researchVerified"))
        kp = done - up - sk
        tgt = max(targets.get(ym, 0), done)
        target_total += tgt
        target_done += done
        upgraded_total += up
        kept_total += kp
        skipped_total += sk
        web_verified_total += wv
        month_stats.append({"ym": ym, "done": done, "target": tgt, "upgraded": up, "skipped": sk})

    # 读取匹配筛选条件的展品卡片
    scan_yms = [month_filter] if month_filter else sorted(by_ym_cache.keys(), reverse=True)
    for ym in scan_yms:
        d = by_ym_cache.get(ym, {})
        if not d:
            continue
        mp = ITEMS_DIR / f"{ym}.json"
        if mp.exists():
            try:
                for it in json.loads(mp.read_text(encoding="utf-8")):
                    item_thumb_cache[it["id"]] = (it["year"], it["thumbPath"], it.get("title", ""), it.get("caption", ""))
            except Exception:
                pass
        mtime = (AUDIT_DIR / f"{ym}.json").stat().st_mtime if (AUDIT_DIR / f"{ym}.json").exists() else 0.0
        for idx, (iid, rec) in enumerate(reversed(list(d.items()))):
            if only_changed and not rec.get("changed"):
                continue
            yr, tp, cur_t, cur_c = item_thumb_cache.get(iid, (int(ym[:4]), "", "", ""))
            recent_candidates.append((
                mtime - idx * 0.001,
                {
                    "id": iid,
                    "year": yr,
                    "thumbPath": tp,
                    "changed": bool(rec.get("changed")),
                    "skipped": rec.get("skipped"),
                    "title": rec.get("title") or cur_t,
                    "caption": rec.get("caption") or cur_c,
                    "reason": rec.get("reason", ""),
                    "researchVerified": bool(rec.get("researchVerified")),
                    "searchEngine": rec.get("searchEngine", ""),
                    "searchQuery": rec.get("searchQuery", ""),
                },
            ))

    recent_candidates.sort(key=lambda x: x[0], reverse=True)
    recent = [x[1] for x in recent_candidates[:48]]

    # 粗估剩余时间（根据 log 中最新速率）
    eta_text = ""
    if LOG_FILE.exists() and target_done > 1 and target_done < target_total:
        txt = read_text_smart(LOG_FILE)
        hits = re.findall(r"\]\s+(\d+)/(\d+)\s+\(upgraded=\d+,\s+([\d.]+)s\)", txt)
        if hits:
            last_n, _, last_s = hits[-1]
            n_val = max(int(last_n), 1)
            sec_per_item = float(last_s) / n_val
            rem_sec = int(sec_per_item * (target_total - target_done))
            if rem_sec >= 3600:
                eta_text = f"约 {rem_sec // 3600} 小时 {(rem_sec % 3600) // 60} 分钟"
            else:
                eta_text = f"约 {max(1, rem_sec // 60)} 分钟"

    search_usage = {}
    if SEARCH_USAGE_FILE.exists():
        try:
            search_usage = json.loads(SEARCH_USAGE_FILE.read_text(encoding="utf-8"))
        except Exception:
            search_usage = {}

    pids = find_running_pids()
    return {
        "now": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "running": len(pids) > 0,
        "pids": pids,
        "allAudited": all_audited,
        "targetTotal": target_total,
        "targetDone": target_done,
        "upgraded": upgraded_total,
        "kept": kept_total,
        "skipped": skipped_total,
        "webVerified": web_verified_total,
        "searchUsage": search_usage,
        "etaText": eta_text,
        "months": month_stats,
        "recent": recent,
        "logTail": tail_file(LOG_FILE, 40),
        "errTail": tail_file(ERR_FILE, 20) if (ERR_FILE.exists() and ERR_FILE.stat().st_size > 0) else "",
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/":
            data = HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if parsed.path == "/api/status":
            qs = parse_qs(parsed.query)
            mf = (qs.get("month") or [""])[0].strip()
            oc = (qs.get("changed") or ["0"])[0] == "1"
            payload = json.dumps(build_status(mf, oc), ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        if parsed.path == "/asset":
            qs = parse_qs(parsed.query)
            year = (qs.get("year") or [""])[0]
            rel = (qs.get("path") or [""])[0].lstrip("/\\")
            if not re.match(r"^\d{4}$", year) or ".." in rel:
                self.send_error(400)
                return
            root = (ASSETS_PARENT / f"diaotu-assets-{year}").resolve()
            fp = (root / rel).resolve()
            if not str(fp).startswith(str(root)) or not fp.exists():
                self.send_error(404)
                return
            raw = fp.read_bytes()
            ctype = mimetypes.guess_type(fp.name)[0] or "image/webp"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "public, max-age=3600")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        self.send_error(404)


def main() -> None:
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Audit dashboard running at http://127.0.0.1:{PORT}/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
