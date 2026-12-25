import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Layers,
  Maximize2,
  RotateCcw,
  Trash2,
  Unlink2,
  X,
} from 'lucide-react';
import type {
  BrowseContext,
  ExhibitItem,
  ExhibitSeries,
  HistoricalEvent,
  MonthMeta,
  MuseumConfig,
  TimelineFilterState,
} from '../types';
import { getDisplayTitle, groupIntoUnits, loadMonthsProgressive, prefetchMonthItems, resolveAssetUrl } from '../lib/data';
import { SeriesExhibitCard, SingleExhibitCard } from '../components/GalleryCard';
import { SealStamp } from '../components/MuseumIcons';

const PAGE_SIZE = 30;

export interface MergeSeriesPayload {
  ym: string;
  anchorId: string;
  existingSeriesId: string | null;
  orderedIds: string[];
  title: string;
  caption: string;
}

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  activeYm: string;
  items: ExhibitItem[];
  loading: boolean;
  seriesList: ExhibitSeries[];
  events: HistoricalEvent[];
  onSelectMonth: (ym: string) => void;
  onOpenExhibit: (item: ExhibitItem, ctx?: BrowseContext) => void;
  onOpenEvent: (eventId: string) => void;
  filterState: TimelineFilterState;
  onChangeFilterState: (patch: Partial<TimelineFilterState>) => void;
  monthCache: Record<string, ExhibitItem[]>;
  onCacheMonth: (ym: string, items: ExhibitItem[]) => void;
  isCuratorMode?: boolean;
  mergeAnchorId?: string | null;
  onCancelMerge?: (anchorId?: string) => void;
  onCommitMergeSeries?: (
    payload: MergeSeriesPayload
  ) => Promise<{
    persisted: 'local' | 'github' | 'browser';
    message: string;
    seriesId: string | null;
    dissolved: boolean;
  }>;
}

function buildPageNumbers(current: number, total: number): (number | 'ellipsis-l' | 'ellipsis-r')[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | 'ellipsis-l' | 'ellipsis-r')[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push('ellipsis-l');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push('ellipsis-r');
  pages.push(total);
  return pages;
}

const PaginationBar: React.FC<{
  current: number;
  totalPages: number;
  totalCount: number;
  unitLabel: string;
  compact?: boolean;
  onChange: (page: number) => void;
}> = ({ current, totalPages, totalCount, unitLabel, compact = false, onChange }) => {
  const [jumpDraft, setJumpDraft] = useState('');

  if (totalPages <= 1 && !compact) {
    return totalCount > 0 ? (
      <div className="hall-pagination-summary tabular">
        共 {totalCount} {unitLabel}（当前已全部展示）
      </div>
    ) : null;
  }

  const pageTokens = buildPageNumbers(current, totalPages);
  const startNo = (current - 1) * PAGE_SIZE + 1;
  const endNo = Math.min(totalCount, current * PAGE_SIZE);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(jumpDraft.trim(), 10);
    if (!Number.isFinite(n)) return;
    const clamped = Math.min(totalPages, Math.max(1, n));
    onChange(clamped);
    setJumpDraft('');
  };

  return (
    <nav
      className={`hall-pagination ${compact ? 'is-compact' : ''}`}
      aria-label="展厅分页"
    >
      <div className="hall-pagination-info tabular">
        第 <strong>{current}</strong> / {totalPages} 页 · {startNo}–{endNo} / {totalCount} {unitLabel}
      </div>
      {totalPages > 1 && (
        <div className="hall-pagination-controls">
          <button
            type="button"
            className="page-btn page-nav-btn"
            disabled={current <= 1}
            onClick={() => onChange(current - 1)}
            aria-label="上一页"
          >
            <ChevronLeft size={15} />
            <span>上一页</span>
          </button>

          <div className="page-num-list">
            {pageTokens.map((tok, i) =>
              typeof tok === 'number' ? (
                <button
                  key={tok}
                  type="button"
                  className={`page-btn tabular ${tok === current ? 'active' : ''}`}
                  aria-current={tok === current ? 'page' : undefined}
                  onClick={() => onChange(tok)}
                >
                  {tok}
                </button>
              ) : (
                <span key={`${tok}-${i}`} className="page-ellipsis" aria-hidden="true">
                  …
                </span>
              )
            )}
          </div>

          <button
            type="button"
            className="page-btn page-nav-btn"
            disabled={current >= totalPages}
            onClick={() => onChange(current + 1)}
            aria-label="下一页"
          >
            <span>下一页</span>
            <ChevronRight size={15} />
          </button>

          {!compact && (
            <form className="page-jump-form" onSubmit={handleJump}>
              <input
                type="number"
                min={1}
                max={totalPages}
                value={jumpDraft}
                onChange={(e) => setJumpDraft(e.target.value)}
                placeholder="页码"
                aria-label="跳转页码"
              />
              <button type="submit" className="page-btn">
                跳转
              </button>
            </form>
          )}
        </div>
      )}
    </nav>
  );
};

export const TimelinePage: React.FC<Props> = ({
  config,
  months,
  activeYm,
  items,
  loading,
  seriesList,
  events,
  onSelectMonth,
  onOpenExhibit,
  onOpenEvent,
  filterState,
  onChangeFilterState,
  monthCache,
  onCacheMonth,
  isCuratorMode = false,
  mergeAnchorId = null,
  onCancelMerge,
  onCommitMergeSeries,
}) => {
  const isMergeMode = Boolean(isCuratorMode && mergeAnchorId);

  // 合并模式本地使用独立 asc 排序以便按连续保存时间挑选；常规浏览完整持久化在 App 的 filterState 中！
  const [mergeSortOrder, setMergeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [mergePage, setMergePage] = useState(1);

  const sortOrder = isMergeMode ? mergeSortOrder : filterState.sortOrder;
  const eventFilter = isMergeMode ? 'all' : filterState.eventFilter;
  const onlySeries = isMergeMode ? false : filterState.onlySeries;
  const currentPage = isMergeMode ? mergePage : filterState.page;

  const setSortOrder = (next: 'asc' | 'desc' | ((prev: 'asc' | 'desc') => 'asc' | 'desc')) => {
    const val = typeof next === 'function' ? next(sortOrder) : next;
    if (isMergeMode) {
      setMergeSortOrder(val);
    } else {
      onChangeFilterState({ sortOrder: val, page: 1 });
    }
  };
  const setEventFilter = (next: string | ((prev: string) => string)) => {
    const val = typeof next === 'function' ? next(eventFilter) : next;
    onChangeFilterState({ eventFilter: val, page: 1 });
  };
  const setOnlySeries = (val: boolean) => onChangeFilterState({ onlySeries: val, page: 1 });
  const setCurrentPage = (val: number) => {
    if (isMergeMode) {
      setMergePage(val);
    } else {
      onChangeFilterState({ page: val });
    }
  };

  // 支持选择「全年」范围（scope 形如 '2026'）
  const isYearScope = !isMergeMode && /^\d{4}$/.test(activeYm);
  const [yearItems, setYearItems] = useState<ExhibitItem[]>([]);
  const [yearLoading, setYearLoading] = useState(false);
  const [yearProgress, setYearProgress] = useState('');

  // 合并组图状态（跨页保留已选图片与顺序！）
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [orderMode, setOrderMode] = useState<'time' | 'pick'>('time');
  const [seriesTitle, setSeriesTitle] = useState('');
  const [seriesCaption, setSeriesCaption] = useState('');
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeFeedback, setMergeFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
    openExhibitId?: string;
  } | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [existingSeriesId, setExistingSeriesId] = useState<string | null>(null);

  const initMergeKeyRef = useRef<string>('');
  const didCenterAnchorRef = useRef<string>('');
  const gridTopRef = useRef<HTMLDivElement>(null);

  const eventsById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const seriesById = useMemo(() => new Map(seriesList.map((s) => [s.id, s])), [seriesList]);

  const years = useMemo(() => Array.from(new Set(months.map((m) => m.year))).sort((a, b) => a - b), [months]);
  const activeYear = isYearScope
    ? Number(activeYm)
    : months.find((m) => m.key === activeYm)?.year || years[years.length - 1] || years[0];
  const activeMonth = useMemo(
    () => (isYearScope ? null : months.find((m) => m.key === activeYm) || months[months.length - 1] || null),
    [isYearScope, months, activeYm]
  );
  const activeYearRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeYearRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [activeYear]);

  // 全年模式：限流渐进加载当年所有月份并写入共享缓存
  useEffect(() => {
    if (!isYearScope) {
      setYearItems([]);
      setYearLoading(false);
      setYearProgress('');
      return;
    }
    const targetYear = Number(activeYm);
    const yms = months
      .filter((m) => m.year === targetYear)
      .map((m) => m.key)
      .sort()
      .reverse();
    if (yms.length === 0) {
      setYearItems([]);
      setYearLoading(false);
      setYearProgress('');
      return;
    }
    let cancelled = false;
    // 先从已缓存的月份瞬间组装首屏
    const preloaded: ExhibitItem[] = [];
    for (const ym of yms) {
      if (monthCache[ym]) preloaded.push(...monthCache[ym]);
    }
    if (preloaded.length > 0) {
      setYearItems(preloaded);
      setYearLoading(false);
    } else {
      setYearLoading(true);
    }
    setYearProgress(`正在调阅 0 / ${yms.length} 个月…`);

    void loadMonthsProgressive(
      yms,
      6,
      (chunks, done, total) => {
        if (cancelled) return;
        const flat = chunks.flat();
        // 回填共享月份缓存
        for (const chunk of chunks) {
          const ym = chunk[0]?.ym;
          if (ym && !monthCache[ym]) onCacheMonth(ym, chunk);
        }
        setYearItems(flat);
        if (done > 0) setYearLoading(false);
        setYearProgress(done < total ? `已载入 ${done} / ${total} 个月…` : '');
      },
      () => cancelled
    ).finally(() => {
      if (!cancelled) {
        setYearLoading(false);
        setYearProgress('');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isYearScope, activeYm, months]);

  // 单月模式：静默预加载相邻上下月 JSON
  useEffect(() => {
    if (isYearScope || !activeMonth) return;
    const idx = months.findIndex((m) => m.key === activeMonth.key);
    const t = window.setTimeout(() => {
      if (idx > 0) prefetchMonthItems(months[idx - 1].key);
      if (idx >= 0 && idx < months.length - 1) prefetchMonthItems(months[idx + 1].key);
    }, 350);
    return () => window.clearTimeout(t);
  }, [isYearScope, activeMonth, months]);

  const effectiveItems = isYearScope ? yearItems : items;
  const effectiveLoading = isYearScope ? yearLoading && yearItems.length === 0 : loading;

  const orderedFlatItems = useMemo(
    () =>
      [...effectiveItems].sort((a, b) => {
        const ymCmp = a.ym.localeCompare(b.ym);
        if (ymCmp !== 0) return sortOrder === 'asc' ? ymCmp : -ymCmp;
        return sortOrder === 'asc' ? a.order - b.order : b.order - a.order;
      }),
    [effectiveItems, sortOrder]
  );
  const itemById = useMemo(() => new Map(effectiveItems.map((x) => [x.id, x])), [effectiveItems]);
  const flatIdxById = useMemo(() => {
    const m = new Map<string, number>();
    orderedFlatItems.forEach((it, idx) => m.set(it.id, idx));
    return m;
  }, [orderedFlatItems]);

  // 进入合并组图模式时，初始化锚点 / 原组图成员、清空干扰筛选并自动跳到锚点所在页
  useEffect(() => {
    if (!isMergeMode || !mergeAnchorId) {
      initMergeKeyRef.current = '';
      didCenterAnchorRef.current = '';
      return;
    }
    if (items.length === 0) return;

    const anchor = items.find((x) => x.id === mergeAnchorId);
    if (!anchor) return;

    const key = `${activeYm}:${mergeAnchorId}`;
    if (initMergeKeyRef.current !== key) {
      initMergeKeyRef.current = key;
      didCenterAnchorRef.current = '';
      setEventFilter('all');
      setOnlySeries(false);
      setSortOrder('asc');
      setMergeFeedback(null);
      setPreviewId(null);

      if (anchor.seriesId) {
        const sr = seriesById.get(anchor.seriesId) || null;
        const members = items
          .filter((x) => x.seriesId === anchor.seriesId)
          .sort((a, b) => (a.seriesOrder ?? a.order) - (b.seriesOrder ?? b.order));
        setExistingSeriesId(anchor.seriesId);
        setPickedIds(members.map((x) => x.id));
        setSeriesTitle(sr?.title || '');
        setSeriesCaption(sr?.caption || '');
        setOrderMode('pick');
      } else {
        setExistingSeriesId(null);
        setPickedIds([anchor.id]);
        setSeriesTitle('');
        setSeriesCaption('');
        setOrderMode('time');
      }

      // 计算锚点在升序一览中的页码并立刻翻过去
      const ascList = [...items].sort((a, b) => a.order - b.order);
      const anchorIdx = ascList.findIndex((x) => x.id === mergeAnchorId);
      setLastClickedIdx(anchorIdx >= 0 ? anchorIdx : null);
      if (anchorIdx >= 0) {
        setCurrentPage(Math.floor(anchorIdx / PAGE_SIZE) + 1);
      }
    }
  }, [isMergeMode, mergeAnchorId, activeYm, items, seriesById]);

  const scrollToMergeAnchor = (behavior: ScrollBehavior = 'smooth') => {
    if (!mergeAnchorId) return;
    const ascList = orderedFlatItems;
    const idx = ascList.findIndex((x) => x.id === mergeAnchorId);
    if (idx < 0) return;
    const targetPage = Math.floor(idx / PAGE_SIZE) + 1;
    if (currentPage !== targetPage) {
      setCurrentPage(targetPage);
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-merge-id="${mergeAnchorId}"]`);
        if (el) {
          el.scrollIntoView({ behavior, block: 'center' });
        }
      });
    });
  };

  // 初次进入合并模式且锚点渲染进 DOM 后，立即将其居中到视口中央
  useEffect(() => {
    if (!isMergeMode || !mergeAnchorId || items.length === 0) return;
    const key = `${activeYm}:${mergeAnchorId}`;
    if (didCenterAnchorRef.current === key) return;
    const el = document.querySelector(`[data-merge-id="${mergeAnchorId}"]`);
    if (el) {
      didCenterAnchorRef.current = key;
      window.requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center' });
      });
    }
  }, [isMergeMode, mergeAnchorId, activeYm, items, currentPage]);

  const monthsInYear = useMemo(() => {
    const list = months.filter((m) => m.year === activeYear);
    return sortOrder === 'desc' ? [...list].reverse() : list;
  }, [months, activeYear, sortOrder]);
  const yearTotalCount = useMemo(() => monthsInYear.reduce((s, m) => s + m.count, 0), [monthsInYear]);
  const yearAnimCount = useMemo(() => monthsInYear.reduce((s, m) => s + m.animatedCount, 0), [monthsInYear]);

  // 该月/全年关联到的高频专题关键词（按件数倒序）
  const monthEvents = useMemo(() => {
    const idCount = new Map<string, number>();
    for (const it of effectiveItems) {
      for (const eid of it.eventIds || []) {
        idCount.set(eid, (idCount.get(eid) || 0) + 1);
      }
    }
    return Array.from(idCount.entries())
      .map(([eid, count]) => {
        const ev = eventsById.get(eid);
        return ev ? { ev, count } : null;
      })
      .filter((x): x is { ev: HistoricalEvent; count: number } => Boolean(x))
      .sort((a, b) => b.count - a.count);
  }, [effectiveItems, eventsById]);

  const annotatedCount = useMemo(
    () => effectiveItems.filter((it) => it.caption?.trim() || it.title?.trim()).length,
    [effectiveItems]
  );

  const filteredItems = useMemo(() => {
    if (eventFilter === 'all') return effectiveItems;
    if (eventFilter === 'annotated') return effectiveItems.filter((it) => it.caption?.trim() || it.title?.trim());
    return effectiveItems.filter((it) => (it.eventIds || []).includes(eventFilter));
  }, [effectiveItems, eventFilter]);

  const units = useMemo(() => {
    const grouped = groupIntoUnits(filteredItems, seriesList, sortOrder);
    return onlySeries ? grouped.filter((u) => u.kind === 'series') : grouped;
  }, [filteredItems, seriesList, sortOrder, onlySeries]);

  // 严格按当前展厅/筛选排序生成的详情页翻页队列（不混入不在当前展厅里的图片）
  const contextItemIds = useMemo(() => {
    const ids: string[] = [];
    for (const u of units) {
      if (u.kind === 'series') {
        for (const it of u.items) ids.push(it.id);
      } else {
        ids.push(u.item.id);
      }
    }
    return ids;
  }, [units]);

  const buildBrowseCtx = (): BrowseContext => {
    const baseLabel = isYearScope
      ? `${activeYear} 全年`
      : activeMonth
        ? activeMonth.label
        : activeYm;
    let suffix = '';
    if (eventFilter === 'annotated') suffix = ' · 已注记';
    else if (eventFilter !== 'all') {
      const ev = eventsById.get(eventFilter);
      if (ev) suffix = ` · ${ev.title}`;
    }
    if (onlySeries) suffix += ' · 仅系列';
    return {
      source: isYearScope ? 'year' : 'timeline',
      label: `${baseLabel}${suffix}`,
      itemIds: contextItemIds,
      returnHash: `/timeline/${activeYm}`,
      strict: eventFilter !== 'all' || onlySeries,
      sortOrder,
    };
  };

  const seriesCount = useMemo(
    () => groupIntoUnits(effectiveItems, seriesList, 'asc').filter((u) => u.kind === 'series').length,
    [effectiveItems, seriesList]
  );

  // 分页计算（正常模式按 units 分页；合并模式按单张展平列表分页）
  const totalListCount = isMergeMode ? orderedFlatItems.length : units.length;
  const totalPages = Math.max(1, Math.ceil(totalListCount / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);

  useEffect(() => {
    if (currentPage !== safePage) setCurrentPage(safePage);
  }, [currentPage, safePage]);

  const pageUnits = useMemo(
    () => units.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [units, safePage]
  );
  const pageMergeItems = useMemo(
    () => orderedFlatItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [orderedFlatItems, safePage]
  );

  const handlePageChange = (page: number) => {
    const clamped = Math.min(totalPages, Math.max(1, page));
    setCurrentPage(clamped);
    window.requestAnimationFrame(() => {
      if (gridTopRef.current) {
        const y = gridTopRef.current.getBoundingClientRect().top + window.scrollY - 82;
        window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
      }
    });
  };

  // 合并组图最终有序列表
  const orderedSelectedIds = useMemo(() => {
    if (orderMode === 'pick') {
      return pickedIds.filter((id) => itemById.has(id));
    }
    return pickedIds
      .filter((id) => itemById.has(id))
      .sort((a, b) => (itemById.get(a)?.order ?? 0) - (itemById.get(b)?.order ?? 0));
  }, [pickedIds, orderMode, itemById]);

  const selectedOrderMap = useMemo(() => {
    const m = new Map<string, number>();
    orderedSelectedIds.forEach((id, i) => m.set(id, i + 1));
    return m;
  }, [orderedSelectedIds]);

  // 检测已选图片之间是否有未勾选的间隔图片（提供一键「连选区间」按钮）
  const hasSelectionGap = useMemo(() => {
    if (pickedIds.length < 2) return false;
    const idxs = pickedIds
      .map((id) => flatIdxById.get(id))
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    if (idxs.length < 2) return false;
    return idxs[idxs.length - 1] - idxs[0] + 1 > idxs.length;
  }, [pickedIds, flatIdxById]);

  const handleFillRange = () => {
    const idxs = pickedIds
      .map((id) => flatIdxById.get(id))
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    if (idxs.length < 2) return;
    const rangeIds = orderedFlatItems.slice(idxs[0], idxs[idxs.length - 1] + 1).map((x) => x.id);
    setPickedIds((prev) => {
      const merged = new Set(prev);
      for (const id of rangeIds) merged.add(id);
      return Array.from(merged);
    });
  };

  const handleTogglePick = (item: ExhibitItem, e?: React.MouseEvent) => {
    const clickedIdx = flatIdxById.get(item.id) ?? -1;
    // Shift + 点击：连选上一次点击与本次点击之间的全部图片
    if (e?.shiftKey && lastClickedIdx !== null && clickedIdx >= 0) {
      const start = Math.min(lastClickedIdx, clickedIdx);
      const end = Math.max(lastClickedIdx, clickedIdx);
      const rangeIds = orderedFlatItems.slice(start, end + 1).map((x) => x.id);
      setPickedIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
      setLastClickedIdx(clickedIdx);
      return;
    }

    setPickedIds((prev) =>
      prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]
    );
    if (clickedIdx >= 0) setLastClickedIdx(clickedIdx);
  };

  const handleExecuteMerge = async () => {
    if (!onCommitMergeSeries || !mergeAnchorId) return;
    if (!existingSeriesId && orderedSelectedIds.length < 2) {
      setMergeFeedback({ kind: 'err', text: '请至少选择 2 张图片后再合并为组图。' });
      return;
    }
    setMergeBusy(true);
    setMergeFeedback(null);
    try {
      const res = await onCommitMergeSeries({
        ym: activeYm,
        anchorId: mergeAnchorId,
        existingSeriesId,
        orderedIds: orderedSelectedIds,
        title: seriesTitle.trim(),
        caption: seriesCaption.trim(),
      });
      // 合并完成：立刻返回当时的图片详情页（0ms 队列已生效，详情页直接展示新组图！）
      const returnId = orderedSelectedIds.includes(mergeAnchorId)
        ? mergeAnchorId
        : orderedSelectedIds[0] || mergeAnchorId;
      onCancelMerge?.(returnId);
    } catch (err: any) {
      setMergeFeedback({ kind: 'err', text: `合并失败：${err?.message || err}` });
    } finally {
      setMergeBusy(false);
    }
  };

  const handleDissolveSeries = async () => {
    if (!onCommitMergeSeries || !mergeAnchorId || !existingSeriesId) return;
    setMergeBusy(true);
    setMergeFeedback(null);
    try {
      const res = await onCommitMergeSeries({
        ym: activeYm,
        anchorId: mergeAnchorId,
        existingSeriesId,
        orderedIds: [],
        title: '',
        caption: '',
      });
      void res;
      onCancelMerge?.(mergeAnchorId);
    } catch (err: any) {
      setMergeFeedback({ kind: 'err', text: `解散失败：${err?.message || err}` });
    } finally {
      setMergeBusy(false);
    }
  };

  // 大图快览弹层键盘导航
  const previewIdx = useMemo(
    () => (previewId ? orderedFlatItems.findIndex((x) => x.id === previewId) : -1),
    [previewId, orderedFlatItems]
  );
  const previewItem = previewIdx >= 0 ? orderedFlatItems[previewIdx] : null;

  useEffect(() => {
    if (!previewId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewId(null);
      if (e.key === 'ArrowLeft' && previewIdx > 0) {
        setPreviewId(orderedFlatItems[previewIdx - 1].id);
      }
      if (e.key === 'ArrowRight' && previewIdx >= 0 && previewIdx < orderedFlatItems.length - 1) {
        setPreviewId(orderedFlatItems[previewIdx + 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewId, previewIdx, orderedFlatItems]);

  const anchorItem = mergeAnchorId ? itemById.get(mergeAnchorId) || null : null;

  return (
    <main className={`container hall-main ${isMergeMode ? 'is-merge-mode' : ''}`}>
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text={String(activeYear || '').slice(2) || '史'} size={38} />
          <div>
            <h1>
              {isYearScope
                ? `${activeYear} 全年展厅`
                : activeMonth
                  ? `${activeMonth.label}展厅`
                  : '基本陈列'}
              {isMergeMode && <span className="merge-mode-pill">合并组图模式</span>}
            </h1>
            <p className="hall-subtitle">
              {isMergeMode
                ? `已以 ${anchorItem?.catalogNo || mergeAnchorId} 为中心展开一览视角，点选要合并的连续图片（跨页切换不会丢失已选）。`
                : isYearScope
                  ? `汇集 ${activeYear} 年全部 ${monthsInYear.length} 个月展馆${yearProgress ? ` · ${yearProgress}` : ' · 默认按最新时间倒序排列'}`
                  : activeMonth?.eraTitle
                    ? `${activeMonth.eraTitle} · ${activeMonth.eraSubtitle || '默认按最新时间倒序陈列'}`
                    : '按互联网保存时间顺序编目，默认优先展示最新藏品。'}
            </p>
          </div>
        </div>
        {(isYearScope || activeMonth) && (
          <div className="hall-summary-meta tabular">
            <span>{isYearScope ? `${effectiveItems.length} / ${yearTotalCount}` : items.length} 件展品</span>
            <span>{seriesCount} 组系列</span>
            <span>{isYearScope ? yearAnimCount : activeMonth?.animatedCount || 0} 幅动图</span>
          </div>
        )}
      </div>

      {/* 合并成功/提示条（退出合并模式后仍可一键打开刚才合并的组图详情） */}
      {!isMergeMode && mergeFeedback && (
        <div className={`merge-result-banner is-${mergeFeedback.kind}`} role="status">
          <span>{mergeFeedback.text}</span>
          <div className="merge-result-actions">
            {mergeFeedback.openExhibitId && (
              <button
                type="button"
                className="inline-link-btn"
                onClick={() => {
                  const target = itemById.get(mergeFeedback.openExhibitId!);
                  if (target) onOpenExhibit(target);
                }}
              >
                去详情页查看 →
              </button>
            )}
            <button
              type="button"
              className="merge-banner-close"
              onClick={() => setMergeFeedback(null)}
              aria-label="关闭提示"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 合并组图模式顶部操作指引条 */}
      {isMergeMode && (
        <div className="merge-top-banner" role="region" aria-label="合并组图操作栏">
          <div className="merge-top-banner-left">
            <Layers size={16} />
            <span>
              点击图片勾选 / 取消 · <strong>Shift + 点击</strong>可连选区间 · 点右上角放大镜可先看清原图
            </span>
          </div>
          <div className="merge-top-banner-actions">
            <button
              type="button"
              className="btn-ghost compact"
              onClick={() => scrollToMergeAnchor('smooth')}
              title="回到起点图片所在位置"
            >
              <Crosshair size={14} />
              <span>定位起点图</span>
            </button>
            <button
              type="button"
              className="btn-ghost compact"
              onClick={() => onCancelMerge?.(mergeAnchorId || undefined)}
            >
              <X size={14} />
              <span>取消并返回</span>
            </button>
          </div>
        </div>
      )}

      {/* 常规模式：年份分段条 + 本月高频关键词 */}
      {!isMergeMode && (
        <div className="chronology-bar">
          <div className="year-scroll-wrap">
            <div className="segmented-toggle year-toggle" role="tablist" aria-label="年份选择">
              {years.map((y) => (
                <button
                  key={y}
                  ref={y === activeYear ? activeYearRef : undefined}
                  type="button"
                  role="tab"
                  aria-selected={y === activeYear}
                  className={y === activeYear ? 'active' : ''}
                  onClick={() => {
                    if (isYearScope) {
                      onChangeFilterState({ scope: String(y), eventFilter: 'all', page: 1 });
                      onSelectMonth(String(y));
                    } else {
                      const inYear = months.filter((m) => m.year === y);
                      const pick = sortOrder === 'desc' ? inYear[inYear.length - 1] : inYear[0];
                      if (pick) {
                        onChangeFilterState({ scope: pick.key, eventFilter: 'all', page: 1 });
                        onSelectMonth(pick.key);
                      }
                    }
                  }}
                >
                  <span className="tabular">{y} 年</span>
                </button>
              ))}
            </div>
          </div>

          {(monthEvents.length > 0 || annotatedCount > 0) && (
            <div className="keyword-bar" aria-label="本月高频专题关键词">
              <button
                type="button"
                className={`kw-btn ${eventFilter === 'all' ? 'active' : ''}`}
                onClick={() => setEventFilter('all')}
              >
                全部 <span className="tabular">{effectiveItems.length}</span>
              </button>
              {annotatedCount > 0 && (
                <button
                  type="button"
                  className={`kw-btn ${eventFilter === 'annotated' ? 'active' : ''}`}
                  onClick={() => setEventFilter((f) => (f === 'annotated' ? 'all' : 'annotated'))}
                >
                  已注记 <span className="tabular">{annotatedCount}</span>
                </button>
              )}
              {monthEvents.map(({ ev, count }) => (
                <button
                  key={ev.id}
                  type="button"
                  className={`kw-btn ${eventFilter === ev.id ? 'active' : ''}`}
                  onClick={() => setEventFilter((f) => (f === ev.id ? 'all' : ev.id))}
                  title={`仅看本月「${ev.title}」`}
                >
                  {ev.title} <span className="tabular">{count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 工具控制栏 */}
      <div ref={gridTopRef} className="hall-toolbar">
        <div className="hall-toolbar-left">
          {!isMergeMode && (
            <>
              <label className="select-wrap month-select-wrap">
                <Calendar size={15} />
                <select
                  value={isYearScope ? String(activeYear) : activeYm}
                  onChange={(e) => {
                    const nextScope = e.target.value;
                    onChangeFilterState({ scope: nextScope, eventFilter: 'all', page: 1 });
                    onSelectMonth(nextScope);
                  }}
                  aria-label="选择全年或月份"
                >
                  <option value={String(activeYear)}>
                    {activeYear} 全年（{yearTotalCount} 件）
                  </option>
                  {monthsInYear.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.shortLabel}（{m.count} 件）
                    </option>
                  ))}
                </select>
              </label>

              <label className="check-toggle">
                <input type="checkbox" checked={onlySeries} onChange={(e) => setOnlySeries(e.target.checked)} />
                <Layers size={14} />
                <span>仅看合并系列</span>
              </label>
            </>
          )}
          {isMergeMode && (
            <span className="merge-toolbar-hint tabular">
              每页 {PAGE_SIZE} 张 · 当前已选 <strong>{orderedSelectedIds.length}</strong> 张
              {existingSeriesId && `（编辑原组图 ${existingSeriesId}）`}
            </span>
          )}
        </div>

        <div className="hall-toolbar-right">
          {totalPages > 1 && (
            <div className="hall-mini-pager tabular">
              <button
                type="button"
                className="page-btn compact-arrow"
                disabled={safePage <= 1}
                onClick={() => handlePageChange(safePage - 1)}
                aria-label="上一页"
              >
                <ChevronLeft size={14} />
              </button>
              <span>
                {safePage} / {totalPages} 页
              </span>
              <button
                type="button"
                className="page-btn compact-arrow"
                disabled={safePage >= totalPages}
                onClick={() => handlePageChange(safePage + 1)}
                aria-label="下一页"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn-ghost compact"
            onClick={() => setSortOrder((s) => (s === 'asc' ? 'desc' : 'asc'))}
          >
            {sortOrder === 'asc' ? <ArrowUpNarrowWide size={15} /> : <ArrowDownWideNarrow size={15} />}
            <span>{sortOrder === 'asc' ? '正序（保存先后）' : '倒序（最新在前）'}</span>
          </button>
        </div>
      </div>

      {/* 当前选中专题的直达提示条 */}
      {!isMergeMode && eventFilter !== 'all' && eventFilter !== 'annotated' && (() => {
        const hit = monthEvents.find((x) => x.ev.id === eventFilter);
        if (!hit) return null;
        return (
          <div className="event-curate-strip">
            <div className="event-strip-item">
              <div className="event-strip-text">
                <strong>{hit.ev.title}</strong>
                <span>本月命中 {hit.count} 件 · {hit.ev.subtitle || hit.ev.description}</span>
              </div>
              <div className="event-strip-actions">
                <button type="button" className="inline-link-btn" onClick={() => setEventFilter('all')}>
                  查看本月全部
                </button>
                <button type="button" className="inline-link-btn" onClick={() => onOpenEvent(hit.ev.id)}>
                  进入专题展厅
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 展墙网格（正常一览模式 / 合并组图点选模式） */}
      {effectiveLoading ? (
        <div className="hall-loading">正在布展中，请稍候...</div>
      ) : isMergeMode ? (
        pageMergeItems.length === 0 ? (
          <div className="hall-empty">本月暂无图片。</div>
        ) : (
          <>
            <div className="merge-grid">
              {pageMergeItems.map((it) => {
                const isAnchor = it.id === mergeAnchorId;
                const seqNo = selectedOrderMap.get(it.id) || 0;
                const isSelected = seqNo > 0;
                const inSameExisting = Boolean(existingSeriesId && it.seriesId === existingSeriesId);
                const inOtherSeries = Boolean(it.seriesId && it.seriesId !== existingSeriesId);
                const thumb = resolveAssetUrl(config, it.year, it.thumbPath);

                return (
                  <div
                    key={it.id}
                    data-merge-id={it.id}
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={isSelected}
                    className={`merge-tile ${isSelected ? 'is-selected' : ''} ${isAnchor ? 'is-anchor' : ''} ${
                      inOtherSeries ? 'is-other-series' : ''
                    }`}
                    onClick={(e) => handleTogglePick(it, e)}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault();
                        handleTogglePick(it);
                      }
                    }}
                  >
                    <div className="merge-tile-media">
                      <img src={thumb} alt={getDisplayTitle(it)} loading="lazy" decoding="async" />

                      <span className={`merge-check-badge ${isSelected ? 'is-on' : ''}`}>
                        {isSelected ? <span className="tabular">{seqNo}</span> : <Check size={12} />}
                      </span>

                      <button
                        type="button"
                        className="merge-preview-btn"
                        title="放大看清原图"
                        aria-label={`放大查看 ${it.catalogNo}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPreviewId(it.id);
                        }}
                      >
                        <Maximize2 size={13} />
                      </button>

                      {isAnchor && <span className="merge-anchor-tag">起点图</span>}
                      {!isAnchor && inSameExisting && <span className="merge-series-tag is-same">原组图</span>}
                      {!isAnchor && inOtherSeries && (
                        <span className="merge-series-tag is-other" title={`所属系列：${it.seriesId}`}>
                          已有组图
                        </span>
                      )}
                      {it.animated && <span className="merge-anim-tag">动</span>}
                    </div>

                    <div className="merge-tile-meta">
                      <div className="merge-tile-top tabular">
                        <span>{it.catalogNo}</span>
                        <span>{it.capturedAt ? it.capturedAt.slice(5, 16) : ''}</span>
                      </div>
                      <div className="merge-tile-title">
                        {it.title?.trim() || it.caption?.trim() || `第 ${it.order} 件`}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <PaginationBar
              current={safePage}
              totalPages={totalPages}
              totalCount={totalListCount}
              unitLabel="张图片"
              onChange={handlePageChange}
            />
          </>
        )
      ) : units.length === 0 ? (
        <div className="hall-empty">当前筛选条件下没有匹配展品，可切换至「全部」。</div>
      ) : (
        <>
          <div className="exhibit-grid">
            {pageUnits.map((u) =>
              u.kind === 'series' ? (
                <div key={`series-${u.seriesId}`}>
                  <SeriesExhibitCard
                    items={u.items}
                    series={u.series}
                    config={config}
                    eventsById={eventsById}
                    onClick={() => onOpenExhibit(u.items[0], buildBrowseCtx())}
                  />
                </div>
              ) : (
                <div key={u.item.id}>
                  <SingleExhibitCard
                    item={u.item}
                    config={config}
                    eventsById={eventsById}
                    onClick={() => onOpenExhibit(u.item, buildBrowseCtx())}
                  />
                </div>
              )
            )}
          </div>

          <PaginationBar
            current={safePage}
            totalPages={totalPages}
            totalCount={totalListCount}
            unitLabel="组展品"
            onChange={handlePageChange}
          />
        </>
      )}

      {/* 底部翻月 / 翻年引导（合并模式下隐藏以免干扰悬浮底栏） */}
      {!isMergeMode && isYearScope && (
        <div className="hall-footer-nav">
          {(() => {
            const idx = years.indexOf(activeYear);
            const prevY = idx > 0 ? years[idx - 1] : null;
            const nextY = idx >= 0 && idx < years.length - 1 ? years[idx + 1] : null;
            return (
              <>
                <div>
                  {prevY && (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => {
                        onChangeFilterState({ scope: String(prevY), eventFilter: 'all', page: 1 });
                        onSelectMonth(String(prevY));
                      }}
                    >
                      ← {prevY} 全年展厅
                    </button>
                  )}
                </div>
                <div>
                  {nextY && (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => {
                        onChangeFilterState({ scope: String(nextY), eventFilter: 'all', page: 1 });
                        onSelectMonth(String(nextY));
                      }}
                    >
                      {nextY} 全年展厅 →
                    </button>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}
      {!isMergeMode && !isYearScope && activeMonth && (
        <div className="hall-footer-nav">
          {(() => {
            const idx = months.findIndex((m) => m.key === activeMonth.key);
            const prev = idx > 0 ? months[idx - 1] : null;
            const next = idx < months.length - 1 ? months[idx + 1] : null;
            return (
              <>
                <div>
                  {prev && (
                    <button type="button" className="btn-ghost" onClick={() => onSelectMonth(prev.key)}>
                      ← {prev.label}展厅
                    </button>
                  )}
                </div>
                <div>
                  {next && (
                    <button type="button" className="btn-ghost" onClick={() => onSelectMonth(next.key)}>
                      {next.label}展厅 →
                    </button>
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {/* 合并组图悬浮底部操作坞 */}
      {isMergeMode && (
        <div className="merge-dock" role="region" aria-label="组图合并操作栏">
          <div className="merge-dock-inner">
            <div className="merge-dock-preview">
              <div className="merge-dock-thumbs">
                {orderedSelectedIds.length === 0 ? (
                  <span className="merge-dock-empty">未选择图片</span>
                ) : (
                  orderedSelectedIds.map((id, i) => {
                    const it = itemById.get(id);
                    if (!it) return null;
                    return (
                      <div key={id} className="merge-dock-thumb" title={`${i + 1}. ${it.catalogNo}`}>
                        <img src={resolveAssetUrl(config, it.year, it.thumbPath)} alt="" />
                        <span className="merge-dock-num tabular">{i + 1}</span>
                        <button
                          type="button"
                          className="merge-dock-remove"
                          aria-label={`移除 ${it.catalogNo}`}
                          onClick={() => setPickedIds((prev) => prev.filter((x) => x !== id))}
                        >
                          <X size={10} />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="merge-dock-helpers">
                <button
                  type="button"
                  className={`merge-helper-chip ${orderMode === 'time' ? 'active' : ''}`}
                  onClick={() => setOrderMode('time')}
                  title="按图片保存时间先后自动排序"
                >
                  按时间序
                </button>
                <button
                  type="button"
                  className={`merge-helper-chip ${orderMode === 'pick' ? 'active' : ''}`}
                  onClick={() => setOrderMode('pick')}
                  title="按你点击勾选的先后顺序排序"
                >
                  按点选序
                </button>
                {hasSelectionGap && (
                  <button
                    type="button"
                    className="merge-helper-chip is-accent"
                    onClick={handleFillRange}
                    title="勾选首尾已选图片之间的所有图片"
                  >
                    连选区间
                  </button>
                )}
                {pickedIds.length > 1 && (
                  <button
                    type="button"
                    className="merge-helper-chip"
                    onClick={() => {
                      setPickedIds(mergeAnchorId ? [mergeAnchorId] : []);
                    }}
                    title="仅保留起点图"
                  >
                    <RotateCcw size={11} />
                    <span>重置</span>
                  </button>
                )}
              </div>
            </div>

            <div className="merge-dock-fields">
              <input
                type="text"
                value={seriesTitle}
                onChange={(e) => setSeriesTitle(e.target.value)}
                placeholder="组图标题（可选）"
                aria-label="组图标题"
              />
              <input
                type="text"
                value={seriesCaption}
                onChange={(e) => setSeriesCaption(e.target.value)}
                placeholder="组图总注（可选）"
                aria-label="组图总注"
              />
            </div>

            <div className="merge-dock-actions">
              {mergeFeedback?.kind === 'err' && (
                <span className="merge-dock-err">{mergeFeedback.text}</span>
              )}
              {existingSeriesId && (
                <button
                  type="button"
                  className="btn-ghost compact merge-dissolve-btn"
                  disabled={mergeBusy}
                  onClick={() => void handleDissolveSeries()}
                  title="拆散原组图，全部恢复为单张展示"
                >
                  <Unlink2 size={14} />
                  <span>解散</span>
                </button>
              )}
              <button
                type="button"
                className="btn-ghost compact"
                disabled={mergeBusy}
                onClick={() => onCancelMerge?.(mergeAnchorId || undefined)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary compact merge-confirm-btn"
                disabled={mergeBusy || (!existingSeriesId && orderedSelectedIds.length < 2)}
                onClick={() => void handleExecuteMerge()}
              >
                {existingSeriesId && orderedSelectedIds.length < 2 ? (
                  <>
                    <Trash2 size={14} />
                    <span>{mergeBusy ? '处理中...' : '解散原组图'}</span>
                  </>
                ) : (
                  <>
                    <Layers size={14} />
                    <span>
                      {mergeBusy
                        ? '保存中...'
                        : existingSeriesId
                          ? `更新组图 (${orderedSelectedIds.length})`
                          : `合并为组图 (${orderedSelectedIds.length})`}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 合并模式大图快览弹窗（方便看清小字再决定要不要勾选） */}
      {isMergeMode && previewItem && (
        <div
          className="merge-lightbox"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewId(null)}
        >
          <div className="merge-lightbox-panel" onClick={(e) => e.stopPropagation()}>
            <div className="merge-lightbox-head">
              <div className="tabular">
                <strong>{previewItem.catalogNo}</strong>
                <span className="merge-lightbox-date">{previewItem.capturedAt}</span>
                {previewItem.seriesId && (
                  <span className="merge-lightbox-sr">系列：{previewItem.seriesId}</span>
                )}
              </div>
              <div className="merge-lightbox-head-actions">
                <button
                  type="button"
                  className={pickedIds.includes(previewItem.id) ? 'btn-primary compact' : 'btn-ghost compact'}
                  onClick={() => handleTogglePick(previewItem)}
                >
                  <Check size={14} />
                  <span>
                    {pickedIds.includes(previewItem.id)
                      ? `已选 #${selectedOrderMap.get(previewItem.id)}（点击取消）`
                      : '勾选进组图'}
                  </span>
                </button>
                <button
                  type="button"
                  className="header-icon-btn"
                  onClick={() => setPreviewId(null)}
                  aria-label="关闭预览"
                >
                  <X size={17} />
                </button>
              </div>
            </div>
            <div className="merge-lightbox-stage">
              <button
                type="button"
                className="stage-nav-btn stage-prev"
                disabled={previewIdx <= 0}
                onClick={() => setPreviewId(orderedFlatItems[previewIdx - 1].id)}
                aria-label="上一张"
              >
                <ChevronLeft size={22} />
              </button>
              <img
                src={resolveAssetUrl(config, previewItem.year, previewItem.fullPath)}
                alt={getDisplayTitle(previewItem)}
              />
              <button
                type="button"
                className="stage-nav-btn stage-next"
                disabled={previewIdx < 0 || previewIdx >= orderedFlatItems.length - 1}
                onClick={() => setPreviewId(orderedFlatItems[previewIdx + 1].id)}
                aria-label="下一张"
              >
                <ChevronRight size={22} />
              </button>
            </div>
            <div className="merge-lightbox-foot">
              <div className="merge-lightbox-title">{getDisplayTitle(previewItem)}</div>
              {previewItem.caption && <p>{previewItem.caption}</p>}
            </div>
          </div>
        </div>
      )}

      <div hidden>
        {activeMonth?.coverThumb && (
          <img src={resolveAssetUrl(config, activeMonth.year, activeMonth.coverThumb)} alt="" />
        )}
      </div>
    </main>
  );
};
