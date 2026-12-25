import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Menu, Moon, Search, Shuffle, Sun, X } from 'lucide-react';
import type {
  ExhibitItem,
  ExhibitSeries,
  HistoricalEvent,
  HotwordsData,
  MonthMeta,
  MuseumConfig,
  SearchEntry,
  ThemeMode,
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
import { TimelinePage } from './pages/TimelinePage';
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
  | { page: 'timeline'; ym?: string }
  | { page: 'events'; eventId?: string }
  | { page: 'exhibit'; id: string }
  | { page: 'contribute' }
  | { page: 'curate' };

function parseHash(): Route {
  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  if (!hash) return { page: 'home' };
  const parts = hash.split('/').filter(Boolean);
  if (parts[0] === 'timeline') return { page: 'timeline', ym: parts[1] };
  if (parts[0] === 'events') return { page: 'events', eventId: parts[1] };
  if (parts[0] === 'exhibit' && parts[1]) return { page: 'exhibit', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'contribute') return { page: 'contribute' };
  if (parts[0] === 'curate') return { page: 'curate' };
  return { page: 'home' };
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
  const [monthCache, setMonthCache] = useState<Record<string, ExhibitItem[]>>({});
  const [monthLoading, setMonthLoading] = useState(false);

  // 后台防抖合并保存队列（0ms 立即更新界面，切下一张继续改不卡顿，多张合并成 1 次原子 Commit！）
  const [saveQueueStatus, setSaveQueueStatus] = useState<{
    state: 'idle' | 'pending' | 'syncing' | 'ok' | 'error';
    count: number;
    message: string;
  }>({ state: 'idle', count: 0, message: '' });
  const pendingSaveRef = React.useRef<{
    itemsByYm: Map<string, ExhibitItem[]>;
    catalogNos: Set<string>;
    events: HistoricalEvent[] | null;
    searchIndex: SearchEntry[] | null;
    timer: number | null;
    running: boolean;
  }>({
    itemsByYm: new Map(),
    catalogNos: new Set(),
    events: null,
    searchIndex: null,
    timer: null,
    running: false,
  });
  const okHideTimerRef = React.useRef<number | null>(null);

  const flushSaveQueue = useCallback(async () => {
    const q = pendingSaveRef.current;
    if (q.running) return;
    if (q.itemsByYm.size === 0 && !q.events && !q.searchIndex) {
      setSaveQueueStatus({ state: 'idle', count: 0, message: '' });
      return;
    }
    if (q.timer) {
      window.clearTimeout(q.timer);
      q.timer = null;
    }

    const batchItems = new Map(q.itemsByYm);
    const batchCats = Array.from(q.catalogNos);
    const batchEvents = q.events;
    const batchIndex = q.searchIndex;
    q.itemsByYm.clear();
    q.catalogNos.clear();
    q.events = null;
    q.searchIndex = null;
    q.running = true;

    const label = batchCats.length === 1 ? batchCats[0] : `${batchCats.length} 张展品`;
    setSaveQueueStatus({ state: 'syncing', count: batchCats.length, message: `后台同步 ${label} 中…` });

    try {
      if (isLocalDev) {
        for (const [ym, items] of batchItems.entries()) {
          const r1 = await fetch('/__curate/save-month', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ym, items }),
          });
          if (!r1.ok) throw new Error(await r1.text());
        }
        if (batchEvents) {
          const r2 = await fetch('/__curate/save-meta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ events: batchEvents }),
          });
          if (!r2.ok) throw new Error(await r2.text());
        }
      } else {
        const token = getSavedGhToken();
        if (!config || !token) {
          throw new Error('未连接 GitHub 令牌（当前仅浏览器生效）');
        }
        const files: { path: string; content: string }[] = [];
        for (const [ym, items] of batchItems.entries()) {
          files.push({ path: `public/data/items/${ym}.json`, content: JSON.stringify(items, null, 2) });
        }
        if (batchEvents) {
          files.push({ path: 'public/data/events.json', content: JSON.stringify(batchEvents, null, 2) });
        }
        if (batchIndex) {
          files.push({ path: 'public/data/search-index.json', content: JSON.stringify(batchIndex) });
        }
        await commitFilesAtomicToGitHub(
          token,
          config,
          files,
          `curate(${label}): batch save edits, tags, and keywords`
        );
      }

      q.running = false;
      // 如果同步期间又有新改动进来，继续冲刷下一批
      if (q.itemsByYm.size > 0 || q.events || q.searchIndex) {
        void flushSaveQueue();
        return;
      }
      setSaveQueueStatus({
        state: 'ok',
        count: 0,
        message: isLocalDev ? `已保存 ${label} 至本地 ✓` : `已原子提交 ${label} 至 GitHub ✓`,
      });
      if (okHideTimerRef.current) window.clearTimeout(okHideTimerRef.current);
      okHideTimerRef.current = window.setTimeout(() => {
        setSaveQueueStatus((prev) => (prev.state === 'ok' ? { state: 'idle', count: 0, message: '' } : prev));
      }, 3200);
    } catch (err: any) {
      // 失败回填队列，允许用户一键重试不丢任何改动！
      for (const [ym, items] of batchItems.entries()) {
        if (!q.itemsByYm.has(ym)) q.itemsByYm.set(ym, items);
      }
      for (const c of batchCats) q.catalogNos.add(c);
      if (batchEvents && !q.events) q.events = batchEvents;
      if (batchIndex && !q.searchIndex) q.searchIndex = batchIndex;
      q.running = false;
      setSaveQueueStatus({
        state: 'error',
        count: q.catalogNos.size || batchCats.length,
        message: `同步失败：${err?.message || err}`,
      });
    }
  }, [config, isLocalDev]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const q = pendingSaveRef.current;
      if (q.running || q.itemsByYm.size > 0 || q.events || q.searchIndex) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    loadBootstrapData()
      .then((data) => {
        const mergedCfg = applyCurationOverride(data.config, loadLocalCurationOverride());
        setConfig(mergedCfg);
        setHotwords(data.hotwords);
        setMonths(data.months);
        setEvents(data.events);
        setSeriesList(data.series);
        setSearchIndex(data.searchIndex);
        const initialYm = data.months[data.months.length - 1]?.key || '';
        setActiveYm((prev) => prev || initialYm);
      })
      .catch((err) => setLoadError(String(err?.message || err)));
  }, []);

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

      const hasToken = Boolean(getSavedGhToken());
      if (!isLocalDev && (!config || !hasToken)) {
        return {
          persisted: 'browser',
          message: '已在当前浏览器即时生效（如需永久写回仓库，请在右上角视角抽屉配置 GitHub 令牌）',
        };
      }

      // 放入后台防抖合并队列：1.2s 内连续编辑多张会自动合成 1 次原子 Commit！
      const q = pendingSaveRef.current;
      q.itemsByYm.set(ym, nextItems);
      q.catalogNos.add(target.catalogNo);
      q.events = nextEvents;
      q.searchIndex = nextSearchIndex;
      if (q.timer) window.clearTimeout(q.timer);
      if (okHideTimerRef.current) window.clearTimeout(okHideTimerRef.current);
      setSaveQueueStatus({
        state: q.running ? 'syncing' : 'pending',
        count: q.catalogNos.size,
        message: `待后台同步 ${q.catalogNos.size} 张（可继续修改下一张）`,
      });
      q.timer = window.setTimeout(() => {
        q.timer = null;
        void flushSaveQueue();
      }, 1200);

      return {
        persisted: isLocalDev ? 'local' : 'github',
        message: '已加入后台保存队列，可立即切换下一张继续编辑！',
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

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setRoute(next);
      if (next.page === 'timeline' && next.ym) {
        setActiveYm(next.ym);
      }
      setMobileOpen(false);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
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

  const openExhibitById = useCallback((id: string) => {
    const currentHash = window.location.hash.replace(/^#/, '');
    if (currentHash && !currentHash.startsWith('/exhibit/')) {
      lastListHashRef.current = currentHash;
    }
    navigate(`/exhibit/${encodeURIComponent(id)}`);
  }, [navigate]);

  // 详情页内左右滑动/切换上下张时，用 replaceState 替换 URL，绝不污染 history 栈！
  const replaceExhibitById = useCallback((id: string) => {
    const nextHash = `#/exhibit/${encodeURIComponent(id)}`;
    window.history.replaceState(null, '', nextHash);
    setRoute({ page: 'exhibit', id });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleBackFromExhibit = useCallback((fallbackYm?: string) => {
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
  }, [activeYm, months, navigate]);

  // 按需加载月份展品（复用模块级单例缓存，切月零重复请求）
  useEffect(() => {
    if (!activeYm || monthCache[activeYm]) return;
    const hit = getCachedMonthItems(activeYm);
    if (hit) {
      setMonthCache((prev) => (prev[activeYm] ? prev : { ...prev, [activeYm]: hit }));
      return;
    }
    let cancelled = false;
    setMonthLoading(true);
    loadMonthItems(activeYm)
      .then((list) => {
        if (!cancelled) {
          setMonthCache((prev) => ({ ...prev, [activeYm]: list }));
        }
      })
      .finally(() => {
        if (!cancelled) setMonthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeYm, monthCache]);

  const handleCacheMonth = useCallback((ym: string, items: ExhibitItem[]) => {
    primeMonthCache(ym, items);
    setMonthCache((prev) => (prev[ym] ? prev : { ...prev, [ym]: items }));
  }, []);

  const handleRandomVisit = useCallback(() => {
    if (searchIndex.length === 0) return;
    const pick = searchIndex[Math.floor(Math.random() * searchIndex.length)];
    openExhibitById(pick.id);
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
              navigate(`/timeline/${target}`);
            }}
            onOpenEvents={(eid) => navigate(eid ? `/events/${eid}` : '/events')}
            onPickEntry={(entry) => openExhibitById(entry.id)}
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
            onSelectMonth={(ym) => {
              setActiveYm(ym);
              navigate(`/timeline/${ym}`);
            }}
            onOpenExhibit={(item) => openExhibitById(item.id)}
            onOpenEvent={(eid) => navigate(`/events/${eid}`)}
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
              onOpenExhibit={(item) => openExhibitById(item.id)}
              onGoCurate={() => navigate('/curate')}
            />
          </Suspense>
        )}

        {route.page === 'exhibit' && (
          <ExhibitPage
            exhibitId={route.id}
            searchEntry={searchById.get(route.id) || null}
            config={config}
            events={events}
            seriesList={seriesList}
            monthCache={monthCache}
            onCacheMonth={handleCacheMonth}
            theme={theme}
            onBack={handleBackFromExhibit}
            onOpenMonth={(ym) => {
              setActiveYm(ym);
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
        onPickExhibit={(entry) => openExhibitById(entry.id)}
        onPickEvent={(eid) => navigate(`/events/${eid}`)}
      />

      {saveQueueStatus.state !== 'idle' && (
        <div className={`save-queue-toast is-${saveQueueStatus.state}`} role="status" aria-live="polite">
          <span className="save-queue-dot" />
          <span>{saveQueueStatus.message}</span>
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
