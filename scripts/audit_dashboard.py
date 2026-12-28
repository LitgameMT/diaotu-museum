#!/usr/bin/env python3
"""
弔图博物馆 · 双独立窗口本地工具（零依赖 Python）
  窗口 1: http://127.0.0.1:8787/        后台 LongCat-2.5 验核实时进度（纯只读监控）
  窗口 2: http://127.0.0.1:8787/review  独立人工批注修订台（服务端持久化异步队列）

解耦设计:
  - 批注修订只写 scripts/.ai_cache/manual_jobs.json 和 manual_revisions.json，
    绝不修改 scripts/.ai_cache/longcat_audit/{ym}.json，不干扰后台 longcat_audit.py！
  - POST /api/revise 立即返回 202 + jobId，由服务端后台线程池异步执行；
    刷新网页、关闭标签页、或继续批注其他图片，已提交任务均会继续执行。
  - 点击「同步批注到馆藏」或后台批次完成后，统一把 manual_revisions.json 合并写回
    public/data/items/{ym}.json、events.json 与 search-index.json。
"""
from __future__ import annotations

import json
import mimetypes
import re
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import longcat_audit as la  # noqa: E402

PROJECT_ROOT = SCRIPT_DIR.parent
DATA_DIR = PROJECT_ROOT / "public" / "data"
ITEMS_DIR = DATA_DIR / "items"
ASSETS_PARENT = PROJECT_ROOT.parent
CACHE_DIR = SCRIPT_DIR / ".ai_cache"
OCR_CACHE_DIR = CACHE_DIR / "ocr"
AUDIT_DIR = CACHE_DIR / "longcat_audit"
MANUAL_REV_FILE = CACHE_DIR / "manual_revisions.json"
MANUAL_JOBS_FILE = CACHE_DIR / "manual_jobs.json"
SEARCH_USAGE_FILE = CACHE_DIR / "search_usage.json"
STATE_FILE = CACHE_DIR / "longcat_audit_state.json"
LOG_FILE = CACHE_DIR / "longcat_audit_2026.log"
ERR_FILE = CACHE_DIR / "longcat_audit_2026.err"

SUSPECT_PATTERN = la.SUSPECT_PATTERN
NEED_REVIEW_PATTERN = re.compile(r"需联网|待确认|待核实|不确定|未能确认|无法确认")
PORT = 8787

_jobs_lock = threading.Lock()
_manual_lock = threading.Lock()
_apply_lock = threading.Lock()
_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="manual-rev")

COMMON_CSS = r"""
  :root {
    --bg: #f6f1e7; --card: #fbf8f2; --sub: #ede5d6; --ink: #1e1b18;
    --muted: #5b5044; --border: #d7cab3; --accent: #b43326; --gold: #947236;
    --ok: #2f7d4d; --soft: rgba(180,51,38,.09); --web: #1f5e8c; --human: #6d3fa0;
  }
  [data-theme="dark"] {
    --bg: #141210; --card: #211c17; --sub: #1b1815; --ink: #f1e9db;
    --muted: #b4a794; --border: #3a332a; --accent: #d95344; --gold: #c9a55c;
    --ok: #59b377; --soft: rgba(217,83,68,.16); --web: #4d9ad1; --human: #a374d6;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--ink); line-height: 1.5;
  }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 20px; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    flex-wrap: wrap; border-bottom: 1px solid var(--border); padding-bottom: 14px; margin-bottom: 18px;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .seal {
    width: 34px; height: 34px; border-radius: 5px; background: var(--accent); color: #fbf8f2;
    display: grid; place-items: center; font-weight: 700; font-size: 18px;
  }
  .seal.human { background: var(--human); }
  h1 { margin: 0; font-size: 20px; }
  .sub { font-size: 13px; color: var(--muted); }
  .ctrls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  button, a.btn-link {
    display: inline-flex; align-items: center; gap: 5px; text-decoration: none;
    border: 1px solid var(--border); background: var(--card); color: var(--ink);
    padding: 6px 12px; border-radius: 4px; cursor: pointer; font-size: 13px;
  }
  button:disabled { opacity: .55; cursor: not-allowed; }
  button.active { border-color: var(--accent); background: var(--soft); color: var(--accent); font-weight: 600; }
  a.btn-primary-link, button.btn-primary {
    border-color: var(--accent); background: var(--accent); color: #fbf8f2; font-weight: 600;
  }
  a.btn-human-link, button.btn-human {
    border-color: var(--human); background: var(--human); color: #fbf8f2; font-weight: 600;
  }
  .pill {
    display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
    border-radius: 999px; font-size: 13px; font-weight: 600;
    background: var(--sub); border: 1px solid var(--border);
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
  .dot.run { background: var(--ok); box-shadow: 0 0 0 4px rgba(47,125,77,.2); animation: pulse 1.6s infinite; }
  .dot.err { background: #dc2626; box-shadow: 0 0 0 4px rgba(220,38,38,.3); animation: pulse 1s infinite; }
  .alert-banner {
    display: none; margin-bottom: 16px; padding: 14px 16px; border-radius: 8px;
    border: 2px solid #dc2626; background: rgba(220, 38, 38, 0.12); color: var(--ink);
  }
  .alert-banner.is-warn { border-color: #d97706; background: rgba(217, 119, 6, 0.12); }
  .alert-banner.is-show { display: block; }
  .alert-head {
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    font-weight: 700; font-size: 15px; color: #b91c1c; margin-bottom: 6px;
  }
  [data-theme="dark"] .alert-head { color: #f87171; }
  .alert-banner.is-warn .alert-head { color: #b45309; }
  [data-theme="dark"] .alert-banner.is-warn .alert-head { color: #fbbf24; }
  .alert-list { margin: 0; padding-left: 20px; font-size: 13px; }
  .alert-list li { margin: 3px 0; }
  .alert-detail {
    margin-top: 8px; padding: 8px 10px; border-radius: 4px;
    background: var(--card); border: 1px solid rgba(220,38,38,.35);
    font-family: ui-monospace, Consolas, monospace; font-size: 12px;
    white-space: pre-wrap; max-height: 140px; overflow: auto;
  }
  .done-banner {
    display: none; margin-bottom: 16px; padding: 12px 16px; border-radius: 8px;
    border: 2px solid var(--ok); background: rgba(47, 125, 77, 0.12); color: var(--ok);
    font-weight: 700; font-size: 15px;
  }
  .done-banner.is-show { display: block; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 14px 16px; }
  .kpi .k { font-size: 13px; color: var(--muted); }
  .kpi .v { font-size: 26px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .kpi .v.accent { color: var(--accent); }
  .kpi .v.ok { color: var(--ok); }
  .kpi .v.human { color: var(--human); }
  .panel { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 16px; margin-bottom: 16px; }
  .panel h2 {
    margin: 0 0 12px; font-size: 15px; display: flex; justify-content: space-between;
    align-items: center; gap: 10px; flex-wrap: wrap;
  }
  .bar-bg { height: 10px; background: var(--sub); border-radius: 999px; overflow: hidden; border: 1px solid var(--border); }
  .bar-fg { height: 100%; background: linear-gradient(90deg, var(--accent), var(--gold)); transition: width .35s ease; }
  .months-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 10px; }
  .m-card { padding: 10px; border: 1px solid var(--border); border-radius: 5px; background: var(--bg); cursor: pointer; }
  .m-card.sel { border-color: var(--accent); background: var(--soft); }
  .m-head { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  .m-meta { font-size: 12px; color: var(--muted); margin-top: 5px; display: flex; justify-content: space-between; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 3px; background: var(--accent); color: #fff; }
  .badge.same { background: var(--muted); }
  .badge.skip { background: var(--gold); }
  .badge.web { background: var(--web); }
  .badge.human { background: var(--human); }
  .badge.warn { background: #c27803; }
  .badge.ok { background: var(--ok); }
  .toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .search-input {
    border: 1px solid var(--border); background: var(--bg); color: var(--ink);
    padding: 6px 10px; border-radius: 4px; font-size: 13px; min-width: 220px;
  }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(410px, 1fr)); gap: 14px; }
  .item-card {
    display: flex; flex-direction: column; gap: 10px;
    padding: 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg);
  }
  .item-card.is-human { border-color: var(--human); }
  .item-card.is-running { border-color: var(--web); }
  .item-top { display: grid; grid-template-columns: 108px minmax(0, 1fr); gap: 12px; }
  .item-top img {
    width: 108px; height: 108px; object-fit: cover; border-radius: 4px;
    border: 1px solid var(--border); background: var(--sub); cursor: zoom-in;
  }
  .it-id { font-size: 12px; color: var(--muted); display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .it-title { font-weight: 700; margin: 3px 0; font-size: 14px; }
  .it-cap { font-size: 13px; color: var(--ink); margin: 0; }
  .it-search { font-size: 11px; color: var(--web); margin: 4px 0 0; }
  .it-reason { font-size: 12px; color: var(--accent); margin: 5px 0 0; padding-top: 5px; border-top: 1px dashed var(--border); }
  .it-manual-log { font-size: 11.5px; color: var(--human); margin: 4px 0 0; }
  .revise-box { border-top: 1px solid var(--border); padding-top: 9px; display: flex; flex-direction: column; gap: 6px; }
  .revise-box textarea {
    width: 100%; resize: vertical; min-height: 46px; max-height: 130px;
    border: 1px solid var(--border); background: var(--card); color: var(--ink);
    border-radius: 4px; padding: 6px 8px; font-size: 12.5px; font-family: inherit; line-height: 1.45;
  }
  .revise-box textarea:focus { outline: none; border-color: var(--human); }
  .revise-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .revise-opt { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--muted); cursor: pointer; }
  .job-banner {
    font-size: 12px; padding: 6px 8px; border-radius: 4px;
    background: var(--sub); border: 1px solid var(--border); color: var(--ink);
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .job-banner.running { border-color: var(--web); color: var(--web); }
  .job-banner.done { border-color: var(--ok); color: var(--ok); }
  .job-banner.failed { border-color: var(--accent); color: var(--accent); }
  .job-list { display: flex; flex-direction: column; gap: 8px; }
  .job-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    padding: 8px 10px; border-radius: 5px; border: 1px solid var(--border); background: var(--bg); font-size: 12.5px;
  }
  .job-row.running { border-color: var(--web); }
  .job-row.failed { border-color: var(--accent); }
  .job-row.done { border-color: var(--ok); }
  .spinner {
    display: inline-block; width: 11px; height: 11px; border-radius: 50%;
    border: 2px solid currentColor; border-top-color: transparent; animation: spin .75s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  pre.log {
    margin: 0; padding: 12px; background: var(--sub); border: 1px solid var(--border);
    border-radius: 5px; font-size: 12px; max-height: 240px; overflow: auto; white-space: pre-wrap;
    font-family: ui-monospace, Consolas, monospace;
  }
  .img-modal {
    position: fixed; inset: 0; z-index: 99; background: rgba(0,0,0,.86);
    display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
    padding: 20px; overflow: auto;
  }
  .img-modal img { max-width: min(92vw, 900px); height: auto; border-radius: 6px; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
  @media (max-width: 760px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .cards { grid-template-columns: 1fr; }
    .item-top { grid-template-columns: 84px minmax(0, 1fr); }
    .item-top img { width: 84px; height: 84px; }
  }
"""

PROGRESS_HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>后台验核进度 · 弔图博物馆</title>
<style>""" + COMMON_CSS + r"""</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="seal">进</div>
      <div>
        <h1>LongCat-2.5 后台验核进度（纯监控窗口）</h1>
        <div class="sub" id="updated">正在加载状态…</div>
      </div>
    </div>
    <div class="ctrls">
      <span class="pill"><span class="dot" id="runDot"></span><span id="runTxt">检测中</span></span>
      <a class="btn-link btn-human-link" href="/review" target="_blank" rel="noopener">打开独立批注修订台 ↗</a>
      <button id="toggleAuto" class="active">自动刷新：开 (3s)</button>
      <button id="refreshNow">立即刷新</button>
      <button id="themeBtn">深色</button>
    </div>
  </header>

  <div id="alertBanner" class="alert-banner" role="alert">
    <div class="alert-head">
      <span id="alertTitle">⚠ 检测到后台运行异常</span>
      <button type="button" id="copyErrBtn">复制报错详情发给 AI</button>
    </div>
    <ul id="alertList" class="alert-list"></ul>
    <div id="alertDetail" class="alert-detail" style="display:none"></div>
  </div>
  <div id="doneBanner" class="done-banner"></div>

  <section class="kpis">
    <div class="kpi"><div class="k">全队列完成（51 个月）</div><div class="v" id="kDone">-</div><div class="sub" id="kDoneSub" style="margin-top:2px">2024–2026 补漏 + 2020–2022 全量</div></div>
    <div class="kpi"><div class="k">已纠错升级</div><div class="v accent" id="kUp">-</div><div class="sub" id="kUpSub" style="margin-top:2px">保留原有验核数据</div></div>
    <div class="kpi"><div class="k">预计完成时间</div><div class="v ok" id="kEta" style="font-size:21px">-</div><div class="sub" id="kEtaSub" style="margin-top:2px">计算中…</div></div>
    <div class="kpi">
      <div class="k">联网搜索额度（智谱 / Tavily）</div>
      <div style="display:flex;flex-direction:column;gap:4px;margin-top:4px;font-size:15px;font-weight:700;color:var(--web)">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
          <span>智谱</span>
          <span id="kZhipu">-</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;color:var(--ok)">
          <span>Tavily</span>
          <span id="kTavily">-</span>
        </div>
      </div>
      <div class="sub" id="kSearchSub" style="margin-top:4px">缓存命中 -</div>
    </div>
  </section>

  <section class="panel">
    <h2><span>各月验核进度（2024–2026 / 2020–2022，点击月份筛选下方预览）</span><span class="sub" id="totalBarTxt"></span></h2>
    <div class="bar-bg" style="margin-bottom:14px"><div class="bar-fg" id="totalBar" style="width:0%"></div></div>
    <div class="months-grid" id="monthsGrid"></div>
  </section>

  <section class="panel">
    <h2>
      <span id="cardsTitle">最新自动验核结果（点击卡片右上「去批注」将在独立窗口打开）</span>
      <span class="sub" id="cardsMeta"></span>
    </h2>
    <div class="toolbar">
      <button class="f-btn active" data-filter="changed">仅看已纠错升级</button>
      <button class="f-btn" data-filter="need_review">未联网命中 / 待复核</button>
      <button class="f-btn" data-filter="all">显示全部已审校</button>
    </div>
    <div class="cards" id="cardsGrid"></div>
  </section>

  <section class="panel">
    <h2><span>后台日志（longcat_audit_2026.log）</span><span class="sub" id="pidTxt"></span></h2>
    <pre class="log" id="logBox"></pre>
  </section>
</div>

<div id="imgModal" class="img-modal" style="display:none" onclick="this.style.display='none'">
  <img id="imgModalSrc" src="" alt="" />
</div>

<script>
  let autoOn = true, filterMode = 'changed', selMonth = '', timer = null;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function openBigImg(src) { $('imgModalSrc').src = src; $('imgModal').style.display = 'flex'; }

  async function load() {
    const qs = new URLSearchParams({ filter: filterMode, source: 'audit' });
    if (selMonth) qs.set('month', selMonth);
    const d = await (await fetch('/api/status?' + qs.toString(), { cache: 'no-store' })).json();
    const su = d.searchUsage || {};
    const engTxt = su.byEngine ? Object.entries(su.byEngine).map(([k,v]) => `${k.replace('search_','')}:${v}`).join(' · ') : '';
    $('updated').textContent = `更新时间：${d.now} ｜ 独立窗口互不影响` + (engTxt ? ` ｜ 联网搜索 ${engTxt}` : '');
    const alerts = d.alerts || [];
    const hasErr = alerts.some(a => a.level === 'error');
    $('runDot').className = 'dot' + (hasErr ? ' err' : (d.running ? ' run' : ''));
    $('runTxt').textContent = hasErr
      ? '检测到报错！请看上方红框'
      : (d.running ? `独立后台运行中 (PID ${d.pids.join(',')})` : (d.stateStatus === 'done' ? '队列已全部完成 ✓' : '已停止 / 待机'));
    $('pidTxt').textContent = d.errTail ? '⚠ 检测到 stderr 报错输出' : 'stdout 实时追踪（独立进程）';

    const ab = $('alertBanner');
    if (alerts.length > 0) {
      ab.className = 'alert-banner is-show' + (hasErr ? '' : ' is-warn');
      $('alertTitle').textContent = hasErr
        ? `🚨 检测到 ${alerts.length} 条异常告警，请复制发给 AI 排查！`
        : `⚠ 有 ${alerts.length} 条运行提醒`;
      $('alertList').innerHTML = alerts.map(a => `<li><strong>${esc(a.title)}</strong>：${esc(a.detail)}</li>`).join('');
      const detailTxt = [d.errTail ? '--- STDERR ---\n' + d.errTail : '', d.lastError ? 'lastError: ' + d.lastError : ''].filter(Boolean).join('\n\n');
      if (detailTxt) { $('alertDetail').style.display = 'block'; $('alertDetail').textContent = detailTxt; }
      else { $('alertDetail').style.display = 'none'; }
      $('copyErrBtn').onclick = () => {
        const clip = alerts.map(a => `[${a.level}] ${a.title}: ${a.detail}`).join('\n') + (detailTxt ? '\n\n' + detailTxt : '') + '\n\n--- LOG TAIL ---\n' + d.logTail;
        navigator.clipboard?.writeText(clip);
        $('copyErrBtn').textContent = '已复制 ✓';
        setTimeout(() => $('copyErrBtn').textContent = '复制报错详情发给 AI', 1800);
      };
      if (hasErr) document.title = '🚨[有报错] 后台验核进度 · 弔图博物馆';
    } else {
      ab.className = 'alert-banner';
      document.title = d.running ? '运行中 · 后台验核进度' : '后台验核进度 · 弔图博物馆';
    }

    const db = $('doneBanner');
    if (!d.running && d.stateStatus === 'done' && !hasErr) {
      db.className = 'done-banner is-show';
      db.textContent = `🎉 全部验核队列已圆满完成！（结束于 ${d.finishedAt || d.now}）现在可以叫 AI 来统一合并并推送上线啦！`;
    } else {
      db.className = 'done-banner';
    }
    const pct = d.targetTotal > 0 ? Math.min(100, d.targetDone / d.targetTotal * 100) : 0;
    const remCount = Math.max(0, (d.targetTotal || 0) - (d.targetDone || 0));
    $('kDone').textContent = `${d.targetDone} / ${d.targetTotal}`;
    $('kDoneSub').textContent = `待跑 ${remCount} 条 · 2024–2026 补漏 + 2020–2022 全量`;
    $('kUp').textContent = d.upgraded;
    $('kUpSub').textContent = `保留 ${d.kept} / 跳过 ${d.skipped} / 已联网 ${d.webVerified || 0}`;
    const byEng = su.byEngine || {};
    const zStd = Number(byEng.search_std || 0), zPro = Number(byEng.search_pro || 0), zQuark = Number(byEng.search_pro_quark || 0);
    const zUsed = zStd + zPro + zQuark;
    const tUsed = Number(byEng.tavily || 0);
    $('kZhipu').textContent = `${zUsed} / 1000`;
    $('kTavily').textContent = `${tUsed} / 1000`;
    $('kSearchSub').textContent = `std:${zStd} pro:${zPro} quark:${zQuark} · 缓存 ${su.cacheHits || 0}` + (d.searchFallbackNote ? ` · ${d.searchFallbackNote}` : '');
    $('kEta').textContent = d.etaClock || (d.targetDone >= d.targetTotal ? '已完成 ✓' : '估算中…');
    $('kEtaSub').textContent = d.etaDetail || `进度 ${pct.toFixed(1)}%`;
    $('totalBar').style.width = pct.toFixed(1) + '%';
    $('totalBarTxt').textContent = (d.etaText ? `剩余 ${d.etaText}（预计 ${d.etaClock} 完成） ｜ ` : '') + `进度 ${pct.toFixed(1)}% ｜ 保留 ${d.kept} / 跳过 ${d.skipped} ｜ 已联网 ${d.webVerified || 0} 条`;

    $('monthsGrid').innerHTML = d.months.map((m) => {
      const mp = m.target > 0 ? Math.min(100, m.done / m.target * 100) : 100;
      return `<div class="m-card ${selMonth === m.ym ? 'sel' : ''}" data-ym="${m.ym}">
        <div class="m-head"><span>${m.ym}</span><span>${m.done}/${m.target}</span></div>
        <div class="bar-bg"><div class="bar-fg" style="width:${mp.toFixed(1)}%"></div></div>
        <div class="m-meta"><span>升级 ${m.upgraded}</span><span>${mp.toFixed(0)}%</span></div>
      </div>`;
    }).join('');
    document.querySelectorAll('.m-card').forEach((el) => {
      el.onclick = () => { selMonth = selMonth === el.dataset.ym ? '' : el.dataset.ym; load(); };
    });

    $('cardsMeta').textContent = `展示 ${d.recent.length} 条`;
    $('cardsGrid').innerHTML = d.recent.length === 0
      ? '<div class="sub">当前筛选下暂无记录。</div>'
      : d.recent.map((it) => {
          const badge = it.skipped ? `<span class="badge skip">跳过:${esc(it.skipped)}</span>`
            : it.changed ? `<span class="badge">已升级</span>` : `<span class="badge same">保留</span>`;
          const webBadge = it.researchVerified ? `<span class="badge web">已联网·${esc(it.searchEngine)}</span>`
            : (it.searchQuery ? `<span class="badge warn">检索未定论</span>` : '');
          const fullSrc = `/asset?year=${it.year}&path=${encodeURIComponent(it.fullPath || it.thumbPath)}`;
          return `<div class="item-card">
            <div class="item-top">
              <img src="/asset?year=${it.year}&path=${encodeURIComponent(it.thumbPath)}" data-full="${fullSrc}" onclick="openBigImg(this.dataset.full)" loading="lazy" />
              <div>
                <div class="it-id" style="justify-content:space-between">
                  <span style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><strong>${esc(it.id)}</strong>${badge}${webBadge}</span>
                  <a class="btn-link" style="padding:2px 7px;font-size:11px" href="/review?q=${encodeURIComponent(it.id)}" target="_blank" rel="noopener">去批注 ↗</a>
                </div>
                <div class="it-title">${esc(it.title || '（无标题变化）')}</div>
                <p class="it-cap">${esc(it.caption || '')}</p>
                ${it.searchQuery ? `<p class="it-search">检索词：${esc(it.searchQuery)}</p>` : ''}
                ${it.reason ? `<p class="it-reason">考据理由：${esc(it.reason)}</p>` : ''}
              </div>
            </div>
          </div>`;
        }).join('');

    const logEl = $('logBox');
    const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
    logEl.textContent = d.logTail + (d.errTail ? '\n\n--- STDERR ---\n' + d.errTail : '');
    if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
  }

  document.querySelectorAll('.f-btn').forEach((b) => {
    b.onclick = () => {
      filterMode = b.dataset.filter;
      document.querySelectorAll('.f-btn').forEach((x) => x.classList.toggle('active', x === b));
      load();
    };
  });
  $('toggleAuto').onclick = () => {
    autoOn = !autoOn;
    $('toggleAuto').classList.toggle('active', autoOn);
    $('toggleAuto').textContent = autoOn ? '自动刷新：开 (3s)' : '自动刷新：暂停';
    if (autoOn) { load(); timer = setInterval(load, 3000); } else { clearInterval(timer); }
  };
  $('refreshNow').onclick = load;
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

REVIEW_HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>独立批注修订台 · 弔图博物馆</title>
<style>""" + COMMON_CSS + r"""</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <div class="seal human">批</div>
      <div>
        <h1>独立人工批注修订台（服务端异步队列）</h1>
        <div class="sub" id="updated">独立运行：刷新、关闭页面或批注其他图片均不会中断正在执行的修订，也不会影响后台验核</div>
      </div>
    </div>
    <div class="ctrls">
      <span class="pill"><span class="dot" id="qDot"></span><span id="qTxt">队列空闲</span></span>
      <button id="applyBtn" class="btn-human">同步已批注结果到馆藏</button>
      <a class="btn-link" href="/" target="_blank" rel="noopener">查看后台进度 ↗</a>
      <button id="themeBtn">深色</button>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="k">队列运行中 / 排队中</div><div class="v" id="kRun" style="color:var(--web)">0 / 0</div></div>
    <div class="kpi"><div class="k">已完成人工批注</div><div class="v human" id="kManual">0</div></div>
    <div class="kpi"><div class="k">待复核（检索未定论）</div><div class="v accent" id="kNeed">0</div></div>
    <div class="kpi"><div class="k">智谱搜索用量（与后台共用）</div><div class="v ok" id="kSearch">-</div></div>
  </section>

  <section class="panel" id="jobsPanel">
    <h2>
      <span>异步批注任务队列（刷新/退出仍会继续在后台执行）</span>
      <span class="sub" id="jobsHint">最多 2 条并发修订</span>
    </h2>
    <div class="job-list" id="jobsList"><div class="sub">暂无任务。</div></div>
  </section>

  <section class="panel">
    <h2>
      <span id="cardsTitle">批注修订列表</span>
      <span class="sub" id="cardsMeta"></span>
    </h2>
    <div class="toolbar">
      <button class="f-btn active" data-filter="need_review">未联网命中 / 待复核</button>
      <button class="f-btn" data-filter="human">已批注修订</button>
      <button class="f-btn" data-filter="changed">全部已升级</button>
      <button class="f-btn" data-filter="all">全部已审校</button>
      <input id="searchBox" class="search-input" type="text" placeholder="按编号 / 关键词筛选（如 DT-202602-022）" />
      <span id="applyMsg" class="sub" style="color:var(--ok);font-weight:600"></span>
    </div>
    <div class="cards" id="cardsGrid"></div>
  </section>
</div>

<div id="imgModal" class="img-modal" style="display:none" onclick="this.style.display='none'">
  <img id="imgModalSrc" src="" alt="" />
</div>

<script>
  const initQ = new URLSearchParams(location.search).get('q') || '';
  let filterMode = initQ ? 'all' : 'need_review';
  let searchTerm = initQ;
  let jobsByItem = new Map();
  let lastCardsSig = '';
  const drafts = new Map();
  const useSearchMap = new Map();
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  if (initQ) {
    $('searchBox').value = initQ;
    document.querySelectorAll('.f-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
  }
  function openBigImg(src) { $('imgModalSrc').src = src; $('imgModal').style.display = 'flex'; }

  function fmtSec(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return sec >= 60 ? `${Math.floor(sec / 60)}m${sec % 60}s` : `${sec}s`;
  }

  function renderJobBanner(id) {
    const j = jobsByItem.get(id);
    if (!j) return '';
    const isAct = j.status === 'queued' || j.status === 'running';
    const cls = isAct ? 'running' : (j.status === 'done' ? 'done' : 'failed');
    const icon = isAct ? '<span class="spinner"></span> ' : (j.status === 'done' ? '✓ ' : '✗ ');
    const right = isAct
      ? `<span>已耗时 ${fmtSec(j.elapsedSec)}</span>`
      : (j.status === 'done' ? `<span>总耗时 ${fmtSec(j.elapsedSec)}</span>` : `<span>可修改后重试</span>`);
    return `<div class="job-banner ${cls}">
      <span>${icon}${esc(j.stageLabel || j.status)}${j.error ? '：' + esc(j.error) : ''}</span>
      ${right}
    </div>`;
  }

  function renderCard(it) {
    const j = jobsByItem.get(it.id);
    const isBusy = j && (j.status === 'queued' || j.status === 'running');
    const badge = it.skipped ? `<span class="badge skip">跳过:${esc(it.skipped)}</span>`
      : it.changed ? `<span class="badge">已升级</span>` : `<span class="badge same">保留</span>`;
    const webBadge = it.researchVerified ? `<span class="badge web">已联网·${esc(it.searchEngine)}</span>`
      : (it.searchQuery ? `<span class="badge warn">检索未定论</span>` : '');
    const humanBadge = it.revisedByHuman ? `<span class="badge human" title="已获人工批注豁免权，后续 AI 自动复核将跳过此展品">已批注·豁免AI</span>` : '';
    const fullSrc = `/asset?year=${it.year}&path=${encodeURIComponent(it.fullPath || it.thumbPath)}`;
    const draft = drafts.has(it.id) ? drafts.get(it.id) : '';
    const useWeb = useSearchMap.has(it.id) ? useSearchMap.get(it.id) : true;

    return `<div class="item-card ${it.revisedByHuman ? 'is-human' : ''} ${isBusy ? 'is-running' : ''}" id="card-${esc(it.id)}">
      <div class="item-top">
        <img src="/asset?year=${it.year}&path=${encodeURIComponent(it.thumbPath)}" data-full="${fullSrc}" onclick="openBigImg(this.dataset.full)" loading="lazy" title="点击按舒适宽度看大图" />
        <div>
          <div class="it-id"><strong>${esc(it.id)}</strong>${badge}${webBadge}${humanBadge}</div>
          <div class="it-title">${esc(it.title || '（无标题变化）')}</div>
          <p class="it-cap">${esc(it.caption || '')}</p>
          ${it.searchQuery ? `<p class="it-search">检索词：${esc(it.searchQuery)}</p>` : ''}
          ${it.reason ? `<p class="it-reason">考据理由：${esc(it.reason)}</p>` : ''}
          ${it.manualNote ? `<p class="it-manual-log">上次批注：${esc(it.manualNote)}</p>` : ''}
        </div>
      </div>
      <div class="revise-box">
        <textarea data-id="${esc(it.id)}" placeholder="输入批注让 LongCat 在后台队列修订（可连续提交多张，Ctrl+Enter 提交）…">${esc(draft)}</textarea>
        <div class="revise-row">
          <label class="revise-opt">
            <input type="checkbox" data-web-id="${esc(it.id)}" ${useWeb ? 'checked' : ''} />
            <span>附带联网核查</span>
          </label>
          <button type="button" class="btn-human" data-submit-id="${esc(it.id)}" ${isBusy ? 'disabled' : ''}>
            ${isBusy ? '已在后台队列中…' : '加入修订队列'}
          </button>
        </div>
        <div class="job-slot" data-job-slot="${esc(it.id)}">${renderJobBanner(it.id)}</div>
      </div>
    </div>`;
  }

  function bindCardEvents() {
    document.querySelectorAll('textarea[data-id]').forEach((el) => {
      const id = el.dataset.id;
      el.oninput = () => drafts.set(id, el.value);
      el.onkeydown = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitJob(id); }
      };
    });
    document.querySelectorAll('input[data-web-id]').forEach((el) => {
      el.onchange = () => useSearchMap.set(el.dataset.webId, el.checked);
    });
    document.querySelectorAll('button[data-submit-id]').forEach((el) => {
      el.onclick = () => submitJob(el.dataset.submitId);
    });
  }

  async function submitJob(id) {
    const note = (drafts.get(id) || '').trim();
    if (!note) { alert('请先输入批注内容'); return; }
    const useSearch = useSearchMap.has(id) ? useSearchMap.get(id) : true;
    const res = await fetch('/api/revise', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, note, useSearch }),
    });
    const d = await res.json();
    if (!res.ok || d.error) { alert('提交失败：' + (d.error || res.status)); return; }
    drafts.set(id, '');
    const ta = document.querySelector(`textarea[data-id="${id}"]`);
    if (ta) ta.value = '';
    if (d.job) {
      jobsByItem.set(id, d.job);
      refreshJobs();
    }
  }

  let prevDoneJobIds = null;
  async function refreshJobs() {
    const d = await (await fetch('/api/jobs', { cache: 'no-store' })).json();
    const list = d.jobs || [];
    const nextMap = new Map();
    const curDoneIds = new Set();
    let runningN = 0, queuedN = 0;
    for (const j of list) {
      if (j.status === 'running') runningN++;
      if (j.status === 'queued') queuedN++;
      if (j.status === 'done' && j.jobId) curDoneIds.add(j.jobId);
      if (!nextMap.has(j.itemId)) nextMap.set(j.itemId, j); // 最新一条优先
    }
    let hasNewlyCompleted = false;
    if (prevDoneJobIds !== null) {
      for (const jid of curDoneIds) {
        if (!prevDoneJobIds.has(jid)) { hasNewlyCompleted = true; break; }
      }
    }
    prevDoneJobIds = curDoneIds;
    jobsByItem = nextMap;

    $('kRun').textContent = `${runningN} / ${queuedN}`;
    $('qDot').className = 'dot' + ((runningN + queuedN) > 0 ? ' run' : '');
    $('qTxt').textContent = (runningN + queuedN) > 0 ? `执行中 ${runningN} · 排队 ${queuedN}` : '队列空闲';

    $('jobsList').innerHTML = list.length === 0
      ? '<div class="sub">暂无任务记录。你可以在下方任意卡片底部写批注并提交，支持多张同时排队。</div>'
      : list.slice(0, 12).map((j) => {
          const isAct = j.status === 'running' || j.status === 'queued';
          const cls = isAct ? 'running' : (j.status === 'done' ? 'done' : 'failed');
          const bdg = isAct ? `<span class="badge web"><span class="spinner"></span> ${esc(j.stage)}</span>`
            : (j.status === 'done' ? `<span class="badge ok">已完成</span>` : `<span class="badge">失败</span>`);
          return `<div class="job-row ${cls}">
            <span style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <strong>${esc(j.itemId)}</strong>${bdg}
              <span>${esc(j.stageLabel)}${j.error ? '：' + esc(j.error) : ''}</span>
            </span>
            <span class="sub">批注「${esc((j.note || '').slice(0, 22))}」· 耗时 ${fmtSec(j.elapsedSec)}</span>
          </div>`;
        }).join('');

    // 局部只更新每张卡片底部的任务条，绝不破坏正在输入的 textarea！
    document.querySelectorAll('[data-job-slot]').forEach((slot) => {
      const id = slot.dataset.jobSlot;
      slot.innerHTML = renderJobBanner(id);
      const card = document.getElementById('card-' + id);
      const btn = card?.querySelector('button[data-submit-id]');
      const j = jobsByItem.get(id);
      const busy = j && (j.status === 'queued' || j.status === 'running');
      if (btn) { btn.disabled = busy; btn.textContent = busy ? '已在后台队列中…' : '加入修订队列'; }
      if (card) card.classList.toggle('is-running', Boolean(busy));
    });

    if (hasNewlyCompleted && !hasTypingFocus()) loadCards(true);
  }

  function hasTypingFocus() {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && ae.closest && ae.closest('#cardsGrid')))) return true;
    for (const v of drafts.values()) if (String(v || '').trim()) return true;
    return false;
  }

  async function loadCards(force = false) {
    const qs = new URLSearchParams({ filter: filterMode, source: 'merged' });
    if (searchTerm.trim()) qs.set('q', searchTerm.trim());
    const d = await (await fetch('/api/status?' + qs.toString(), { cache: 'no-store' })).json();
    const su = d.searchUsage || {};
    $('kManual').textContent = d.manualRevised || 0;
    $('kNeed').textContent = d.needReviewCount || 0;
    $('kSearch').textContent = `${su.totalCalls || 0} / 1000`;
    $('cardsMeta').textContent = `展示 ${d.recent.length} 条`;

    const sig = JSON.stringify([filterMode, searchTerm, d.recent.map(x => [x.id, x.title, x.caption, x.revisedByHuman])]);
    if (force || (!hasTypingFocus() && sig !== lastCardsSig)) {
      lastCardsSig = sig;
      $('cardsGrid').innerHTML = d.recent.length === 0
        ? '<div class="sub">当前筛选下暂无记录。</div>'
        : d.recent.map(renderCard).join('');
      bindCardEvents();
    }
  }

  $('applyBtn').onclick = async () => {
    $('applyBtn').disabled = true;
    $('applyMsg').textContent = '正在同步…';
    try {
      const r = await (await fetch('/api/apply-manual', { method: 'POST' })).json();
      if (r.error) throw new Error(r.error);
      $('applyMsg').textContent = `已同步 ${r.applied} 条人工批注到馆藏 JSON ✓`;
    } catch (e) {
      $('applyMsg').textContent = '同步失败：' + e.message;
    } finally {
      $('applyBtn').disabled = false;
    }
  };

  document.querySelectorAll('.f-btn').forEach((b) => {
    b.onclick = () => {
      filterMode = b.dataset.filter;
      document.querySelectorAll('.f-btn').forEach((x) => x.classList.toggle('active', x === b));
      loadCards(true);
    };
  });
  let deb = null;
  $('searchBox').oninput = (e) => {
    searchTerm = e.target.value;
    clearTimeout(deb);
    deb = setTimeout(() => loadCards(true), 220);
  };
  $('themeBtn').onclick = () => {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'light' : 'dark');
    $('themeBtn').textContent = dark ? '深色' : '浅色';
  };

  loadCards(true);
  refreshJobs();
  setInterval(refreshJobs, 1500);
  setInterval(() => loadCards(false), 6000);
</script>
</body>
</html>
"""


def find_running_pids() -> list[int]:
    try:
        out = subprocess.check_output(
            [
                "powershell", "-NoProfile", "-Command",
                "Get-CimInstance Win32_Process | Where-Object { ($_.CommandLine -like '*longcat_audit.py*' -or $_.CommandLine -like '*run_audit_detached.py*') -and $_.Name -like 'python*' } | Select-Object -ExpandProperty ProcessId",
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


def _infer_ym(item_id: str) -> str | None:
    m = re.match(r"^DT-(\d{4})(\d{2})-", item_id.strip())
    return f"{m.group(1)}-{m.group(2)}" if m else None


def _load_manual_revisions() -> dict[str, Any]:
    d = la.load_json(MANUAL_REV_FILE, {})
    return d if isinstance(d, dict) else {}


def _load_jobs() -> list[dict[str, Any]]:
    d = la.load_json(MANUAL_JOBS_FILE, [])
    return d if isinstance(d, list) else []


def _save_jobs(jobs: list[dict[str, Any]]) -> None:
    la.save_json(MANUAL_JOBS_FILE, jobs[-80:])


def _update_job(job_id: str, **patch: Any) -> dict[str, Any] | None:
    with _jobs_lock:
        jobs = _load_jobs()
        target = None
        for j in jobs:
            if j.get("jobId") == job_id:
                j.update(patch)
                j["updatedAt"] = time.time()
                target = dict(j)
                break
        if target is not None:
            _save_jobs(jobs)
        return target


def _run_revision_job(job_id: str, item_id: str, note: str, use_search: bool) -> None:
    ym = _infer_ym(item_id)
    try:
        if not ym:
            raise ValueError(f"无效编号：{item_id}")
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            raise ValueError(f"未找到月份文件：{ym}")

        _update_job(job_id, status="running", stage="stage1", stageLabel="Stage 1 · LongCat-2.5 结合批注看图分析中…")
        env = la.load_env()
        items = la.load_json(mp, [])
        target = next((x for x in items if x.get("id") == item_id), None)
        if not target:
            raise ValueError(f"未找到展品：{item_id}")

        ocr_txt = la.load_json(OCR_CACHE_DIR / f"{ym}.json", {}).get(item_id, "")
        events = la.load_json(DATA_DIR / "events.json", [])
        ev_by_id = {e["id"]: e for e in events}
        event_titles = [e["title"] for e in events]
        old_ev_titles = [ev_by_id[eid]["title"] for eid in (target.get("eventIds") or []) if eid in ev_by_id]

        audit_cache = la.load_json(AUDIT_DIR / f"{ym}.json", {})
        with _manual_lock:
            manual_revs = _load_manual_revisions()
        prev_rec = manual_revs.get(item_id) or audit_cache.get(item_id) or {}
        cur_title = prev_rec.get("title") or target.get("title") or ""
        cur_caption = prev_rec.get("caption") or target.get("caption") or ""

        full_p = ASSETS_PARENT / f"diaotu-assets-{target['year']}" / target["fullPath"]
        thumb_p = ASSETS_PARENT / f"diaotu-assets-{target['year']}" / target["thumbPath"]
        use_p = full_p if full_p.exists() else thumb_p
        b64 = la.img_to_jpeg_b64(use_p, max_side=860, quality=82) if use_p.exists() else None

        topic_str = "、".join(event_titles)
        old_ev_str = "、".join(old_ev_titles) if old_ev_titles else "（无）"
        search_inst = (
            "如果馆长批注提到了需要核实的作品/人物/热梗/事件/数字含义，请在 searchQuery 中填写 2~5 个精炼中文关键词；"
            "如果馆长已经把梗说透无需再搜，searchQuery 留空 `\"\"`。\n"
            if use_search else ""
        )
        search_field = ',"searchQuery":"需要联网核实才填2到5个关键词，无需搜索留空"' if use_search else ""

        prompt1 = (
            "你是「弔图博物馆」首席考据审校官。馆长给出了【批注提示】，请严格结合馆长批注 + 原图画面 + OCR 文字完成修订！\n"
            "风格要求：标题像国家博物馆编目一样简练庄重却暗藏幽默；注释直击笑点与出处，**绝不要出现“根据馆长批注”“旧注误认”“已修正”等元话语**（改动说明只写进 reason）。\n\n"
            f"展品编号：{target['catalogNo']}（断代：{target['ym']}）\n"
            f"OCR 文字：{ocr_txt[:420] if ocr_txt else '（无明显文字）'}\n"
            f"当前标题：{cur_title or '（空）'}\n"
            f"当前注释：{cur_caption or '（空）'}\n"
            f"当前专题标签：{old_ev_str}\n"
            f"可选常设专题词表（严禁编造词表外的名称）：{topic_str}\n\n"
            f"【馆长批注】\n{note}\n\n"
            f"{search_inst}"
            "严格只输出纯 JSON（不要 markdown 代码块）：\n"
            '{"changed":true,"title":"6到14字","caption":"35到105字直击笑点与出处的考据注释","addEvents":[],"removeEvents":[],"reason":"一句话说明按馆长批注修正了什么"'
            f"{search_field}"
            "}"
        )

        res1 = la.call_longcat(env, b64, prompt1)
        if res1.get("skipped") or res1.get("__retryable__"):
            raise RuntimeError(f"LongCat 调用失败：{res1.get('skipped') or res1.get('__err__') or 'unknown'}")

        final = la._clean_audit_obj(res1)
        final["changed"] = True
        sq = la._normalize_query(str(res1.get("searchQuery") or ""))
        verified = False
        eng_used = ""
        search_cached = False
        search_hits = 0

        if use_search and len(sq) >= 2:
            _update_job(job_id, stage="stage2", stageLabel=f"Stage 2 · 智谱联网搜索「{sq}」中…")
            sr = la.call_zhipu_search(env, sq, list(la.DEFAULT_SEARCH_ENGINES), count=5)
            hits = sr.get("results") or []
            eng_used = sr.get("engine") or sr.get("error") or ""
            search_cached = bool(sr.get("cached"))
            search_hits = len(hits)
            if hits:
                _update_job(
                    job_id,
                    stage="stage3",
                    stageLabel=f"Stage 3 · 已命中 {len(hits)} 条({eng_used})，LongCat-2.5 定稿中…",
                )
                snippets = "\n".join(
                    f"- [{h.get('publish_date') or '日期未知'} / {h.get('media') or '来源'}] {h.get('title','')}: {h.get('content','')}"
                    for h in hits
                )
                prompt2 = (
                    "你是「弔图博物馆」首席考据审校官。请结合【馆长批注】与【联网检索事实】完成最终定稿。\n\n"
                    f"展品编号：{target['catalogNo']}（断代：{target['ym']}）\n"
                    f"OCR 文字：{ocr_txt[:420] if ocr_txt else '（无明显文字）'}\n"
                    f"馆长批注：{note}\n"
                    f"初改标题：{final['title']}\n"
                    f"初改注释：{final['caption']}\n"
                    f"可选常设专题词表（严禁编造词表外的名称）：{topic_str}\n\n"
                    f"联网检索词：{sq}\n"
                    f"联网检索结果：\n{snippets}\n\n"
                    "title 和 caption 是给游客看的成品文案，**绝不要出现“据搜索结果”“按馆长提示”“已修正”等元话语**。\n"
                    "严格只输出纯 JSON（不要 markdown 代码块）：\n"
                    '{"changed":true,"title":"6到14字","caption":"35到105字直击笑点与史实的考据注释","addEvents":[],"removeEvents":[],"reason":"一句话说明结合批注与联网查证的修正点"}'
                )
                res2 = la.call_longcat(env, b64, prompt2)
                if not res2.get("skipped") and not res2.get("__retryable__"):
                    final = la._clean_audit_obj(res2)
                    final["changed"] = True
                    verified = True

        _update_job(job_id, stage="saving", stageLabel="正在保存至 manual_revisions.json…")
        final["researchVerified"] = verified
        final["searchQuery"] = sq
        final["searchEngine"] = eng_used
        final["searchCached"] = search_cached
        final["searchHits"] = search_hits
        final["revisedByHuman"] = True
        final["manualNote"] = note
        final["revisedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

        # 独立只写 manual_revisions.json，绝对不碰 longcat_audit/{ym}.json！
        with _manual_lock:
            manual_revs = _load_manual_revisions()
            manual_revs[item_id] = final
            la.save_json(MANUAL_REV_FILE, manual_revs)

        label = f"已完成修订（已联网·{eng_used}）" if verified else "已完成修订（已保存至独立批注库）"
        _update_job(job_id, status="done", stage="done", stageLabel=label, finishedAt=time.time(), error="")
    except Exception as e:
        _update_job(job_id, status="failed", stage="failed", stageLabel="修订失败", finishedAt=time.time(), error=str(e))


def enqueue_revision_job(item_id: str, note: str, use_search: bool) -> dict[str, Any]:
    ym = _infer_ym(item_id)
    if not ym:
        raise ValueError(f"无效的展品编号：{item_id}")
    note = (note or "").strip()[:500]
    if not note:
        raise ValueError("批注不能为空")
    now = time.time()
    job = {
        "jobId": f"job-{uuid.uuid4().hex[:8]}",
        "itemId": item_id,
        "note": note,
        "useSearch": use_search,
        "status": "queued",
        "stage": "queued",
        "stageLabel": "已在后台队列排队等待执行…",
        "createdAt": now,
        "updatedAt": now,
        "finishedAt": None,
        "error": "",
    }
    with _jobs_lock:
        jobs = _load_jobs()
        jobs.append(job)
        _save_jobs(jobs)
    _executor.submit(_run_revision_job, job["jobId"], item_id, note, use_search)
    job["elapsedSec"] = 0
    return job


def apply_manual_revisions_to_data() -> int:
    with _apply_lock:
        with _manual_lock:
            manual_revs = _load_manual_revisions()
        if not manual_revs:
            return 0
        events = la.load_json(DATA_DIR / "events.json", [])
        ev_by_title = {e["title"]: e for e in events}
        by_ym: dict[str, dict[str, Any]] = {}
        for iid, rec in manual_revs.items():
            ym = _infer_ym(iid)
            if ym:
                by_ym.setdefault(ym, {})[iid] = rec
        applied = 0
        for ym, recs in by_ym.items():
            mp = ITEMS_DIR / f"{ym}.json"
            if not mp.exists():
                continue
            items = la.load_json(mp, [])
            changed_file = False
            for it in items:
                rec = recs.get(it["id"])
                if not rec:
                    continue
                if rec.get("title"):
                    it["title"] = rec["title"]
                if rec.get("caption"):
                    it["caption"] = rec["caption"]
                cur_eids = list(it.get("eventIds") or [])
                for rm_t in rec.get("removeEvents") or []:
                    ev_obj = ev_by_title.get(rm_t)
                    if ev_obj and ev_obj["id"] in cur_eids:
                        cur_eids = [x for x in cur_eids if x != ev_obj["id"]]
                        ev_obj["itemIds"] = [x for x in ev_obj["itemIds"] if x != it["id"]]
                for add_t in rec.get("addEvents") or []:
                    ev_obj = ev_by_title.get(add_t)
                    if ev_obj and ev_obj["id"] not in cur_eids:
                        cur_eids.append(ev_obj["id"])
                        if it["id"] not in ev_obj["itemIds"]:
                            ev_obj["itemIds"].append(it["id"])
                it["eventIds"] = cur_eids
                it["humanVerified"] = True
                applied += 1
                changed_file = True
            if changed_file:
                la.save_json(mp, items)
        for ev in events:
            ev["itemIds"] = sorted(set(ev["itemIds"]))
        la.save_json(DATA_DIR / "events.json", events)
        la.rebuild_search_index()
        return applied


def compute_todo_counts(
    months: list[str],
    by_ym_cache: dict[str, dict[str, Any]],
    manual_revs: dict[str, Any],
    full_years: set[str] | None = None,
) -> dict[str, int]:
    """精确计算每个月尚未跑完的待验核数量（full_years 内按全量计，其余按 priority 过滤规则计）。"""
    fy = full_years or set()
    todos: dict[str, int] = {}
    for ym in months:
        mp = ITEMS_DIR / f"{ym}.json"
        if not mp.exists():
            todos[ym] = 0
            continue
        arr = json.loads(mp.read_text(encoding="utf-8"))
        cache_d = by_ym_cache.get(ym, {})
        is_full = ym[:4] in fy
        c = 0
        for it in arr:
            iid = it["id"]
            if iid in la.PROTECTED_IDS_DEFAULT or iid in manual_revs or it.get("humanVerified"):
                continue
            if iid in cache_d:
                continue
            if is_full:
                c += 1
                continue
            blob = f"{it.get('title','')} {it.get('caption','')}"
            if SUSPECT_PATTERN.search(blob) or not (it.get("caption") or "").strip():
                c += 1
        todos[ym] = c
    return todos


def tail_file(path: Path, max_lines: int = 40) -> str:
    if not path.exists():
        return "（暂无日志）"
    return "\n".join(read_text_smart(path).splitlines()[-max_lines:])


def _format_card(iid: str, ym: str, rec: dict[str, Any], item_meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": iid,
        "year": int(item_meta.get("year") or ym[:4]),
        "thumbPath": item_meta.get("thumbPath", ""),
        "fullPath": item_meta.get("fullPath", item_meta.get("thumbPath", "")),
        "changed": bool(rec.get("changed")),
        "skipped": rec.get("skipped"),
        "title": rec.get("title") or item_meta.get("title", ""),
        "caption": rec.get("caption") or item_meta.get("caption", ""),
        "reason": rec.get("reason", ""),
        "researchVerified": bool(rec.get("researchVerified")),
        "searchEngine": rec.get("searchEngine", ""),
        "searchQuery": rec.get("searchQuery", ""),
        "revisedByHuman": bool(rec.get("revisedByHuman")),
        "manualNote": rec.get("manualNote", ""),
        "revisedAt": rec.get("revisedAt", ""),
    }


def _is_need_review(rec: dict[str, Any]) -> bool:
    is_miss = bool(rec.get("searchQuery")) and not rec.get("researchVerified")
    has_hint = bool(NEED_REVIEW_PATTERN.search(str(rec.get("reason") or "")))
    return is_miss or has_hint


def build_status(month_filter: str, filter_mode: str, query_text: str, source: str = "merged") -> dict[str, Any]:
    months_target = [
        "2026-11", "2026-10", "2026-09", "2026-07", "2026-06", "2026-05", "2026-04", "2026-03", "2026-02", "2026-01",
        "2025-12", "2025-11", "2025-10", "2025-09", "2025-08", "2025-07", "2025-06", "2025-05", "2025-04", "2025-03", "2025-02", "2025-01",
        "2024-12", "2024-11", "2024-10", "2024-09", "2024-08", "2024-07", "2024-06", "2024-05", "2024-04", "2024-03", "2024-02", "2024-01",
        "2022-12", "2022-11", "2022-10", "2022-09", "2022-08", "2022-07", "2022-06", "2022-05", "2022-04", "2022-03", "2022-02", "2022-01",
        "2021-08", "2021-07", "2021-06", "2021-01",
        "2020-12",
    ]
    manual_revs = _load_manual_revisions()

    by_ym_cache: dict[str, dict[str, Any]] = {}
    all_audited = 0
    if AUDIT_DIR.exists():
        for af in sorted(AUDIT_DIR.glob("*.json")):
            try:
                d = json.loads(af.read_text(encoding="utf-8"))
            except Exception:
                continue
            by_ym_cache[af.stem] = dict(d)
            all_audited += len(d)

    _st_for_fy = la.load_json(STATE_FILE, {}) if STATE_FILE.exists() else {}
    full_years = {str(y).strip() for y in (_st_for_fy.get("fullYears") or []) if str(y).strip()}
    todos = compute_todo_counts(months_target, by_ym_cache, manual_revs, full_years)

    if source != "audit":
        for iid, rec in manual_revs.items():
            ym = _infer_ym(iid)
            if ym:
                by_ym_cache.setdefault(ym, {})[iid] = rec

    month_stats = []
    target_total = target_done = upgraded_total = kept_total = skipped_total = web_verified_total = need_review_count = 0
    for ym in months_target:
        d = by_ym_cache.get(ym, {})
        done = len(d)
        up = sum(1 for v in d.values() if v.get("changed"))
        sk = sum(1 for v in d.values() if v.get("skipped"))
        wv = sum(1 for v in d.values() if v.get("researchVerified"))
        nr = sum(1 for v in d.values() if _is_need_review(v))
        tgt = done + todos.get(ym, 0)
        target_total += tgt
        target_done += done
        upgraded_total += up
        kept_total += done - up - sk
        skipped_total += sk
        web_verified_total += wv
        need_review_count += nr
        month_stats.append({"ym": ym, "done": done, "target": tgt, "upgraded": up, "skipped": sk})

    q_low = (query_text or "").strip().lower()
    scan_yms = [month_filter] if month_filter else sorted(by_ym_cache.keys(), reverse=True)
    recent_candidates: list[tuple[float, dict[str, Any]]] = []
    item_meta_cache: dict[str, dict[str, Any]] = {}

    for ym in scan_yms:
        d = by_ym_cache.get(ym, {})
        if not d:
            continue
        mp = ITEMS_DIR / f"{ym}.json"
        if mp.exists():
            try:
                for it in json.loads(mp.read_text(encoding="utf-8")):
                    item_meta_cache[it["id"]] = it
            except Exception:
                pass
        mtime = (AUDIT_DIR / f"{ym}.json").stat().st_mtime if (AUDIT_DIR / f"{ym}.json").exists() else 0.0
        for idx, (iid, rec) in enumerate(reversed(list(d.items()))):
            if filter_mode == "changed" and not rec.get("changed"):
                continue
            if filter_mode == "human" and not rec.get("revisedByHuman"):
                continue
            if filter_mode == "need_review" and not _is_need_review(rec):
                continue
            meta = item_meta_cache.get(iid, {"year": int(ym[:4]), "thumbPath": "", "fullPath": "", "title": "", "caption": ""})
            card = _format_card(iid, ym, rec, meta)
            if q_low:
                blob = f"{card['id']} {card['title']} {card['caption']} {card['reason']} {card['manualNote']}".lower()
                if q_low not in blob:
                    continue
            sort_key = (mtime + 3600.0 if card["revisedByHuman"] else mtime) - idx * 0.001
            recent_candidates.append((sort_key, card))

    recent_candidates.sort(key=lambda x: x[0], reverse=True)
    from datetime import timedelta
    eta_text = ""
    eta_clock = ""
    eta_detail = ""
    sec_per_item = 0.0
    rem_items = max(0, target_total - target_done)
    if rem_items > 0:
        log_txt_all = read_text_smart(LOG_FILE) if LOG_FILE.exists() else ""
        # 仅取最近一次 DETACHED RUN 之后的进度采样算实时速率（避免跨次运行失真）
        split_parts = re.split(r"--- DETACHED RUN STARTED [^\n]+ ---", log_txt_all)
        latest_seg = split_parts[-1] if split_parts else log_txt_all
        hits = re.findall(r"\]\s+(\d+)/(\d+)\s+DT-\S+.*?\(upgraded=\d+,\s+web=\d+,\s+([\d.]+)s\)", latest_seg)
        if hits:
            last_n, _, last_s = hits[-1]
            n_val = int(last_n)
            if n_val >= 3 and float(last_s) > 10:
                sec_per_item = float(last_s) / n_val
                rate_src = "实时"
            else:
                sec_per_item = 58.0
                rate_src = "预估"
        else:
            sec_per_item = 58.0
            rate_src = "预估"
        rem_sec = int(sec_per_item * rem_items)
        days = rem_sec // 86400
        hrs = (rem_sec % 86400) // 3600
        mins = (rem_sec % 3600) // 60
        if days > 0:
            eta_text = f"约 {days} 天 {hrs} 小时"
        elif hrs > 0:
            eta_text = f"约 {hrs} 小时 {mins} 分钟"
        else:
            eta_text = f"约 {max(1, mins)} 分钟"
        finish_dt = datetime.now() + timedelta(seconds=rem_sec)
        eta_clock = finish_dt.strftime("%m-%d %H:%M")
        per_hr = int(3600 / sec_per_item) if sec_per_item > 0 else 0
        eta_detail = f"剩余 {rem_items} 条 · {eta_text}（{rate_src} ~{sec_per_item:.0f}s/条 · {per_hr}条/时）"
    else:
        eta_clock = "已完成 ✓"
        eta_detail = "2024–2026 优先条目全部完成"

    pids = find_running_pids()
    search_usage = la.load_json(SEARCH_USAGE_FILE, {})
    state = la.load_json(STATE_FILE, {}) if STATE_FILE.exists() else {}
    state_status = str(state.get("status") or ("running" if pids else ""))
    finished_at = str(state.get("finishedAt") or "")
    last_error = str(state.get("lastError") or "")
    err_tail = tail_file(ERR_FILE, 20) if (ERR_FILE.exists() and ERR_FILE.stat().st_size > 0) else ""
    log_tail = tail_file(LOG_FILE, 40)

    # 醒目异常告警检测（仅针对当前最新运行段，已自动接管/已恢复的问题自动清除！）
    alerts: list[dict[str, str]] = []
    if err_tail.strip() and state_status != "done":
        alerts.append({
            "level": "error",
            "title": "检测到 stderr 异常输出",
            "detail": err_tail.strip().splitlines()[-1][:140],
        })
    if state_status == "error":
        alerts.append({
            "level": "error",
            "title": "后台验核进程异常终止",
            "detail": last_error or "未知异常，请复制报错详情发给 AI",
        })
    elif state_status == "running" and not pids:
        alerts.append({
            "level": "error",
            "title": "进程意外中断（未正常完成）",
            "detail": "状态文件仍为 running 但未检测到 Python 进程，可能被系统中断或电脑休眠过，请联系 AI 续跑。",
        })

    exhausted = set(search_usage.get("exhausted") or [])
    zhipu_all_out = {"search_std", "search_pro", "search_pro_quark"}.issubset(exhausted)
    has_tavily = bool(la.load_env().get("TAVILY_API_KEY", "").strip()) and ("tavily" not in exhausted)
    search_fallback_note = ""
    if zhipu_all_out and not has_tavily:
        alerts.append({
            "level": "error",
            "title": "联网搜索引擎配额已全部耗尽",
            "detail": f"已耗尽引擎：{', '.join(sorted(exhausted))}，后续条目将无法联网查证！",
        })
    elif zhipu_all_out and has_tavily:
        # 已成功自动切换到 Tavily，属正常接管状态，不再长期挂黄框告警
        search_fallback_note = "已切 Tavily"
    elif exhausted:
        # 部分智谱引擎已满但仍有备用引擎接管，仅在卡片副标题提示，不挂常驻告警
        search_fallback_note = f"已绕过 {len(exhausted)} 个耗尽引擎"

    # 仅检测当前最新一次启动后的日志段，避免历史旧故障常驻不消
    cur_seg = latest_seg if 'latest_seg' in locals() else log_tail
    cur_lines = [ln for ln in cur_seg.splitlines() if ln.strip()]
    cur_tail_12 = cur_lines[-12:]
    if "[MODEL_FALLBACK]" in cur_seg:
        search_fallback_note = (search_fallback_note + " · 2.6-Flash").lstrip(" ·")
    retry_cnt = sum(1 for ln in cur_tail_12 if "RETRYABLE(" in ln)
    if retry_cnt >= 5 and len(pids) > 0:
        alerts.append({
            "level": "warn",
            "title": f"近期失败重试偏高（近 12 条日志内 {retry_cnt} 条 RETRYABLE）",
            "detail": "可能是模型接口波动或限流，后续连续成功后会自动清除。",
        })
    # 仅检查本轮最新 20 行内是否出现未恢复的认证/额度/崩溃异常
    recent_20 = "\n".join(cur_lines[-20:])
    if any(k in recent_20 for k in ("HTTP_401", "HTTP_403", "HTTP_402", "Traceback")):
        alerts.append({
            "level": "error",
            "title": "本轮日志出现认证/额度/代码异常关键词",
            "detail": "检测到 HTTP_401/402/403 或 Traceback，请立即复制发给 AI！",
        })

    # 若无任何活跃告警，清理前端残留展示字段
    if not alerts:
        last_error = ""
        err_tail = ""

    return {
        "now": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "running": len(pids) > 0,
        "pids": pids,
        "stateStatus": state_status,
        "finishedAt": finished_at,
        "lastError": last_error,
        "alerts": alerts,
        "searchFallbackNote": search_fallback_note,
        "allAudited": all_audited,
        "targetTotal": target_total,
        "targetDone": target_done,
        "upgraded": upgraded_total,
        "manualRevised": len(manual_revs),
        "needReviewCount": need_review_count,
        "kept": kept_total,
        "skipped": skipped_total,
        "webVerified": web_verified_total,
        "searchUsage": search_usage,
        "etaText": eta_text,
        "etaClock": eta_clock,
        "etaDetail": eta_detail,
        "months": month_stats,
        "recent": [x[1] for x in recent_candidates[:60]],
        "logTail": log_tail,
        "errTail": err_tail,
    }


def _mark_stale_jobs_on_boot() -> None:
    with _jobs_lock:
        jobs = _load_jobs()
        changed = False
        for j in jobs:
            if j.get("status") in ("queued", "running"):
                j["status"] = "failed"
                j["stage"] = "interrupted"
                j["stageLabel"] = "服务重启中断，请重新提交"
                j["error"] = "看板进程曾重启"
                j["finishedAt"] = time.time()
                changed = True
        if changed:
            _save_jobs(jobs)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _send_html(self, html: str) -> None:
        data = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, code: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/":
            return self._send_html(PROGRESS_HTML)
        if parsed.path == "/review":
            return self._send_html(REVIEW_HTML)
        if parsed.path == "/api/status":
            qs = parse_qs(parsed.query)
            mf = (qs.get("month") or [""])[0].strip()
            fm = (qs.get("filter") or ["changed"])[0].strip()
            qt = (qs.get("q") or [""])[0].strip()
            src = (qs.get("source") or ["merged"])[0].strip()
            return self._send_json(200, build_status(mf, fm, qt, src))
        if parsed.path == "/api/jobs":
            now = time.time()
            with _jobs_lock:
                jobs = _load_jobs()
            out = []
            for j in reversed(jobs):
                end_t = j.get("finishedAt") or now
                j2 = dict(j)
                j2["elapsedSec"] = max(0, end_t - float(j.get("createdAt") or now))
                out.append(j2)
            return self._send_json(200, {"jobs": out})
        if parsed.path == "/asset":
            qs = parse_qs(parsed.query)
            year = (qs.get("year") or [""])[0]
            rel = (qs.get("path") or [""])[0].lstrip("/\\")
            if not re.match(r"^\d{4}$", year) or ".." in rel:
                return self.send_error(400)
            root = (ASSETS_PARENT / f"diaotu-assets-{year}").resolve()
            fp = (root / rel).resolve()
            if not str(fp).startswith(str(root)) or not fp.exists():
                return self.send_error(404)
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

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/revise":
            try:
                length = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                body = json.loads(raw)
                job = enqueue_revision_job(
                    str(body.get("id") or "").strip(),
                    str(body.get("note") or "").strip(),
                    bool(body.get("useSearch", True)),
                )
                return self._send_json(202, {"ok": True, "job": job})
            except Exception as e:
                return self._send_json(400, {"error": str(e)})
        if parsed.path == "/api/apply-manual":
            try:
                n = apply_manual_revisions_to_data()
                return self._send_json(200, {"ok": True, "applied": n})
            except Exception as e:
                return self._send_json(500, {"error": str(e)})
        self.send_error(404)


def main() -> None:
    _mark_stale_jobs_on_boot()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Progress window: http://127.0.0.1:{PORT}/", flush=True)
    print(f"Review window:   http://127.0.0.1:{PORT}/review", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
