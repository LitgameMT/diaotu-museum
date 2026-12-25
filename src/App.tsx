import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Menu, Moon, Search, Shuffle, Sun, X } from 'lucide-react';
import type {
  BrowseContext,
  ExhibitItem,
  ExhibitSeries,
  HistoricalEvent,
  HotwordsData,
  MonthMeta,
  MuseumConfig,
  SearchEntry,
  ThemeMode,
  TimelineFilterState,
} from './types';
import {
  applyCurationOverride,
  getCachedMonthItems,
  loadBootstrapData,
  loadLocalCurationOverride,
  loadMonthItems,
  primeMonthCache,
  saveLocalCurationOverride,
} from './lib/data';
import {
  commitConfigToGitHub,
  commitEventsToGitHub,
  commitFilesAtomicToGitHub,
  deleteExhibitFromGitHub,
  getSavedGhToken,
  verifyGhToken,
} from './lib/githubApi';
import { CURATOR_EMAIL, getSupabase } from './lib/supabase';
import { SealStamp } from './components/MuseumIcons';
import { SearchModal } from './components/SearchModal';
import { ViewModeDrawer, type ViewMode } from './components/ViewModeDrawer';
import { HomePage } from './pages/HomePage';
import { TimelinePage, type MergeSeriesPayload } from './pages/TimelinePage';
import { ExhibitPage } from './pages/ExhibitPage';

// 按需代码分包：非首屏页面（专题展厅、策展台、馆外征集）首次进入再加载，首页首包大幅瘦身
const EventsPage = React.lazy(() =>
  import('./pages/EventsPage').then((m) => ({ default: m.EventsPage }))
);
const CuratePage = React.lazy(() =>
  import('./pages/CuratePage').then((m) => ({ default: m.CuratePage }))
);
const ContributePage = React.lazy(() =>
  import('./pages/ContributePage').then((m) => ({ default: m.ContributePage }))
);

type Route =
  | { page: 'home' }
  | { page: 'timeline'; ym?: string; mergeAnchorId?: string }
  | { page: 'events'; eventId?: string }
  | { page: 'exhibit'; id: string }
  | { page: 'contribute' }
  | { page: 'curate' };

function parseHash(): Route {
  const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
  if (!rawHash) return { page: 'home' };
  const [pathPart, queryPart = ''] = rawHash.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart);
  if (parts[0] === 'timeline') {
    const mergeAnchorId = params.get('merge') || undefined;
    return { page: 'timeline', ym: parts[1], mergeAnchorId };
  }
  if (parts[0] === 'events') return { page: 'events', eventId: parts[1] };
  if (parts[0] === 'exhibit' && parts[1]) return { page: 'exhibit', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'contribute') return { page: 'contribute' };
  if (parts[0] === 'curate') return { page: 'curate' };
  return { page: 'home' };
}

const BATCH_WINDOW_MS = 60_000; // 1 分钟固定合并窗口
const PENDING_PATCHES_KEY = 'diaotu-pending-edits-v1';
const PENDING_SERIES_OPS_KEY = 'diaotu-pending-series-ops-v1';

interface PendingExhibitPatch {
  itemId: string;
  ym: string;
  catalogNo: string;
  title: string;
  caption: string;
  isTreasure: boolean;
  eventIds: string[];
  keywords: string[];
  updatedAt: number;
}

interface PendingSeriesOp {
  opId: string;
  ym: string;
  existingSeriesId: string | null;
  targetSid: string | null;
  orderedIds: string[];
  title: string;
  caption: string;
  dissolve: boolean;
  updatedAt: number;
}

function loadPendingPatches(): Record<string, PendingExhibitPatch> {
  try {
    const raw = localStorage.getItem(PENDING_PATCHES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, PendingExhibitPatch>) : {};
  } catch {
    return {};
  }
}

function savePendingPatches(map: Record<string, PendingExhibitPatch>): void {
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(PENDING_PATCHES_KEY);
    } else {
      localStorage.setItem(PENDING_PATCHES_KEY, JSON.stringify(map));
    }
  } catch {}
}

function loadPendingSeriesOps(): PendingSeriesOp[] {
  try {
    const raw = localStorage.getItem(PENDING_SERIES_OPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingSeriesOp[]) : [];
  } catch {
    return [];
  }
}

function savePendingSeriesOps(ops: PendingSeriesOp[]): void {
  try {
    if (ops.length === 0) {
      localStorage.removeItem(PENDING_SERIES_OPS_KEY);
    } else {
      localStorage.setItem(PENDING_SERIES_OPS_KEY, JSON.stringify(ops));
    }
  } catch {}
}

/** 纯函数：将单条组图操作应用到某月 items 与全局 seriesList 上（内存/持久化/重启恢复共用同一套逻辑） */
function applySeriesOp(
  baseItems: ExhibitItem[],
  baseSeries: ExhibitSeries[],
  op: PendingSeriesOp
): { items: ExhibitItem[]; series: ExhibitSeries[] } {
  const { ym, existingSeriesId, targetSid, orderedIds, title, caption, dissolve } = op;
  const validIdSet = new Set(baseItems.map((x) => x.id));
  const cleanOrderedIds = Array.from(new Set(orderedIds.filter((id) => validIdSet.has(id))));
  const isDissolve = dissolve || cleanOrderedIds.length < 2 || !targetSid;

  const selectedSet = new Set(cleanOrderedIds);
  const affectedOtherSids = new Set<string>();
  for (const it of baseItems) {
    if (!it.seriesId) continue;
    if (existingSeriesId && it.seriesId === existingSeriesId && !selectedSet.has(it.id)) {
      affectedOtherSids.add(it.seriesId);
    }
    if (it.seriesId !== targetSid && selectedSet.has(it.id)) {
      affectedOtherSids.add(it.seriesId);
    }
  }
  if (isDissolve && existingSeriesId) affectedOtherSids.add(existingSeriesId);

  const orderPosMap = new Map(cleanOrderedIds.map((id, i) => [id, i + 1]));
  let nextItems: ExhibitItem[] = baseItems.map((it) => {
    if (!isDissolve && targetSid && orderPosMap.has(it.id)) {
      return { ...it, seriesId: targetSid, seriesOrder: orderPosMap.get(it.id)! };
    }
    if (existingSeriesId && it.seriesId === existingSeriesId) {
      return { ...it, seriesId: null, seriesOrder: null };
    }
    return it;
  });

  const orphanSids = new Set<string>();
  const nextSeries: ExhibitSeries[] = [];
  let foundExisting = false;
  for (const s of baseSeries) {
    if (!isDissolve && targetSid && s.id === targetSid) {
      foundExisting = true;
      nextSeries.push({ ...s, title, caption, ym, itemIds: cleanOrderedIds });
      continue;
    }
    if (isDissolve && existingSeriesId && s.id === existingSeriesId) {
      continue;
    }
    if (affectedOtherSids.has(s.id)) {
      const remain = s.itemIds.filter((id) => !selectedSet.has(id) && validIdSet.has(id));
      if (remain.length < 2) {
        orphanSids.add(s.id);
        continue;
      }
      nextSeries.push({ ...s, itemIds: remain });
      continue;
    }
    nextSeries.push(s);
  }

  if (!isDissolve && targetSid && !foundExisting) {
    const unionEvents = Array.from(
      new Set(
        nextItems
          .filter((it) => selectedSet.has(it.id))
          .flatMap((it) => it.eventIds || [])
      )
    );
    nextSeries.push({
      id: targetSid,
      title,
      caption,
      ym,
      itemIds: cleanOrderedIds,
      eventIds: unionEvents,
    });
  }

  if (orphanSids.size > 0) {
    nextItems = nextItems.map((it) =>
      it.seriesId && orphanSids.has(it.seriesId) ? { ...it, seriesId: null, seriesOrder: null } : it
    );
  }

  return { items: nextItems, series: nextSeries };
}

function formatQueueLabel(patchCount: number, seriesOpCount: number): string {
  const parts: string[] = [];
  if (patchCount > 0) parts.push(`${patchCount} 张展品`);
  if (seriesOpCount > 0) parts.push(`${seriesOpCount} 组组图`);
  return parts.join(' + ') || '0 项';
}

const TIMELINE_STATE_KEY = 'diaotu-timeline-state-v1';
const BROWSE_CTX_KEY = 'diaotu-browse-ctx-v1';

const DEFAULT_TIMELINE_STATE: TimelineFilterState = {
  scope: '',
  eventFilter: 'all',
  onlySeries: false,
  sortOrder: 'desc',
  page: 1,
};

function loadTimelineState(): TimelineFilterState {
  try {
    const raw = sessionStorage.getItem(TIMELINE_STATE_KEY);
    if (!raw) return DEFAULT_TIMELINE_STATE;
    const p = JSON.parse(raw);
    return {
      scope: typeof p?.scope === 'string' ? p.scope : '',
      eventFilter: typeof p?.eventFilter === 'string' ? p.eventFilter : 'all',
      onlySeries: Boolean(p?.onlySeries),
      sortOrder: p?.sortOrder === 'asc' ? 'asc' : 'desc',
      page: typeof p?.page === 'number' && p.page >= 1 ? Math.floor(p.page) : 1,
    };
  } catch {
    return DEFAULT_TIMELINE_STATE;
  }
}

function loadBrowseContext(): BrowseContext | null {
  try {
    const raw = sessionStorage.getItem(BROWSE_CTX_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (!p || !Array.isArray(p.itemIds) || typeof p.returnHash !== 'string') return null;
    return p as BrowseContext;
  } catch {
    return null;
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [route, setRoute] = useState<Route>(parseHash);
  const lastListHashRef = React.useRef<string>('');
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');

  // 馆长鉴权与 B 站式视角切换
  const isLocalDev = import.meta.env.DEV;
  const [curatorEmail, setCuratorEmail] = useState<string | null>(null);
  const [ghToken, setGhToken] = useState(() => getSavedGhToken());
  const [ghUser, setGhUser] = useState<{ login: string; canPush: boolean } | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem('diaotu-view-mode');
      return saved === 'visitor' ? 'visitor' : 'curator';
    } catch {
      return 'curator';
    }
  });
  const curatorAuthed = isLocalDev || curatorEmail === CURATOR_EMAIL;
  const isCuratorMode = curatorAuthed && viewMode === 'curator';

  const handleChangeViewMode = useCallback((mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem('diaotu-view-mode', mode);
    } catch {}
  }, []);

  const [config, setConfig] = useState<MuseumConfig | null>(null);
  const [hotwords, setHotwords] = useState<HotwordsData | null>(null);
  const [months, setMonths] = useState<MonthMeta[]>([]);
  const [events, setEvents] = useState<HistoricalEvent[]>([]);
  const [seriesList, setSeriesList] = useState<ExhibitSeries[]>([]);
  const [searchIndex, setSearchIndex] = useState<SearchEntry[]>([]);
  const searchById = useMemo(() => new Map(searchIndex.map((x) => [x.id, x])), [searchIndex]);
  const [loadError, setLoadError] = useState('');

  const [activeYm, setActiveYm] = useState('');
  const [timelineState, setTimelineState] = useState<TimelineFilterState>(loadTimelineState);
  const [browseContext, setBrowseContext] = useState<BrowseContext | null>(loadBrowseContext);
  const [monthCache, setMonthCache] = useState<Record<string, ExhibitItem[]>>({});
  const [monthLoading, setMonthLoading] = useState(false);

  const handleChangeTimelineState = useCallback((patch: Partial<TimelineFilterState>) => {
    setTimelineState((prev) => {
      const next = { ...prev, ...patch };
      try {
        sessionStorage.setItem(TIMELINE_STATE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const updateBrowseContext = useCallback((ctx: BrowseContext | null) => {
    setBrowseContext(ctx);
    try {
      if (ctx) sessionStorage.setItem(BROWSE_CTX_KEY, JSON.stringify(ctx));
      else sessionStorage.removeItem(BROWSE_CTX_KEY);
    } catch {}
  }, []);

  // 后台 60 秒合并保存队列（精简 patch 持久化到 localStorage，关页面也不丢，下次打开自动补交！）
  const [saveQueueStatus, setSaveQueueStatus] = useState<{
    state: 'idle' | 'pending' | 'syncing' | 'ok' | 'error';
    count: number;
    countdownSec: number;
    message: string;
  }>({ state: 'idle', count: 0, countdownSec: 0, message: '' });
  const pendingSaveRef = React.useRef<{
    patches: Record<string, PendingExhibitPatch>;
    seriesOps: PendingSeriesOp[];
    flushAt: number;
    timer: number | null;
    tickTimer: number | null;
    running: boolean;
  }>({
    patches: loadPendingPatches(),
    seriesOps: loadPendingSeriesOps(),
    flushAt: 0,
    timer: null,
    tickTimer: null,
    running: false,
  });
  const okHideTimerRef = React.useRef<number | null>(null);
  const bootstrapDoneRef = React.useRef(false);

  const stopCountdownTick = () => {
    const q = pendingSaveRef.current;
    if (q.tickTimer) {
      window.clearInterval(q.tickTimer);
      q.tickTimer = null;
    }
  };

  const flushSaveQueue = useCallback(async () => {
    const q = pendingSaveRef.current;
    if (q.running) return;
    const patchList = Object.values(q.patches);
    const opList = [...q.seriesOps];
    if (patchList.length === 0 && opList.length === 0) {
      stopCountdownTick();
      q.flushAt = 0;
      setSaveQueueStatus({ state: 'idle', count: 0, countdownSec: 0, message: '' });
      return;
    }
    if (q.timer) {
      window.clearTimeout(q.timer);
      q.timer = null;
    }
    stopCountdownTick();

    // 拍下本次提交快照（同步期间若有新改动/新合并组图会留在队列中不丢失）
    const batchMap: Record<string, PendingExhibitPatch> = {};
    for (const p of patchList) batchMap[p.itemId] = p;
    const batchIds = Object.keys(batchMap);
    const batchOpIds = new Set(opList.map((o) => o.opId));
    const totalCount = batchIds.length + opList.length;
    const label =
      batchIds.length === 1 && opList.length === 0
        ? patchList[0].catalogNo
        : formatQueueLabel(batchIds.length, opList.length);
    q.running = true;
    q.flushAt = 0;
    setSaveQueueStatus({ state: 'syncing', count: totalCount, countdownSec: 0, message: `后台合并提交 ${label} 中…` });

    try {
      if (isLocalDev) {
        const res = await fetch('/__curate/flush-patches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ patches: patchList, seriesOps: opList }),
          keepalive: true,
        });
        if (!res.ok) throw new Error(await res.text());
      } else {
        const token = getSavedGhToken();
        if (!config || !token) {
          throw new Error('未连接 GitHub 令牌（已暂存本机，连接后自动提交）');
        }
        // 按月份合并 patch + seriesOps（使用当前已叠加好最新状态的内存基线）
        const byYm = new Map<string, PendingExhibitPatch[]>();
        for (const p of patchList) {
          const arr = byYm.get(p.ym) || [];
          arr.push(p);
          byYm.set(p.ym, arr);
        }
        const srByYm = new Map<string, PendingSeriesOp[]>();
        for (const op of opList) {
          const arr = srByYm.get(op.ym) || [];
          arr.push(op);
          srByYm.set(op.ym, arr);
        }
        const affectedYms = new Set<string>([...byYm.keys(), ...srByYm.keys()]);
        const files: { path: string; content: string }[] = [];
        const updatedItemSeriesMap = new Map<string, string | null>();
        let mergedSeries = seriesList;

        for (const ym of affectedYms) {
          let mergedItems = [...(monthCache[ym] || getCachedMonthItems(ym) || (await loadMonthItems(ym)))];
          const plist = byYm.get(ym) || [];
          if (plist.length > 0) {
            const pmap = new Map(plist.map((x) => [x.itemId, x]));
            mergedItems = mergedItems.map((it) => {
              const p = pmap.get(it.id);
              if (!p) return it;
              return {
                ...it,
                title: p.title,
                caption: p.caption,
                isTreasure: p.isTreasure,
                eventIds: p.eventIds,
                keywords: p.keywords,
              };
            });
          }
          const sops = srByYm.get(ym) || [];
          for (const op of sops) {
            const res = applySeriesOp(mergedItems, mergedSeries, op);
            mergedItems = res.items;
            mergedSeries = res.series;
          }
          for (const it of mergedItems) {
            updatedItemSeriesMap.set(it.id, it.seriesId || null);
          }
          primeMonthCache(ym, mergedItems);
          files.push({ path: `public/data/items/${ym}.json`, content: JSON.stringify(mergedItems, null, 2) });
        }

        if (patchList.length > 0) {
          const mergedEvents = events.map((ev) => {
            let itemIds = [...ev.itemIds];
            let coverId = ev.coverId;
            for (const p of patchList) {
              const shouldHave = p.eventIds.includes(ev.id);
              const hasNow = itemIds.includes(p.itemId);
              if (shouldHave && !hasNow) {
                itemIds.push(p.itemId);
                if (!coverId) coverId = p.itemId;
              } else if (!shouldHave && hasNow) {
                itemIds = itemIds.filter((x) => x !== p.itemId);
              }
            }
            itemIds = Array.from(new Set(itemIds)).sort();
            return { ...ev, itemIds, coverId };
          });
          files.push({ path: 'public/data/events.json', content: JSON.stringify(mergedEvents, null, 2) });
        }

        if (opList.length > 0) {
          files.push({ path: 'public/data/series.json', content: JSON.stringify(mergedSeries, null, 2) });
        }

        const mergedIndex = searchIndex.map((row) => {
          const p = batchMap[row.id];
          const hasSeriesChange = updatedItemSeriesMap.has(row.id);
          if (!p && !hasSeriesChange) return row;
          return {
            ...row,
            ...(p
              ? {
                  title: p.title,
                  caption: p.caption,
                  isTreasure: p.isTreasure,
                  eventIds: p.eventIds,
                  keywords: p.keywords.length > 0 ? p.keywords : undefined,
                }
              : {}),
            ...(hasSeriesChange ? { seriesId: updatedItemSeriesMap.get(row.id) || null } : {}),
          };
        });
        files.push({ path: 'public/data/search-index.json', content: JSON.stringify(mergedIndex) });

        await commitFilesAtomicToGitHub(
          token,
          config,
          files,
          `curate(${label}): batch save edits, tags, keywords, and series`
        );
      }

      // 提交成功：只移除「未在同步途中被再次编辑」的条目与本次已提交的组图操作！
      for (const id of batchIds) {
        const cur = q.patches[id];
        if (cur && cur.updatedAt === batchMap[id].updatedAt) {
          delete q.patches[id];
        }
      }
      q.seriesOps = q.seriesOps.filter((o) => !batchOpIds.has(o.opId));
      savePendingPatches(q.patches);
      savePendingSeriesOps(q.seriesOps);
      q.running = false;

      const remainPatches = Object.keys(q.patches).length;
      const remainOps = q.seriesOps.length;
      const remainTotal = remainPatches + remainOps;
      if (remainTotal > 0) {
        const remLabel = formatQueueLabel(remainPatches, remainOps);
        q.flushAt = Date.now() + BATCH_WINDOW_MS;
        q.timer = window.setTimeout(() => {
          q.timer = null;
          void flushSaveQueue();
        }, BATCH_WINDOW_MS);
        setSaveQueueStatus({
          state: 'pending',
          count: remainTotal,
          countdownSec: 60,
          message: `待合并同步 ${remLabel} · 60s 后自动提交`,
        });
        q.tickTimer = window.setInterval(() => {
          const rem = Math.max(0, Math.ceil((q.flushAt - Date.now()) / 1000));
          const pCnt = Object.keys(q.patches).length;
          const oCnt = q.seriesOps.length;
          setSaveQueueStatus((prev) =>
            prev.state === 'pending'
              ? {
                  ...prev,
                  count: pCnt + oCnt,
                  countdownSec: rem,
                  message: `待合并同步 ${formatQueueLabel(pCnt, oCnt)} · ${rem}s 后自动提交`,
                }
              : prev
          );
        }, 1000);
        return;
      }

      setSaveQueueStatus({
        state: 'ok',
        count: 0,
        countdownSec: 0,
        message: isLocalDev ? `已合并保存 ${label} 至本地 ✓` : `已合并提交 ${label} 至 GitHub ✓`,
      });
      if (okHideTimerRef.current) window.clearTimeout(okHideTimerRef.current);
      okHideTimerRef.current = window.setTimeout(() => {
        setSaveQueueStatus((prev) => (prev.state === 'ok' ? { state: 'idle', count: 0, countdownSec: 0, message: '' } : prev));
      }, 3600);
    } catch (err: any) {
      q.running = false;
      const remTotal = Object.keys(q.patches).length + q.seriesOps.length;
      setSaveQueueStatus({
        state: 'error',
        count: remTotal,
        countdownSec: 0,
        message: `同步失败（改动已暂存本机不丢失）：${err?.message || err}`,
      });
    }
  }, [config, events, isLocalDev, monthCache, searchIndex, seriesList]);

  // 切后台 / 关闭页面时尽力立即冲刷提交；本地模式使用 keepalive 小包确保关页也能落盘！
  useEffect(() => {
    const tryBeaconFlush = () => {
      const q = pendingSaveRef.current;
      const plist = Object.values(q.patches);
      const olist = [...q.seriesOps];
      if (plist.length === 0 && olist.length === 0) return;
      if (isLocalDev) {
        try {
          fetch('/__curate/flush-patches', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ patches: plist, seriesOps: olist }),
            keepalive: true,
          }).then((r) => {
            if (r.ok) {
              q.patches = {};
              q.seriesOps = [];
              savePendingPatches({});
              savePendingSeriesOps([]);
            }
          }).catch(() => {});
        } catch {}
        return;
      }
      if (!q.running) {
        void flushSaveQueue();
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') tryBeaconFlush();
    };
    const onPageHide = () => tryBeaconFlush();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isLocalDev) return;
      const q = pendingSaveRef.current;
      if (q.running || Object.keys(q.patches).length > 0 || q.seriesOps.length > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [flushSaveQueue, isLocalDev]);

  useEffect(() => {
    loadBootstrapData()
      .then((data) => {
        const mergedCfg = applyCurationOverride(data.config, loadLocalCurationOverride());
        // 检查上次关页面前是否有未同步完的持久化 patch 与组图操作，0ms 叠加到界面防回闪！
        const savedPatches = loadPendingPatches();
        const savedSeriesOps = loadPendingSeriesOps();
        const patchList = Object.values(savedPatches);
        let initEvents = data.events;
        let initSeries = data.series;
        let initIndex = data.searchIndex;
        if (patchList.length > 0) {
          initEvents = data.events.map((ev) => {
            let itemIds = [...ev.itemIds];
            for (const p of patchList) {
              const should = p.eventIds.includes(ev.id);
              const has = itemIds.includes(p.itemId);
              if (should && !has) itemIds.push(p.itemId);
              if (!should && has) itemIds = itemIds.filter((x) => x !== p.itemId);
            }
            return { ...ev, itemIds: Array.from(new Set(itemIds)).sort() };
          });
          pendingSaveRef.current.patches = savedPatches;
        }
        if (savedSeriesOps.length > 0) {
          // 按顺序把未提交的组图变更重放到 initSeries 和 initIndex 上（完整月 items 在按月加载时重放）
          const idxSeriesOverride = new Map<string, string | null>();
          for (const op of savedSeriesOps) {
            const fakeItems: ExhibitItem[] = initIndex
              .filter((r) => r.ym === op.ym)
              .map((r) => ({
                id: r.id,
                catalogNo: r.catalogNo,
                year: r.year,
                month: r.month,
                ym: r.ym,
                order: 0,
                sha1: '',
                originalName: '',
                origExt: '',
                thumbPath: r.thumbPath,
                fullPath: r.thumbPath,
                fullExt: '',
                width: 0,
                height: 0,
                animated: r.animated,
                origBytes: 0,
                thumbBytes: 0,
                fullBytes: 0,
                capturedAt: '',
                sortTs: 0,
                title: r.title,
                caption: r.caption,
                material: '',
                condition: '',
                seriesId: idxSeriesOverride.has(r.id) ? idxSeriesOverride.get(r.id)! : r.seriesId,
                seriesOrder: null,
                eventIds: r.eventIds,
                isTreasure: r.isTreasure,
                aiDraft: null,
              }));
            const applied = applySeriesOp(fakeItems, initSeries, op);
            initSeries = applied.series;
            for (const it of applied.items) idxSeriesOverride.set(it.id, it.seriesId);
          }
          initIndex = initIndex.map((row) =>
            idxSeriesOverride.has(row.id) ? { ...row, seriesId: idxSeriesOverride.get(row.id) || null } : row
          );
          pendingSaveRef.current.seriesOps = savedSeriesOps;
        }
        if (patchList.length > 0) {
          initIndex = initIndex.map((row) => {
            const p = savedPatches[row.id];
            return p
              ? {
                  ...row,
                  title: p.title,
                  caption: p.caption,
                  isTreasure: p.isTreasure,
                  eventIds: p.eventIds,
                  keywords: p.keywords.length > 0 ? p.keywords : undefined,
                }
              : row;
          });
        }
        setConfig(mergedCfg);
        setHotwords(data.hotwords);
        setMonths(data.months);
        setEvents(initEvents);
        setSeriesList(initSeries);
        setSearchIndex(initIndex);
        const initialYm = data.months[data.months.length - 1]?.key || '';
        setActiveYm((prev) => prev || initialYm);
        bootstrapDoneRef.current = true;
      })
      .catch((err) => setLoadError(String(err?.message || err)));
  }, []);

  // 启动后若检测到上次未同步的持久化改动，自动补交至 GitHub / 本地！
  useEffect(() => {
    if (!bootstrapDoneRef.current || !config) return;
    const pCnt = Object.keys(pendingSaveRef.current.patches).length;
    const oCnt = pendingSaveRef.current.seriesOps.length;
    const count = pCnt + oCnt;
    if (count === 0) return;
    if (!isLocalDev && !getSavedGhToken()) {
      setSaveQueueStatus({
        state: 'pending',
        count,
        countdownSec: 0,
        message: `检测到 ${formatQueueLabel(pCnt, oCnt)}本机待同步改动（连接 GitHub 令牌后自动提交）`,
      });
      return;
    }
    void flushSaveQueue();
  }, [config, ghToken, isLocalDev, flushSaveQueue]);

  const handleUpdateHomepageConfig = useCallback(
    async (patch: {
      featuredTreasureIds?: string[];
      recommendedItemId?: string;
      recommendedNote?: string;
    }): Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }> => {
      if (!config) {
        return { persisted: 'browser', message: '配置尚未加载' };
      }
      const next: MuseumConfig = {
        ...config,
        ...(patch.featuredTreasureIds !== undefined ? { featuredTreasureIds: patch.featuredTreasureIds } : {}),
        ...(patch.recommendedItemId !== undefined ? { recommendedItemId: patch.recommendedItemId } : {}),
        ...(patch.recommendedNote !== undefined ? { recommendedNote: patch.recommendedNote } : {}),
      };
      const prevConfig = config;
      setConfig(next);

      try {
        if (import.meta.env.DEV) {
          const res = await fetch('/__curate/save-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          });
          if (!res.ok) throw new Error(await res.text());
          saveLocalCurationOverride(null);
          return { persisted: 'local', message: '已保存至本地 config.json，首页已立即更新' };
        }

        const token = getSavedGhToken();
        if (token) {
          await commitConfigToGitHub(token, next);
          saveLocalCurationOverride(null);
          return { persisted: 'github', message: '已同步提交至 GitHub 仓库 config.json，线上部署约 1 分钟生效' };
        }

        saveLocalCurationOverride({
          featuredTreasureIds: next.featuredTreasureIds,
          recommendedItemId: next.recommendedItemId,
          recommendedNote: next.recommendedNote,
        });
        return {
          persisted: 'browser',
          message: '已在当前浏览器即时生效（如需全网同步，请在策展台填入 GitHub Token 后保存）',
        };
      } catch (err) {
        setConfig(prevConfig);
        throw err;
      }
    },
    [config]
  );

  const handleSearchWord = useCallback((word: string) => {
    setSearchSeed(word);
    setSearchOpen(true);
  }, []);

  // 监听 Supabase 馆长登录状态
  useEffect(() => {
    if (!config) return;
    const sb = getSupabase(config);
    if (!sb) return;
    sb.auth.getUser().then(({ data }) => setCuratorEmail(data.user?.email || null));
    const { data: sub } = sb.auth.onAuthStateChange((_ev, s) => {
      setCuratorEmail(s?.user?.email || null);
    });
    return () => sub.subscription.unsubscribe();
  }, [config]);

  // 自动验证已保存的 GitHub Token
  useEffect(() => {
    if (!config || !ghToken) {
      setGhUser(null);
      return;
    }
    verifyGhToken(ghToken, config)
      .then((u) => setGhUser(u))
      .catch(() => setGhUser(null));
  }, [config, ghToken]);

  // 创建新专题（策展台 & 展品详情页「+」按钮共用，立即持久化到 events.json）
  const handleCreateQuickEvent = useCallback(
    async (input: {
      title: string;
      category: 'event' | 'ip';
      period?: string;
      aliases?: string[];
      description?: string;
      coverId?: string;
      itemIds?: string[];
    }): Promise<{ event: HistoricalEvent; persisted: 'local' | 'github' | 'browser'; message: string }> => {
      const cleanTitle = input.title.trim();
      if (!cleanTitle) {
        throw new Error('请先填写专题名称。');
      }
      const existing = events.find((e) => e.title.toLowerCase() === cleanTitle.toLowerCase());
      if (existing) {
        return {
          event: existing,
          persisted: 'browser',
          message: `专题「${existing.title}」已存在，已直接为你选中。`,
        };
      }
      const id = `EV-${Date.now().toString(36)}`;
      const ev: HistoricalEvent = {
        id,
        title: cleanTitle,
        category: input.category,
        aliases: input.aliases && input.aliases.length > 0 ? input.aliases : [cleanTitle],
        subtitle: input.period?.trim() || '2026',
        period: input.period?.trim() || '2026',
        description: input.description?.trim() || '',
        coverId: input.coverId || input.itemIds?.[0] || '',
        accent: '#b43326',
        itemIds: Array.from(new Set(input.itemIds || [])),
      };
      const nextEvents = [...events, ev];
      setEvents(nextEvents);

      if (isLocalDev) {
        const res = await fetch('/__curate/save-meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: nextEvents }),
        });
        if (!res.ok) throw new Error(await res.text());
        return { event: ev, persisted: 'local', message: `已创建专题「${ev.title}」并写入本地 events.json！` };
      }

      if (config && ghToken && ghUser?.canPush) {
        await commitEventsToGitHub(
          ghToken,
          config,
          nextEvents,
          `curate: create topic "${ev.title}"`
        );
        return { event: ev, persisted: 'github', message: `已创建专题「${ev.title}」并同步至 GitHub 仓库！` };
      }

      return {
        event: ev,
        persisted: 'browser',
        message: `已在当前浏览器创建「${ev.title}」（永久保存需在右上角视角抽屉连接 GitHub 令牌）`,
      };
    },
    [config, events, ghToken, ghUser, isLocalDev]
  );

  // 编辑已有专题（点击事件/IP标签进入编辑并立即持久化到 events.json）
  const handleUpdateEvent = useCallback(
    async (
      eventId: string,
      patch: {
        title: string;
        category: 'event' | 'ip';
        period?: string;
        aliases?: string[];
        description?: string;
      }
    ): Promise<{ event: HistoricalEvent; persisted: 'local' | 'github' | 'browser'; message: string }> => {
      if (!curatorAuthed || !isCuratorMode) {
        throw new Error('仅馆长视角可编辑专题展厅。');
      }
      const cleanTitle = patch.title.trim();
      if (!cleanTitle) {
        throw new Error('专题名称不能为空。');
      }
      const dup = events.find(
        (e) => e.id !== eventId && e.title.toLowerCase() === cleanTitle.toLowerCase()
      );
      if (dup) {
        throw new Error(`已存在同名专题「${dup.title}」，请换个名称。`);
      }
      const target = events.find((e) => e.id === eventId);
      if (!target) {
        throw new Error('未找到要编辑的专题。');
      }
      const updated: HistoricalEvent = {
        ...target,
        title: cleanTitle,
        category: patch.category,
        period: patch.period?.trim() || target.period,
        subtitle: patch.period?.trim() || target.subtitle,
        aliases:
          patch.aliases && patch.aliases.length > 0
            ? patch.aliases
            : [cleanTitle],
        description: patch.description?.trim() ?? target.description,
      };
      const nextEvents = events.map((e) => (e.id === eventId ? updated : e));
      const prevEvents = events;
      setEvents(nextEvents);

      try {
        if (isLocalDev) {
          const res = await fetch('/__curate/save-meta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ events: nextEvents }),
          });
          if (!res.ok) throw new Error(await res.text());
          return {
            event: updated,
            persisted: 'local',
            message: `已保存专题「${updated.title}」的修改至本地 events.json！`,
          };
        }

        const token = getSavedGhToken();
        if (config && token) {
          await commitEventsToGitHub(
            token,
            config,
            nextEvents,
            `curate: edit topic "${updated.title}"`
          );
          return {
            event: updated,
            persisted: 'github',
            message: `已保存专题「${updated.title}」并同步至 GitHub 仓库！`,
          };
        }

        return {
          event: updated,
          persisted: 'browser',
          message: `已在当前浏览器更新「${updated.title}」（永久保存需连接 GitHub 令牌）`,
        };
      } catch (err) {
        setEvents(prevEvents);
        throw err;
      }
    },
    [config, curatorAuthed, events, isCuratorMode, isLocalDev]
  );

  // 馆长调试模式：保存单个展品的标题、考据注释、镇馆印记、专题标签与索引关键词（0ms 立即响应 + 后台队列原子合并提交）
  const handleSaveExhibitEdit = useCallback(
    async (
      itemId: string,
      ym: string,
      patch: { title: string; caption: string; isTreasure: boolean; eventIds: string[]; keywords: string[] }
    ): Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }> => {
      const existingList = monthCache[ym] || (await loadMonthItems(ym));
      const target = existingList.find((x) => x.id === itemId);
      if (!target) {
        throw new Error('未找到对应展品数据');
      }
      const nextItems = existingList.map((it) =>
        it.id === itemId
          ? {
              ...it,
              title: patch.title,
              caption: patch.caption,
              isTreasure: patch.isTreasure,
              eventIds: patch.eventIds,
              keywords: patch.keywords,
            }
          : it
      );
      const nextEvents = events.map((ev) => {
        const shouldHave = patch.eventIds.includes(ev.id);
        const hasNow = ev.itemIds.includes(itemId);
        if (shouldHave && !hasNow) {
          return { ...ev, itemIds: [...ev.itemIds, itemId].sort(), coverId: ev.coverId || itemId };
        }
        if (!shouldHave && hasNow) {
          return { ...ev, itemIds: ev.itemIds.filter((x) => x !== itemId) };
        }
        return ev;
      });
      const nextSearchIndex = searchIndex.map((row) =>
        row.id === itemId
          ? {
              ...row,
              title: patch.title,
              caption: patch.caption,
              isTreasure: patch.isTreasure,
              eventIds: patch.eventIds,
              keywords: patch.keywords.length > 0 ? patch.keywords : undefined,
            }
          : row
      );

      // 0ms 即时更新内存视图（切换下一张也能立即看到并继续编辑！）
      primeMonthCache(ym, nextItems);
      setMonthCache((prev) => ({ ...prev, [ym]: nextItems }));
      setEvents(nextEvents);
      setSearchIndex(nextSearchIndex);

      // 0ms 写入持久化 patch（即使立刻关页面也不丢，下次打开自动补交！）
      const q = pendingSaveRef.current;
      q.patches[itemId] = {
        itemId,
        ym,
        catalogNo: target.catalogNo,
        title: patch.title,
        caption: patch.caption,
        isTreasure: patch.isTreasure,
        eventIds: patch.eventIds,
        keywords: patch.keywords,
        updatedAt: Date.now(),
      };
      savePendingPatches(q.patches);

      const hasToken = Boolean(getSavedGhToken());
      if (!isLocalDev && (!config || !hasToken)) {
        return {
          persisted: 'browser',
          message: '已暂存当前浏览器（连接 GitHub 令牌后将自动合并提交）',
        };
      }

      // 固定 60 秒合并窗口：首笔改动启动倒计时，期间连改多张/合并组图不重置，第 60s 统一原子提交 1 次！
      const pCnt = Object.keys(q.patches).length;
      const oCnt = q.seriesOps.length;
      const cnt = pCnt + oCnt;
      if (okHideTimerRef.current) window.clearTimeout(okHideTimerRef.current);
      if (!q.running && !q.timer) {
        q.flushAt = Date.now() + BATCH_WINDOW_MS;
        q.timer = window.setTimeout(() => {
          q.timer = null;
          void flushSaveQueue();
        }, BATCH_WINDOW_MS);
        stopCountdownTick();
        q.tickTimer = window.setInterval(() => {
          const rem = Math.max(0, Math.ceil((q.flushAt - Date.now()) / 1000));
          const curP = Object.keys(q.patches).length;
          const curO = q.seriesOps.length;
          setSaveQueueStatus((prev) =>
            prev.state === 'pending'
              ? {
                  ...prev,
                  count: curP + curO,
                  countdownSec: rem,
                  message: `待合并同步 ${formatQueueLabel(curP, curO)} · ${rem}s 后自动提交`,
                }
              : prev
          );
        }, 1000);
      }
      const rem = q.flushAt > 0 ? Math.max(0, Math.ceil((q.flushAt - Date.now()) / 1000)) : 0;
      setSaveQueueStatus({
        state: q.running ? 'syncing' : 'pending',
        count: cnt,
        countdownSec: rem,
        message: q.running
          ? `后台同步中（另有 ${formatQueueLabel(pCnt, oCnt)} 排队合并）…`
          : `待合并同步 ${formatQueueLabel(pCnt, oCnt)} · ${rem}s 后自动提交`,
      });

      return {
        persisted: isLocalDev ? 'local' : 'github',
        message: `已加入 1 分钟合并队列（${rem || 60}s 后自动提交，关页也不会丢失）！`,
      };
    },
    [config, events, flushSaveQueue, isLocalDev, monthCache, searchIndex]
  );

  // 馆长专属：永久删除单个展品（严格校验馆长权限，非馆长拒绝执行）
  const handleDeleteExhibit = useCallback(
    async (
      itemId: string,
      ym: string
    ): Promise<{ persisted: 'local' | 'github'; message: string; nextExhibitId: string | null }> => {
      if (!curatorAuthed || !isCuratorMode) {
        throw new Error('权限不足：只有登录馆长账号并处于馆长视角时才能删除展品。');
      }
      const existingList = monthCache[ym] || (await loadMonthItems(ym));
      const idx = existingList.findIndex((x) => x.id === itemId);
      if (idx < 0) {
        throw new Error('未找到对应展品数据');
      }
      const target = existingList[idx];
      const nextItems = existingList.filter((it) => it.id !== itemId);
      const nextNeighbor = nextItems[idx] || nextItems[idx - 1] || null;

      const eventsChanged = events.some((ev) => ev.itemIds.includes(itemId) || ev.coverId === itemId);
      const nextEvents = events.map((ev) => {
        if (!ev.itemIds.includes(itemId) && ev.coverId !== itemId) return ev;
        const filtered = ev.itemIds.filter((x) => x !== itemId);
        return {
          ...ev,
          itemIds: filtered,
          coverId: ev.coverId === itemId ? (filtered[0] || '') : ev.coverId,
        };
      });

      const seriesChanged = seriesList.some((s) => s.itemIds.includes(itemId));
      const nextSeries = seriesList
        .map((s) => (s.itemIds.includes(itemId) ? { ...s, itemIds: s.itemIds.filter((x) => x !== itemId) } : s))
        .filter((s) => s.itemIds.length > 0);

      const animatedCount = nextItems.filter((it) => Boolean(it.animated)).length;
      const nextMonths = months.map((m) => {
        if (m.key !== ym) return m;
        const needCover = m.coverId === itemId;
        const nextCover = needCover ? nextItems[0] : null;
        return {
          ...m,
          count: nextItems.length,
          animatedCount,
          ...(needCover ? { coverId: nextCover?.id || '', coverThumb: nextCover?.thumbPath || '' } : {}),
        };
      });

      let configChanged = false;
      let nextConfig: MuseumConfig | undefined;
      if (config) {
        const prevFeat = config.featuredTreasureIds || [];
        const hasFeat = prevFeat.includes(itemId);
        const hasRec = config.recommendedItemId === itemId;
        if (hasFeat || hasRec) {
          configChanged = true;
          nextConfig = {
            ...config,
            featuredTreasureIds: hasFeat ? prevFeat.filter((x) => x !== itemId) : prevFeat,
            recommendedItemId: hasRec ? '' : config.recommendedItemId,
          };
        }
      }

      const nextSearchIndex = searchIndex.filter((row) => row.id !== itemId);

      if (isLocalDev) {
        const res = await fetch('/__curate/delete-item', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ym, itemId }),
        });
        if (!res.ok) throw new Error(await res.text());
      } else {
        const token = getSavedGhToken();
        if (!config || !token) {
          throw new Error('请先在右上角「视角：馆长」抽屉中连接有写权限的 GitHub 令牌后再执行删除。');
        }
        await deleteExhibitFromGitHub(token, config, {
          ym,
          catalogNo: target.catalogNo,
          items: nextItems,
          events: eventsChanged ? nextEvents : undefined,
          series: seriesChanged ? nextSeries : undefined,
          months: nextMonths,
          nextConfig: configChanged ? nextConfig : undefined,
          searchIndex: nextSearchIndex,
        });
      }

      // 持久化成功后再更新前端状态
      primeMonthCache(ym, nextItems);
      setMonthCache((prev) => ({ ...prev, [ym]: nextItems }));
      if (eventsChanged) setEvents(nextEvents);
      if (seriesChanged) setSeriesList(nextSeries);
      setMonths(nextMonths);
      if (configChanged && nextConfig) setConfig(nextConfig);
      setSearchIndex(nextSearchIndex);

      return {
        persisted: isLocalDev ? 'local' : 'github',
        message: isLocalDev
          ? `已从本地馆藏永久删除 ${target.catalogNo}！`
          : `已从 GitHub 仓库删除 ${target.catalogNo}，线上部署约 1 分钟生效！`,
        nextExhibitId: nextNeighbor?.id || null,
      };
    },
    [config, curatorAuthed, events, isCuratorMode, isLocalDev, monthCache, months, searchIndex, seriesList]
  );

  // 馆长专属：在一览视角合并 / 更新 / 解散组图（0ms 即时生效 + 共享 60 秒后台原子合并队列，绝不硬控！）
  const handleCommitMergeSeries = useCallback(
    async (
      payload: MergeSeriesPayload
    ): Promise<{
      persisted: 'local' | 'github' | 'browser';
      message: string;
      seriesId: string | null;
      dissolved: boolean;
    }> => {
      if (!curatorAuthed || !isCuratorMode) {
        throw new Error('权限不足：只有登录馆长账号并处于馆长视角时才能合并或编辑组图。');
      }
      const { ym, existingSeriesId, orderedIds, title, caption } = payload;
      const rawItems = monthCache[ym] || (await loadMonthItems(ym));
      const validIdSet = new Set(rawItems.map((x) => x.id));
      const cleanOrderedIds = Array.from(new Set(orderedIds.filter((id) => validIdSet.has(id))));
      const dissolve = cleanOrderedIds.length < 2;
      const targetSid = dissolve
        ? null
        : existingSeriesId || `SR-${ym.replace('-', '')}-${Date.now().toString(36).slice(-4)}`;

      const op: PendingSeriesOp = {
        opId: `SO-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        ym,
        existingSeriesId,
        targetSid,
        orderedIds: cleanOrderedIds,
        title,
        caption,
        dissolve,
        updatedAt: Date.now(),
      };

      // 0ms 即时应用到内存视图（切页/继续合并/编辑标签全程零等待）
      const applied = applySeriesOp(rawItems, seriesList, op);
      const itemSeriesMap = new Map(applied.items.map((it) => [it.id, it.seriesId]));
      const nextSearchIndex = searchIndex.map((row) =>
        itemSeriesMap.has(row.id) ? { ...row, seriesId: itemSeriesMap.get(row.id) || null } : row
      );

      primeMonthCache(ym, applied.items);
      setMonthCache((prev) => ({ ...prev, [ym]: applied.items }));
      setSeriesList(applied.series);
      setSearchIndex(nextSearchIndex);

      // 0ms 写入持久化队列（关页面不丢，下次打开自动补交！）
      const q = pendingSaveRef.current;
      q.seriesOps = [...q.seriesOps, op];
      savePendingSeriesOps(q.seriesOps);

      const hasToken = Boolean(getSavedGhToken());
      if (!isLocalDev && (!config || !hasToken)) {
        return {
          persisted: 'browser',
          message: dissolve
            ? '已在当前浏览器解散原组图（连接 GitHub 令牌后自动合并同步）'
            : `已在当前浏览器合并 ${cleanOrderedIds.length} 张组图（连接 GitHub 令牌后自动合并同步）`,
          seriesId: targetSid,
          dissolved: dissolve,
        };
      }

      // 共享固定 60 秒合并窗口，不重置倒计时
      const pCnt = Object.keys(q.patches).length;
      const oCnt = q.seriesOps.length;
      const cnt = pCnt + oCnt;
      if (okHideTimerRef.current) window.clearTimeout(okHideTimerRef.current);
      if (!q.running && !q.timer) {
        q.flushAt = Date.now() + BATCH_WINDOW_MS;
        q.timer = window.setTimeout(() => {
          q.timer = null;
          void flushSaveQueue();
        }, BATCH_WINDOW_MS);
        stopCountdownTick();
        q.tickTimer = window.setInterval(() => {
          const rem = Math.max(0, Math.ceil((q.flushAt - Date.now()) / 1000));
          const curP = Object.keys(q.patches).length;
          const curO = q.seriesOps.length;
          setSaveQueueStatus((prev) =>
            prev.state === 'pending'
              ? {
                  ...prev,
                  count: curP + curO,
                  countdownSec: rem,
                  message: `待合并同步 ${formatQueueLabel(curP, curO)} · ${rem}s 后自动提交`,
                }
              : prev
          );
        }, 1000);
      }
      const rem = q.flushAt > 0 ? Math.max(0, Math.ceil((q.flushAt - Date.now()) / 1000)) : 0;
      setSaveQueueStatus({
        state: q.running ? 'syncing' : 'pending',
        count: cnt,
        countdownSec: rem,
        message: q.running
          ? `后台同步中（另有 ${formatQueueLabel(pCnt, oCnt)} 排队合并）…`
          : `待合并同步 ${formatQueueLabel(pCnt, oCnt)} · ${rem}s 后自动提交`,
      });

      return {
        persisted: isLocalDev ? 'local' : 'github',
        message: dissolve
          ? `已解散原组图并加入 1 分钟合并队列（${rem || 60}s 后自动提交）`
          : `已${existingSeriesId ? '更新' : '合并'} ${cleanOrderedIds.length} 张组图，已加入 1 分钟合并队列（${rem || 60}s 后自动提交）`,
        seriesId: targetSid,
        dissolved: dissolve,
      };
    },
    [config, curatorAuthed, flushSaveQueue, isCuratorMode, isLocalDev, monthCache, searchIndex, seriesList]
  );

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setRoute(next);
      if (next.page === 'timeline' && next.ym) {
        setActiveYm(next.ym);
      }
      setMobileOpen(false);
      // 进入合并组图模式时不抢滚到顶部，由 TimelinePage 直接将锚点图居中
      if (!(next.page === 'timeline' && next.mergeAnchorId)) {
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      }
    };
    window.addEventListener('hashchange', onHash);
    if (route.page === 'timeline' && route.ym) setActiveYm(route.ym);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleTheme = () => {
    const next: ThemeMode = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('diaotu-theme', next);
    } catch {}
  };

  const navigate = useCallback((hash: string) => {
    if (!hash.startsWith('/exhibit/')) {
      lastListHashRef.current = hash;
    }
    window.location.hash = hash;
    setMobileOpen(false);
  }, []);

  const openExhibitById = useCallback((id: string, ctx?: BrowseContext | null) => {
    const currentHash = window.location.hash.replace(/^#/, '');
    if (currentHash && !currentHash.startsWith('/exhibit/')) {
      lastListHashRef.current = currentHash;
    }
    if (ctx !== undefined) {
      updateBrowseContext(ctx);
    }
    navigate(`/exhibit/${encodeURIComponent(id)}`);
  }, [navigate, updateBrowseContext]);

  // 详情页内左右滑动/切换上下张时，用 replaceState 替换 URL，绝不污染 history 栈！
  const replaceExhibitById = useCallback((id: string) => {
    const nextHash = `#/exhibit/${encodeURIComponent(id)}`;
    window.history.replaceState(null, '', nextHash);
    setRoute({ page: 'exhibit', id });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleBackFromExhibit = useCallback((fallbackYm?: string) => {
    if (browseContext?.returnHash && !browseContext.returnHash.startsWith('/exhibit/')) {
      window.location.hash = browseContext.returnHash;
      return;
    }
    if (lastListHashRef.current && !lastListHashRef.current.startsWith('/exhibit/')) {
      window.location.hash = lastListHashRef.current;
      return;
    }
    if (fallbackYm) {
      navigate(`/timeline/${fallbackYm}`);
      return;
    }
    if (window.history.length > 1) {
      window.history.back();
    } else {
      navigate(`/timeline/${activeYm || months[months.length - 1]?.key || ''}`);
    }
  }, [browseContext, activeYm, months, navigate]);

  const applyPendingToMonth = useCallback((ym: string, items: ExhibitItem[]): ExhibitItem[] => {
    const patches = pendingSaveRef.current.patches;
    const sops = pendingSaveRef.current.seriesOps.filter((o) => o.ym === ym);
    let changed = false;
    let out = items.map((it) => {
      const p = patches[it.id];
      if (!p || p.ym !== ym) return it;
      changed = true;
      return {
        ...it,
        title: p.title,
        caption: p.caption,
        isTreasure: p.isTreasure,
        eventIds: p.eventIds,
        keywords: p.keywords,
      };
    });
    if (sops.length > 0) {
      let tempSeries = [...seriesList];
      for (const op of sops) {
        const applied = applySeriesOp(out, tempSeries, op);
        out = applied.items;
        tempSeries = applied.series;
      }
      changed = true;
    }
    return changed ? out : items;
  }, [seriesList]);

  // 按需加载月份展品（全年模式 YYYY 跳过单月 fetch，由 TimelinePage 并发渐进加载）
  useEffect(() => {
    if (!activeYm || !/^\d{4}-\d{2}$/.test(activeYm) || monthCache[activeYm]) return;
    const hit = getCachedMonthItems(activeYm);
    if (hit) {
      const merged = applyPendingToMonth(activeYm, hit);
      setMonthCache((prev) => (prev[activeYm] ? prev : { ...prev, [activeYm]: merged }));
      return;
    }
    let cancelled = false;
    setMonthLoading(true);
    loadMonthItems(activeYm)
      .then((list) => {
        if (!cancelled) {
          const merged = applyPendingToMonth(activeYm, list);
          setMonthCache((prev) => ({ ...prev, [activeYm]: merged }));
        }
      })
      .finally(() => {
        if (!cancelled) setMonthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeYm, monthCache, applyPendingToMonth]);

  const handleCacheMonth = useCallback(
    (ym: string, items: ExhibitItem[]) => {
      const merged = applyPendingToMonth(ym, items);
      primeMonthCache(ym, merged);
      setMonthCache((prev) => (prev[ym] ? prev : { ...prev, [ym]: merged }));
    },
    [applyPendingToMonth]
  );

  const handleRandomVisit = useCallback(() => {
    if (searchIndex.length === 0) return;
    const pick = searchIndex[Math.floor(Math.random() * searchIndex.length)];
    openExhibitById(pick.id, null);
  }, [searchIndex, openExhibitById]);

  if (loadError) {
    return (
      <div className="fatal-state">
        <SealStamp text="误" size={44} />
        <h1>开馆失败</h1>
        <p>{loadError}</p>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="fatal-state">
        <SealStamp text="弔" size={44} />
        <p>正在开启展馆大门...</p>
      </div>
    );
  }

  const isExhibitView = route.page === 'exhibit';

  const navItems: { label: string; active: boolean; onClick: () => void }[] = [
    { label: '大殿', active: route.page === 'home', onClick: () => navigate('/') },
    {
      label: '基本陈列',
      active: route.page === 'timeline',
      onClick: () => navigate(`/timeline/${activeYm || months[months.length - 1]?.key || ''}`),
    },
    { label: '专题展厅', active: route.page === 'events', onClick: () => navigate('/events') },
    ...(config.supabase?.enabled
      ? [{ label: '馆外征集', active: route.page === 'contribute', onClick: () => navigate('/contribute') }]
      : []),
    ...(isCuratorMode
      ? [{ label: '策展台', active: route.page === 'curate', onClick: () => navigate('/curate') }]
      : []),
  ];

  return (
    <div className={`app-shell ${isExhibitView ? 'is-exhibit-route' : ''}`}>
      <header className={`site-header ${scrolled || isExhibitView ? 'is-scrolled' : ''}`}>
        <div className="header-inner">
            <button type="button" className="brand-btn" onClick={() => navigate('/')}>
              <SealStamp text="弔" size={30} />
              <span className="brand-name">弔图博物馆</span>
            </button>

            <nav className="desktop-nav" aria-label="主导航">
              {navItems.map((n) => (
                <button
                  key={n.label}
                  type="button"
                  className={`nav-link ${n.active ? 'active' : ''}`}
                  onClick={n.onClick}
                >
                  {n.label}
                </button>
              ))}
              <a className="nav-link nav-external" href={config.blogUrl} target="_blank" rel="noopener">
                白玖博客
              </a>
            </nav>

            <div className="header-actions">
              <button
                type="button"
                className="header-tool-btn"
                onClick={handleRandomVisit}
                title="随机抽一张馆藏老图"
                aria-label="随机逛展"
              >
                <Shuffle size={16} />
                <span className="tool-label">随缘看图</span>
              </button>

              <button
                type="button"
                className="header-tool-btn"
                onClick={() => setSearchOpen(true)}
                aria-label="馆藏检索"
                title="馆藏检索 (Ctrl+K)"
              >
                <Search size={16} />
                <span className="tool-label">检索</span>
              </button>

              <button
                type="button"
                className="header-icon-btn"
                onClick={toggleTheme}
                aria-label={theme === 'light' ? '切换为玄墨夜展模式' : '切换为宣纸亮色模式'}
                title={theme === 'light' ? '玄墨夜展' : '宣纸亮色'}
              >
                {theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}
              </button>

              <ViewModeDrawer
                config={config}
                curatorAuthed={curatorAuthed}
                curatorEmail={curatorEmail}
                isLocalDev={isLocalDev}
                viewMode={viewMode}
                ghToken={ghToken}
                ghUser={ghUser}
                onChangeViewMode={handleChangeViewMode}
                onGhTokenUpdated={(tok, u) => {
                  setGhToken(tok);
                  setGhUser(u);
                }}
                onOpenCurate={() => navigate('/curate')}
              />

              <button
                type="button"
                className="header-icon-btn mobile-menu-btn"
                onClick={() => setMobileOpen((o) => !o)}
                aria-label="展开导航"
              >
                {mobileOpen ? <X size={18} /> : <Menu size={18} />}
              </button>
            </div>
          </div>

          {mobileOpen && (
            <div className="mobile-drawer">
              {navItems.map((n) => (
                <button
                  key={n.label}
                  type="button"
                  className={`mobile-nav-link ${n.active ? 'active' : ''}`}
                  onClick={n.onClick}
                >
                  {n.label}
                </button>
              ))}
            <a className="mobile-nav-link" href={config.blogUrl} target="_blank" rel="noopener">
              返回白玖博客
            </a>
          </div>
        )}
      </header>

      {/* B 站同款游客视角预览提示条（仅馆长主动切到游客视角时可见） */}
      {curatorAuthed && viewMode === 'visitor' && (
        <div className="visitor-preview-banner" role="status">
          <div className="container visitor-preview-inner">
            <span>
              <Eye size={14} />
              <span>当前正以「游客视角」预览博物馆（馆长调试工具与策展台入口已隐藏）</span>
            </span>
            <button
              type="button"
              className="visitor-preview-exit"
              onClick={() => handleChangeViewMode('curator')}
            >
              返回馆长视角
            </button>
          </div>
        </div>
      )}

      <div className="page-body">
        {route.page === 'home' && (
          <HomePage
            config={config}
            months={months}
            events={events}
            searchIndex={searchIndex}
            hotwords={hotwords}
            onEnterTimeline={(ym) => {
              const target = ym || months[months.length - 1]?.key || '';
              setActiveYm(target);
              handleChangeTimelineState({ scope: target, eventFilter: 'all', onlySeries: false, page: 1 });
              navigate(`/timeline/${target}`);
            }}
            onOpenEvents={(eid) => navigate(eid ? `/events/${eid}` : '/events')}
            onPickEntry={(entry) => openExhibitById(entry.id, null)}
            onRandomVisit={handleRandomVisit}
            onSearchWord={handleSearchWord}
            onHotwordsUpdated={(next) => setHotwords(next)}
          />
        )}

        {route.page === 'timeline' && (
          <TimelinePage
            config={config}
            months={months}
            activeYm={activeYm}
            items={monthCache[activeYm] || []}
            loading={monthLoading && !monthCache[activeYm]}
            seriesList={seriesList}
            events={events}
            filterState={timelineState}
            onChangeFilterState={handleChangeTimelineState}
            monthCache={monthCache}
            onCacheMonth={handleCacheMonth}
            onSelectMonth={(ym) => {
              setActiveYm(ym);
              navigate(`/timeline/${ym}`);
            }}
            onOpenExhibit={(item, ctx) => openExhibitById(item.id, ctx ?? null)}
            onOpenEvent={(eid) => navigate(`/events/${eid}`)}
            isCuratorMode={isCuratorMode}
            mergeAnchorId={route.mergeAnchorId || null}
            onCancelMerge={(anchorId) => {
              if (anchorId) {
                navigate(`/exhibit/${encodeURIComponent(anchorId)}`);
              } else {
                const cleanHash = `#/timeline/${activeYm}`;
                window.history.replaceState(null, '', cleanHash);
                setRoute({ page: 'timeline', ym: activeYm });
              }
            }}
            onCommitMergeSeries={handleCommitMergeSeries}
          />
        )}

        {route.page === 'events' && (
          <Suspense fallback={<main className="container hall-main"><div className="hall-loading">正在开启专题展厅…</div></main>}>
            <EventsPage
              config={config}
              events={events}
              months={months}
              seriesList={seriesList}
              searchIndex={searchIndex}
              activeEventId={route.eventId || null}
              onSelectEvent={(eid) => navigate(eid ? `/events/${eid}` : '/events')}
              onOpenExhibit={(item, ctx) => openExhibitById(item.id, ctx ?? null)}
              onGoCurate={() => navigate('/curate')}
            />
          </Suspense>
        )}

        {route.page === 'exhibit' && (
          <ExhibitPage
            exhibitId={route.id}
            searchEntry={searchById.get(route.id) || null}
            searchIndexMap={searchById}
            browseContext={browseContext}
            config={config}
            events={events}
            months={months}
            seriesList={seriesList}
            monthCache={monthCache}
            onCacheMonth={handleCacheMonth}
            theme={theme}
            onBack={handleBackFromExhibit}
            onOpenMonth={(ym) => {
              setActiveYm(ym);
              handleChangeTimelineState({ scope: ym, eventFilter: 'all', onlySeries: false, page: 1 });
              navigate(`/timeline/${ym}`);
            }}
            onOpenEvent={(eid) => navigate(`/events/${eid}`)}
            onOpenExhibitId={replaceExhibitById}
            onRandomNext={() => {
              if (searchIndex.length === 0) return;
              const pick = searchIndex[Math.floor(Math.random() * searchIndex.length)];
              replaceExhibitById(pick.id);
            }}
            onUpdateHomepageConfig={handleUpdateHomepageConfig}
            isCuratorMode={isCuratorMode}
            onSaveExhibitEdit={handleSaveExhibitEdit}
            onDeleteExhibit={handleDeleteExhibit}
            onCreateEvent={handleCreateQuickEvent}
            onSearchWord={handleSearchWord}
            onStartMergeSeries={(item) => {
              setActiveYm(item.ym);
              const nextHash = `#/timeline/${item.ym}?merge=${encodeURIComponent(item.id)}`;
              lastListHashRef.current = `/timeline/${item.ym}`;
              window.location.hash = nextHash;
            }}
          />
        )}

        {route.page === 'contribute' && (
          <Suspense fallback={<main className="container hall-main"><div className="hall-loading">正在开启馆外征集…</div></main>}>
            <ContributePage config={config} months={months} events={events} />
          </Suspense>
        )}

        {route.page === 'curate' && (
          <Suspense fallback={<main className="container hall-main"><div className="hall-loading">正在开启策展台…</div></main>}>
            <CuratePage
              config={config}
              months={months}
              events={events}
              seriesList={seriesList}
              searchIndex={searchIndex}
              onUpdateHomepageConfig={handleUpdateHomepageConfig}
              onCreateEvent={handleCreateQuickEvent}
              onUpdateEvent={handleUpdateEvent}
              onDataUpdated={(next) => {
                if (next.months) setMonths(next.months);
                if (next.events) setEvents(next.events);
                if (next.series) setSeriesList(next.series);
                if (next.ym && next.items) {
                  primeMonthCache(next.ym, next.items);
                  setMonthCache((prev) => ({ ...prev, [next.ym!]: next.items! }));
                }
              }}
            />
          </Suspense>
        )}
      </div>

      {!isExhibitView && (
        <footer className="site-footer">
          <div className="container footer-inner">
            <div className="footer-brand">
              <SealStamp text="藏" size={24} variant="outline" />
              <span>弔图博物馆 · 由 {config.curator} 维护典藏</span>
            </div>
            <div className="footer-links">
              <button type="button" className="footer-link-btn" onClick={() => navigate('/timeline/' + activeYm)}>
                基本陈列
              </button>
              <button type="button" className="footer-link-btn" onClick={() => navigate('/events')}>
                专题展厅
              </button>
              <a href={config.blogUrl} target="_blank" rel="noopener">
                白玖博客
              </a>
              <a href={`https://github.com/${config.repoOwner}/${config.repoName}`} target="_blank" rel="noopener">
                GitHub 仓库
              </a>
            </div>
          </div>
        </footer>
      )}

      <SearchModal
        open={searchOpen}
        initialQuery={searchSeed}
        onClose={() => {
          setSearchOpen(false);
          setSearchSeed('');
        }}
        searchIndex={searchIndex}
        events={events}
        config={config}
        onPickExhibit={(entry) => openExhibitById(entry.id, null)}
        onPickEvent={(eid) => navigate(`/events/${eid}`)}
      />

      {saveQueueStatus.state !== 'idle' && (
        <div className={`save-queue-toast is-${saveQueueStatus.state}`} role="status" aria-live="polite">
          <span className="save-queue-dot" />
          <span>{saveQueueStatus.message}</span>
          {saveQueueStatus.state === 'pending' && (
            <button
              type="button"
              className="save-queue-flush-btn"
              onClick={() => void flushSaveQueue()}
            >
              立即提交
            </button>
          )}
          {saveQueueStatus.state === 'error' && (
            <button type="button" onClick={() => void flushSaveQueue()}>
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default App;
