import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Crown,
  Download,
  Layers,
  Link2,
  Loader2,
  Maximize2,
  Plus,
  Rows3,
  Save,
  Shuffle,
  Star,
  Trash2,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BrowseContext, ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig, SearchEntry, ThemeMode } from '../types';
import { formatBytes, getCachedMonthItems, getDisplayTitle, loadMonthItems, resolveAssetUrl } from '../lib/data';
import { exportArtifactCardPng } from '../lib/cardExporter';
import { SealStamp } from '../components/MuseumIcons';
import { GiscusPanel } from '../components/GiscusPanel';

interface Props {
  exhibitId: string;
  searchEntry?: SearchEntry | null;
  searchIndexMap?: Map<string, SearchEntry>;
  browseContext?: BrowseContext | null;
  config: MuseumConfig;
  events: HistoricalEvent[];
  months?: MonthMeta[];
  seriesList: ExhibitSeries[];
  monthCache: Record<string, ExhibitItem[]>;
  onCacheMonth: (ym: string, items: ExhibitItem[]) => void;
  theme: ThemeMode;
  onBack: (fallbackYm?: string) => void;
  onOpenMonth: (ym: string) => void;
  onOpenEvent: (eventId: string) => void;
  onOpenExhibitId: (id: string) => void;
  onRandomNext: () => void;
  onUpdateHomepageConfig?: (patch: {
    featuredTreasureIds?: string[];
    recommendedItemId?: string;
    recommendedNote?: string;
  }) => Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }>;
  isCuratorMode?: boolean;
  onSaveExhibitEdit?: (
    itemId: string,
    ym: string,
    patch: { title: string; caption: string; isTreasure: boolean; eventIds: string[]; keywords: string[] }
  ) => Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }>;
  onDeleteExhibit?: (
    itemId: string,
    ym: string
  ) => Promise<{ persisted: 'local' | 'github'; message: string; nextExhibitId: string | null }>;
  onCreateEvent?: (input: {
    title: string;
    category: 'event' | 'ip';
    coverId?: string;
  }) => Promise<{ event: HistoricalEvent; persisted: 'local' | 'github' | 'browser'; message: string }>;
  onSearchWord?: (word: string) => void;
  onStartMergeSeries?: (item: ExhibitItem) => void;
}

function inferYmFromId(id: string): string | null {
  const m = id.match(/^DT-(\d{4})(\d{2})-/);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** 单个滑动槽位：缩略图秒开垫底 + 高清图无缝覆盖 + 修复缓存图片卡死转圈圈 */
const CarouselSlide: React.FC<{
  item: ExhibitItem | null;
  config: MuseumConfig;
  slot: 'prev' | 'current' | 'next';
  onImageClick?: () => void;
}> = ({ item, config, slot, onImageClick }) => {
  const thumbSrc = item ? resolveAssetUrl(config, item.year, item.thumbPath) : '';
  const fullSrc = item ? resolveAssetUrl(config, item.year, item.fullPath) : '';
  const [thumbLoaded, setThumbLoaded] = useState(false);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [fullFailed, setFullFailed] = useState(false);
  const thumbRef = useRef<HTMLImageElement>(null);
  const fullRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setFullFailed(false);
    // 命中浏览器缓存时立即标为已加载，避免永远卡在「正在加载…」
    setThumbLoaded(Boolean(thumbRef.current?.complete && thumbRef.current.naturalWidth > 0));
    setFullLoaded(Boolean(fullRef.current?.complete && fullRef.current.naturalWidth > 0));
  }, [fullSrc, thumbSrc]);

  if (!item) {
    return <div className={`ep-slide ep-slide-${slot} ep-slide-empty`} />;
  }

  const showLoader = !thumbLoaded && !fullLoaded;
  const showFull = !fullFailed && fullSrc;

  return (
    <div className={`ep-slide ep-slide-${slot}`}>
      {showLoader && (
        <div className="ep-slide-loader" aria-live="polite">
          <Loader2 size={24} className="ep-spin" />
          <span>正在加载 {item.catalogNo}…</span>
        </div>
      )}
      {thumbSrc && (!fullLoaded || fullFailed) && (
        <img
          ref={thumbRef}
          src={thumbSrc}
          alt={getDisplayTitle(item)}
          className={`ep-img-thumb ${thumbLoaded ? 'is-loaded' : 'is-loading'}`}
          draggable={false}
          decoding="async"
          onLoad={() => setThumbLoaded(true)}
          onError={() => setThumbLoaded(true)}
          onClick={onImageClick}
        />
      )}
      {showFull && (
        <img
          ref={fullRef}
          src={fullSrc}
          alt={getDisplayTitle(item)}
          className={`ep-img-full ${fullLoaded ? 'is-loaded' : 'is-loading'}`}
          draggable={false}
          decoding="async"
          fetchPriority={slot === 'current' ? 'high' : 'low'}
          onLoad={() => setFullLoaded(true)}
          onError={() => {
            setFullFailed(true);
            setFullLoaded(false);
          }}
          onClick={onImageClick}
        />
      )}
    </div>
  );
};

export const ExhibitPage: React.FC<Props> = ({
  exhibitId,
  searchEntry = null,
  searchIndexMap,
  browseContext = null,
  config,
  events,
  months = [],
  seriesList,
  monthCache,
  onCacheMonth,
  theme,
  onBack,
  onOpenMonth,
  onOpenEvent,
  onOpenExhibitId,
  onRandomNext,
  onUpdateHomepageConfig,
  isCuratorMode = false,
  onSaveExhibitEdit,
  onDeleteExhibit,
  onCreateEvent,
  onSearchWord,
  onStartMergeSeries,
}) => {
  const inferredYm = inferYmFromId(exhibitId);
  const [monthItems, setMonthItems] = useState<ExhibitItem[]>(() => {
    if (!inferredYm) return [];
    return monthCache[inferredYm] || getCachedMonthItems(inferredYm) || [];
  });
  const [loading, setLoading] = useState(() => {
    if (!inferredYm) return false;
    return !(monthCache[inferredYm] || getCachedMonthItems(inferredYm));
  });
  const [pageIdx, setPageIdx] = useState(0);
  const [desktopMode, setDesktopMode] = useState<'page' | 'strip'>('page');
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  // 馆长调试模式编辑草稿
  const [debugTitle, setDebugTitle] = useState('');
  const [debugCaption, setDebugCaption] = useState('');
  const [debugTreasure, setDebugTreasure] = useState(false);
  const [debugEventIds, setDebugEventIds] = useState<string[]>([]);
  const [debugKeywords, setDebugKeywords] = useState<string[]>([]);
  const [debugKwInput, setDebugKwInput] = useState('');
  const [debugSaving, setDebugSaving] = useState(false);

  // 调试模式内联创建新专题标签
  const [showNewTag, setShowNewTag] = useState(false);
  const [newTagTitle, setNewTagTitle] = useState('');
  const [newTagCat, setNewTagCat] = useState<'event' | 'ip'>('ip');
  const [newTagBusy, setNewTagBusy] = useState(false);

  // 馆长专属删除二次确认状态
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // 长图清晰阅读与全屏缩放状态
  const [tallFitMode, setTallFitMode] = useState<'width' | 'fit'>('width');
  const [fsMode, setFsMode] = useState<'fit' | 'width' | 'actual'>('fit');
  const [fsZoom, setFsZoom] = useState(1);
  const [fsPan, setFsPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const fsPanDragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  // 真三栏衔接滑动状态：prev (-1) | current (0) | next (+1)
  const stageRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number; t: number; width: number } | null>(null);
  const [dragPx, setDragPx] = useState(0);
  const [animating, setAnimating] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const settleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPageIdx(0);
    setDesktopMode('page');
    setFeedback('');
    setDragPx(0);
    setAnimating(false);
    if (!inferredYm) {
      setLoading(false);
      return;
    }
    if (monthCache[inferredYm]) {
      setMonthItems(monthCache[inferredYm]);
      setLoading(false);
      return;
    }
    const memHit = getCachedMonthItems(inferredYm);
    if (memHit) {
      setMonthItems(memHit);
      onCacheMonth(inferredYm, memHit);
      setLoading(false);
      return;
    }
    let cancelled = false;
    // 有 searchEntry 时不阻塞整页白屏，0ms 直接先展示缩略图/标题/注释/标签！
    setLoading(!searchEntry);
    loadMonthItems(inferredYm)
      .then((list) => {
        if (cancelled) return;
        onCacheMonth(inferredYm, list);
        setMonthItems(list);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [exhibitId, inferredYm, monthCache, onCacheMonth, searchEntry]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    };
  }, []);

  const buildPreviewFromSearch = (entry: SearchEntry): ExhibitItem => ({
    id: entry.id,
    catalogNo: entry.catalogNo,
    year: entry.year,
    month: entry.month,
    ym: entry.ym,
    order: 1,
    sha1: '',
    originalName: '',
    origExt: '',
    thumbPath: entry.thumbPath,
    fullPath: entry.thumbPath,
    fullExt: '.webp',
    width: 0,
    height: 0,
    animated: entry.animated,
    origBytes: 0,
    thumbBytes: 0,
    fullBytes: 0,
    capturedAt: entry.ym,
    sortTs: 0,
    title: entry.title,
    caption: entry.caption,
    material: '电子馆藏图像',
    condition: '正在补全原图档案…',
    seriesId: entry.seriesId,
    seriesOrder: null,
    eventIds: entry.eventIds || [],
    keywords: entry.keywords || [],
    isTreasure: entry.isTreasure,
    aiDraft: null,
  });

  // 当整月 JSON 尚在后台加载时，用 searchEntry 即时构造零等待预览对象（跨馆秒开核心！）
  const fallbackPreviewItem = useMemo<ExhibitItem | null>(() => {
    if (!searchEntry || searchEntry.id !== exhibitId) return null;
    return buildPreviewFromSearch(searchEntry);
  }, [searchEntry, exhibitId]);

  const resolveExhibitById = (id: string | null): ExhibitItem | null => {
    if (!id) return null;
    const ym = inferYmFromId(id);
    if (ym) {
      const list = monthCache[ym] || getCachedMonthItems(ym);
      const hit = list?.find((x) => x.id === id);
      if (hit) return hit;
    }
    const se = searchIndexMap?.get(id);
    return se ? buildPreviewFromSearch(se) : null;
  };

  const targetItem = useMemo(
    () => monthItems.find((it) => it.id === exhibitId) || fallbackPreviewItem,
    [monthItems, exhibitId, fallbackPreviewItem]
  );

  const seriesItems = useMemo(() => {
    if (!targetItem) return [];
    if (!targetItem.seriesId) return [targetItem];
    return monthItems
      .filter((it) => it.seriesId === targetItem.seriesId)
      .sort((a, b) => (a.seriesOrder ?? a.order) - (b.seriesOrder ?? b.order));
  }, [monthItems, targetItem]);

  const seriesObj = useMemo(() => {
    if (!targetItem?.seriesId) return null;
    return seriesList.find((s) => s.id === targetItem.seriesId) || null;
  }, [seriesList, targetItem]);

  useEffect(() => {
    if (targetItem && seriesItems.length > 1) {
      const idx = seriesItems.findIndex((x) => x.id === targetItem.id);
      setPageIdx(idx >= 0 ? idx : 0);
    }
  }, [targetItem, seriesItems]);

  const safePageIdx = Math.min(Math.max(0, pageIdx), Math.max(0, seriesItems.length - 1));
  const isSeries = seriesItems.length > 1;
  const active = seriesItems[safePageIdx] || targetItem;
  const isTallImage = Boolean(
    active && active.width > 0 && active.height > 0 && active.height / active.width >= 1.8
  );

  // 每次切换展品时自动初始化舒适的长图阅读与全屏模式
  useEffect(() => {
    setTallFitMode(isTallImage ? 'width' : 'fit');
    setFsMode(isTallImage ? 'width' : 'fit');
    setFsZoom(1);
    setFsPan({ x: 0, y: 0 });
  }, [active?.id, isTallImage]);

  const openFullscreenViewer = () => {
    setFsMode(isTallImage ? 'width' : 'fit');
    setFsZoom(1);
    setFsPan({ x: 0, y: 0 });
    setFullscreen(true);
  };

  useEffect(() => {
    if (!active) return;
    setDebugTitle(active.title || '');
    setDebugCaption(active.caption || '');
    setDebugTreasure(Boolean(active.isTreasure));
    setDebugEventIds([...(active.eventIds || [])]);
    setDebugKeywords([...(active.keywords || [])]);
    setDebugKwInput('');
    setDebugSaving(false);
    setConfirmDelete(false);
  }, [active?.id, active?.title, active?.caption, active?.isTreasure, active?.eventIds?.join(','), active?.keywords?.join('|')]);

  const neighborItems = useMemo(() => {
    if (!targetItem || monthItems.length === 0) return { prev: null as ExhibitItem | null, next: null as ExhibitItem | null };
    if (isSeries && targetItem.seriesId) {
      const sid = targetItem.seriesId;
      const firstId = seriesItems[0]?.id || targetItem.id;
      const lastId = seriesItems[seriesItems.length - 1]?.id || targetItem.id;
      const firstIdx = monthItems.findIndex((x) => x.id === firstId);
      const lastIdx = monthItems.findIndex((x) => x.id === lastId);
      let prev: ExhibitItem | null = null;
      for (let i = firstIdx - 1; i >= 0; i--) {
        if (monthItems[i].seriesId !== sid) {
          prev = monthItems[i];
          break;
        }
      }
      let next: ExhibitItem | null = null;
      for (let i = lastIdx + 1; i < monthItems.length; i++) {
        if (monthItems[i].seriesId !== sid) {
          next = monthItems[i];
          break;
        }
      }
      return { prev, next };
    }
    const idx = monthItems.findIndex((x) => x.id === targetItem.id);
    return {
      prev: idx > 0 ? monthItems[idx - 1] : null,
      next: idx >= 0 && idx < monthItems.length - 1 ? monthItems[idx + 1] : null,
    };
  }, [monthItems, targetItem, isSeries, seriesItems]);

  // 判断是否处于某个展厅/筛选上下文内（严格按展厅顺序翻页，绝不混入展厅外的图片）
  const ctxPos = useMemo(() => {
    if (!browseContext || !browseContext.itemIds.length) return -1;
    return browseContext.itemIds.indexOf(exhibitId);
  }, [browseContext, exhibitId]);
  const inContext = ctxPos >= 0 && Boolean(browseContext);
  const ctxStrict = Boolean(inContext && browseContext?.strict);
  const ctxSortOrder: 'asc' | 'desc' = browseContext?.sortOrder || 'asc';

  const ctxNeighborIds = useMemo(() => {
    if (!inContext || !browseContext) return { prevId: null as string | null, nextId: null as string | null };
    const list = browseContext.itemIds;
    const currentSid = isSeries && targetItem?.seriesId ? targetItem.seriesId : null;
    const isSameSeries = (id: string) => {
      if (!currentSid) return false;
      if (seriesItems.some((x) => x.id === id)) return true;
      const se = searchIndexMap?.get(id);
      return se?.seriesId === currentSid;
    };
    let prevId: string | null = null;
    for (let i = ctxPos - 1; i >= 0; i--) {
      if (!isSameSeries(list[i])) {
        prevId = list[i];
        break;
      }
    }
    let nextId: string | null = null;
    for (let i = ctxPos + 1; i < list.length; i++) {
      if (!isSameSeries(list[i])) {
        nextId = list[i];
        break;
      }
    }
    return { prevId, nextId };
  }, [inContext, browseContext, ctxPos, isSeries, targetItem?.seriesId, seriesItems, searchIndexMap]);

  const orderedMonthKeys = useMemo(
    () => Array.from(new Set(months.map((m) => m.key))).sort(),
    [months]
  );
  const currentMonthPos = inferredYm ? orderedMonthKeys.indexOf(inferredYm) : -1;
  // 按浏览方向决定边界跨月目标：倒序浏览时「下一张」往更早月份走，「上一张」往更新月份走
  const prevMonthKey = ctxStrict
    ? null
    : ctxSortOrder === 'desc'
      ? (currentMonthPos >= 0 && currentMonthPos < orderedMonthKeys.length - 1 ? orderedMonthKeys[currentMonthPos + 1] : null)
      : (currentMonthPos > 0 ? orderedMonthKeys[currentMonthPos - 1] : null);
  const nextMonthKey = ctxStrict
    ? null
    : ctxSortOrder === 'desc'
      ? (currentMonthPos > 0 ? orderedMonthKeys[currentMonthPos - 1] : null)
      : (currentMonthPos >= 0 && currentMonthPos < orderedMonthKeys.length - 1 ? orderedMonthKeys[currentMonthPos + 1] : null);

  const prevMonthItems = prevMonthKey
    ? monthCache[prevMonthKey] || getCachedMonthItems(prevMonthKey) || null
    : null;
  const nextMonthItems = nextMonthKey
    ? monthCache[nextMonthKey] || getCachedMonthItems(nextMonthKey) || null
    : null;
  const prevCrossItem = prevMonthItems && prevMonthItems.length > 0
    ? (ctxSortOrder === 'desc' ? prevMonthItems[0] : prevMonthItems[prevMonthItems.length - 1])
    : null;
  const nextCrossItem = nextMonthItems && nextMonthItems.length > 0
    ? (ctxSortOrder === 'desc' ? nextMonthItems[nextMonthItems.length - 1] : nextMonthItems[0])
    : null;

  const basePrevItem = inContext ? resolveExhibitById(ctxNeighborIds.prevId) : neighborItems.prev;
  const baseNextItem = inContext ? resolveExhibitById(ctxNeighborIds.nextId) : neighborItems.next;

  // 真实相邻的上一张/下一张展品对象（供三栏滑动轨道直接渲染衔接）
  const prevItem: ExhibitItem | null = isSeries
    ? safePageIdx > 0
      ? seriesItems[safePageIdx - 1]
      : basePrevItem || prevCrossItem
    : basePrevItem || prevCrossItem;

  const nextItem: ExhibitItem | null = isSeries
    ? safePageIdx < seriesItems.length - 1
      ? seriesItems[safePageIdx + 1]
      : baseNextItem || nextCrossItem
    : baseNextItem || nextCrossItem;

  // 预取上下文前后跨月展品的所属月份 JSON
  useEffect(() => {
    if (!inContext) return;
    for (const id of [ctxNeighborIds.prevId, ctxNeighborIds.nextId]) {
      const ym = id ? inferYmFromId(id) : null;
      if (ym && ym !== inferredYm && !monthCache[ym] && !getCachedMonthItems(ym)) {
        loadMonthItems(ym)
          .then((list) => onCacheMonth(ym, list))
          .catch(() => {});
      }
    }
  }, [inContext, ctxNeighborIds.prevId, ctxNeighborIds.nextId, inferredYm, monthCache, onCacheMonth]);

  // 靠近月初/月末时静默预取相邻月份 JSON，跨月/跨年翻页 0ms 瞬开
  useEffect(() => {
    if (ctxStrict || !targetItem || monthItems.length === 0) return;
    const idx = monthItems.findIndex((x) => x.id === targetItem.id);
    if (idx < 0) return;
    if ((idx <= 3 || idx >= monthItems.length - 4) && prevMonthKey && !prevMonthItems) {
      loadMonthItems(prevMonthKey)
        .then((list) => onCacheMonth(prevMonthKey, list))
        .catch(() => {});
    }
    if ((idx <= 3 || idx >= monthItems.length - 4) && nextMonthKey && !nextMonthItems) {
      loadMonthItems(nextMonthKey)
        .then((list) => onCacheMonth(nextMonthKey, list))
        .catch(() => {});
    }
  }, [ctxStrict, targetItem?.id, monthItems, prevMonthKey, nextMonthKey, prevMonthItems, nextMonthItems, onCacheMonth]);

  // 静默预加载前后各 2 张的高清大图，滑动翻页零等待
  useEffect(() => {
    const around: ExhibitItem[] = [];
    if (inContext && browseContext) {
      for (const offset of [-2, -1, 1, 2]) {
        const id = browseContext.itemIds[ctxPos + offset];
        const hit = id ? resolveExhibitById(id) : null;
        if (hit && hit.fullPath !== hit.thumbPath) around.push(hit);
      }
    } else if (targetItem && monthItems.length > 0) {
      const idx = monthItems.findIndex((x) => x.id === targetItem.id);
      if (idx >= 0) {
        for (const i of [idx - 2, idx - 1, idx + 1, idx + 2]) {
          if (i >= 0 && i < monthItems.length) around.push(monthItems[i]);
        }
      }
    }
    for (const it of around) {
      const img = new Image();
      img.decoding = 'async';
      img.src = resolveAssetUrl(config, it.year, it.fullPath);
    }
  }, [inContext, browseContext, ctxPos, targetItem?.id, monthItems, config]);

  const canGoPrev = Boolean(prevItem || (!ctxStrict && prevMonthKey));
  const canGoNext = Boolean(nextItem || (!ctxStrict && nextMonthKey));

  const commitPrev = () => {
    if (isSeries && safePageIdx > 0) setPageIdx((i) => Math.max(0, i - 1));
    else if (inContext && ctxNeighborIds.prevId) onOpenExhibitId(ctxNeighborIds.prevId);
    else if (!inContext && neighborItems.prev) onOpenExhibitId(neighborItems.prev.id);
    else if (!ctxStrict && prevCrossItem) onOpenExhibitId(prevCrossItem.id);
    else if (!ctxStrict && prevMonthKey) {
      void loadMonthItems(prevMonthKey).then((list) => {
        onCacheMonth(prevMonthKey, list);
        if (list.length > 0) {
          onOpenExhibitId(ctxSortOrder === 'desc' ? list[0].id : list[list.length - 1].id);
        }
      });
    }
  };

  const commitNext = () => {
    if (isSeries && safePageIdx < seriesItems.length - 1) setPageIdx((i) => Math.min(seriesItems.length - 1, i + 1));
    else if (inContext && ctxNeighborIds.nextId) onOpenExhibitId(ctxNeighborIds.nextId);
    else if (!inContext && neighborItems.next) onOpenExhibitId(neighborItems.next.id);
    else if (!ctxStrict && nextCrossItem) onOpenExhibitId(nextCrossItem.id);
    else if (!ctxStrict && nextMonthKey) {
      void loadMonthItems(nextMonthKey).then((list) => {
        onCacheMonth(nextMonthKey, list);
        if (list.length > 0) {
          onOpenExhibitId(ctxSortOrder === 'desc' ? list[list.length - 1].id : list[0].id);
        }
      });
    }
  };

  // 执行带物理衔接过渡的翻页（滑满 100% 宽度后再静默切换数据并重置轨道）
  const slideTo = (dir: -1 | 1) => {
    if (animating) return;
    if (dir === -1 && !canGoPrev) return;
    if (dir === 1 && !canGoNext) return;
    if ((dir === -1 && !prevItem && prevMonthKey) || (dir === 1 && !nextItem && nextMonthKey)) {
      if (dir === 1) commitNext();
      else commitPrev();
      return;
    }
    const width = stageRef.current?.clientWidth || window.innerWidth;
    setAnimating(true);
    setDragPx(dir === 1 ? -width : width);
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      setAnimating(false);
      setDragPx(0);
      if (dir === 1) commitNext();
      else commitPrev();
    }, 240);
  };

  // 键盘左右翻页 + Esc 退出全屏
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape' && fullscreen) {
        setFullscreen(false);
        return;
      }
      if (e.key === 'ArrowLeft') slideTo(-1);
      if (e.key === 'ArrowRight') slideTo(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 触摸事件：真·三栏紧贴跟手滑动
  const onTouchStart = (e: React.TouchEvent) => {
    if (animating || e.touches.length !== 1) return;
    const width = (e.currentTarget as HTMLElement).clientWidth || window.innerWidth;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: Date.now(),
      width,
    };
    setIsDragging(true);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (Math.abs(dx) > Math.abs(dy) * 1.15) {
      // 没图的一侧加阻尼
      const blocked = (dx > 0 && !prevItem) || (dx < 0 && !nextItem);
      setDragPx(blocked ? dx * 0.22 : dx);
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    setIsDragging(false);
    if (!start || e.changedTouches.length === 0) {
      setDragPx(0);
      return;
    }
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    const dt = Math.max(Date.now() - start.t, 1);
    const speed = Math.abs(dx) / dt; // px/ms
    const isHorizontal = Math.abs(dx) > Math.abs(dy) * 1.15;
    const threshold = start.width * 0.18;

    if (isHorizontal && (Math.abs(dx) > threshold || (Math.abs(dx) > 36 && speed > 0.45))) {
      if (dx < 0 && nextItem) {
        slideTo(1);
        return;
      }
      if (dx > 0 && prevItem) {
        slideTo(-1);
        return;
      }
    }
    // 未达阈值：平滑回弹中间槽位
    setAnimating(true);
    setDragPx(0);
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => setAnimating(false), 200);
  };

  const relatedItems = useMemo(() => {
    if (inContext && browseContext) {
      const out: ExhibitItem[] = [];
      const currentSid = targetItem?.seriesId || null;
      for (let d = -4; d <= 6 && out.length < 6; d++) {
        if (d === 0) continue;
        const id = browseContext.itemIds[ctxPos + d];
        if (!id) continue;
        const it = resolveExhibitById(id);
        if (!it) continue;
        if (currentSid && it.seriesId === currentSid) continue;
        out.push(it);
      }
      return out;
    }
    if (!targetItem || monthItems.length === 0) return [];
    const idx = monthItems.findIndex((x) => x.id === targetItem.id);
    const start = Math.max(0, idx - 5);
    return monthItems
      .slice(start, idx + 8)
      .filter((x) => x.id !== targetItem.id && (!targetItem.seriesId || x.seriesId !== targetItem.seriesId))
      .slice(0, 6);
  }, [inContext, browseContext, ctxPos, monthItems, targetItem, monthCache, searchIndexMap]);

  if (loading) {
    return (
      <main className="container hall-main">
        <div className="hall-loading">正在调阅馆藏文物...</div>
      </main>
    );
  }

  if (!active || !targetItem) {
    return (
      <main className="container hall-main">
        <button type="button" className="back-link-btn" onClick={() => onBack(inferredYm || undefined)}>
          <ArrowLeft size={16} />
          <span>返回上一级</span>
        </button>
        <div className="hall-empty">未找到编号为 {exhibitId} 的展品。</div>
      </main>
    );
  }

  const eventIdSet = new Set<string>([...(seriesObj?.eventIds || []), ...(active.eventIds || [])]);
  const linkedEvents = Array.from(eventIdSet)
    .map((id) => events.find((e) => e.id === id))
    .filter((e): e is HistoricalEvent => Boolean(e));

  const title = isSeries ? seriesObj?.title || `${seriesItems[0].catalogNo} 连续组图` : getDisplayTitle(active);
  const discussionTerm = isSeries ? `series-${seriesObj?.id || active.seriesId}` : `exhibit-${active.catalogNo}`;

  const handleExport = async () => {
    setExporting(true);
    setFeedback('');
    try {
      await exportArtifactCardPng({
        item: active,
        config,
        events,
        theme,
        seriesCount: isSeries ? seriesItems.length : undefined,
      });
      setFeedback('文物分享卡已生成下载');
    } catch (e: any) {
      setFeedback(String(e?.message || '导出失败'));
    } finally {
      setExporting(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setFeedback('本件展品直达链接已复制');
    } catch {
      setFeedback('请直接复制浏览器地址栏链接');
    }
  };

  const isFeaturedTreasure = (config.featuredTreasureIds || []).includes(active.id);
  const isRecommendedNow = config.recommendedItemId === active.id;

  const handleToggleFeaturedTreasure = async () => {
    if (!onUpdateHomepageConfig) return;
    const prev = config.featuredTreasureIds || [];
    const next = isFeaturedTreasure
      ? prev.filter((x) => x !== active.id)
      : [active.id, ...prev.filter((x) => x !== active.id)];
    try {
      const res = await onUpdateHomepageConfig({ featuredTreasureIds: next });
      setFeedback(
        (isFeaturedTreasure ? '已从首页镇馆之宝展墙移出。' : `已加入首页镇馆之宝展墙（当前共 ${next.length} 件，超过 8 件自动横幅滚动）。`) +
          res.message
      );
    } catch (e: any) {
      setFeedback(`设置失败：${e?.message || e}`);
    }
  };

  const handleSetDailyRecommended = async () => {
    if (!onUpdateHomepageConfig) return;
    try {
      const nextId = isRecommendedNow ? '' : active.id;
      const res = await onUpdateHomepageConfig({ recommendedItemId: nextId });
      setFeedback(
        (isRecommendedNow ? '已取消锁定，恢复今日推荐按日轮换。' : '已设为首页「今日馆藏推荐」。') +
          res.message
      );
    } catch (e: any) {
      setFeedback(`设置失败：${e?.message || e}`);
    }
  };

  const parseKwTokens = (raw: string): string[] =>
    raw
      .split(/[\s,，、;；/|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 1 && s.length <= 24);

  const commitKwInput = () => {
    const tokens = parseKwTokens(debugKwInput);
    if (tokens.length === 0) return;
    setDebugKeywords((prev) => Array.from(new Set([...prev, ...tokens])));
    setDebugKwInput('');
  };

  const handleSaveDebug = async () => {
    if (!onSaveExhibitEdit || !active) return;
    // 自动合并输入框中尚未回车的关键词
    const extraKws = parseKwTokens(debugKwInput);
    const mergedKws = Array.from(new Set([...debugKeywords, ...extraKws]));
    if (extraKws.length > 0) {
      setDebugKeywords(mergedKws);
      setDebugKwInput('');
    }
    setDebugSaving(true);
    setFeedback('');
    try {
      const res = await onSaveExhibitEdit(active.id, active.ym, {
        title: debugTitle.trim(),
        caption: debugCaption.trim(),
        isTreasure: debugTreasure,
        eventIds: debugEventIds,
        keywords: mergedKws,
      });
      setFeedback(res.message);
    } catch (e: any) {
      setFeedback(`保存失败：${e?.message || e}`);
    } finally {
      setDebugSaving(false);
    }
  };

  const toggleDebugEvent = (evId: string) => {
    setDebugEventIds((prev) =>
      prev.includes(evId) ? prev.filter((x) => x !== evId) : [...prev, evId]
    );
  };

  const handleQuickCreateTag = async () => {
    if (!onCreateEvent || !active) return;
    const clean = newTagTitle.trim();
    if (!clean) {
      setFeedback('请先输入新专题标签名称。');
      return;
    }
    setNewTagBusy(true);
    setFeedback('');
    try {
      const { event: created, message } = await onCreateEvent({
        title: clean,
        category: newTagCat,
        coverId: active.id,
      });
      setDebugEventIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
      setNewTagTitle('');
      setShowNewTag(false);
      setFeedback(`${message} 已自动勾选，点击下方「保存标题 / 注释 / 标签」即可绑定到本展品。`);
    } catch (e: any) {
      setFeedback(`创建专题失败：${e?.message || e}`);
    } finally {
      setNewTagBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!isCuratorMode || !onDeleteExhibit || !active) return;
    setDeleting(true);
    setFeedback('');
    try {
      const res = await onDeleteExhibit(active.id, active.ym);
      setConfirmDelete(false);
      if (res.nextExhibitId) {
        onOpenExhibitId(res.nextExhibitId);
      } else {
        onOpenMonth(active.ym);
      }
    } catch (e: any) {
      setFeedback(`删除失败：${e?.message || e}`);
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const trackStyle: React.CSSProperties = {
    transform: `translate3d(${dragPx}px, 0, 0)`,
    transition: isDragging ? 'none' : animating ? 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
  };

  // 红圈区块：手机端放在图片上方，桌面端放在右侧 X 推文栏顶部
  const headerAndNoteBlock = (
    <div className="ep-head-note-block">
      <div className="ep-post-head">
        <SealStamp text={isSeries ? '系列' : active.isTreasure ? '镇' : '藏'} size={36} />
        <div className="ep-post-head-text">
          <h1>{title}</h1>
          <div className="ep-post-meta tabular">
            <button type="button" className="inline-link-btn" onClick={() => onOpenMonth(active.ym)}>
              {active.year} 年 {active.month} 月展馆
            </button>
            <span>·</span>
            <span>{active.capturedAt}</span>
          </div>
        </div>
      </div>

      <div className="ep-post-body">
        {isSeries && seriesObj?.caption && (
          <p className="dossier-note series-note">系列总注：{seriesObj.caption}</p>
        )}
        <p className="ep-caption">
          {active.caption?.trim() ||
            '此件电子文物尚未撰写考据注释。如果你是亲历者，欢迎在下方留言簿补充当年背景。'}
        </p>
      </div>
    </div>
  );

  return (
    <div className="exhibit-page">
      <div className="ep-topbar">
        <div className="ep-topbar-left">
          <button
            type="button"
            className="ep-back-btn"
            onClick={() => onBack(active.ym)}
            aria-label="返回上一级目录"
          >
            <ArrowLeft size={18} />
            <span>返回</span>
          </button>
          <span className="ep-topbar-id tabular">{active.catalogNo}</span>
          {inContext && browseContext && (
            <span className="ep-ctx-pill tabular" title="当前按展厅内顺序翻页">
              {browseContext.label} · {ctxPos + 1} / {browseContext.itemIds.length}
            </span>
          )}
        </div>

        <div className="ep-topbar-right">
          {isSeries && (
            <div className="segmented-toggle ep-mode-toggle" role="tablist" aria-label="系列阅读模式">
              <button
                type="button"
                role="tab"
                aria-selected={desktopMode === 'page'}
                className={desktopMode === 'page' ? 'active' : ''}
                onClick={() => setDesktopMode('page')}
              >
                <Columns2 size={14} />
                <span>翻页</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={desktopMode === 'strip'}
                className={desktopMode === 'strip' ? 'active' : ''}
                onClick={() => setDesktopMode('strip')}
              >
                <Rows3 size={14} />
                <span>连读</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="header-icon-btn"
            onClick={openFullscreenViewer}
            title="全屏看原图 / 缩放"
            aria-label="全屏看原图"
          >
            <Maximize2 size={15} />
          </button>
          <button
            type="button"
            className="header-icon-btn"
            onClick={handleCopyLink}
            title="复制直达链接"
            aria-label="复制链接"
          >
            <Link2 size={16} />
          </button>
        </div>
      </div>

      {/* 手机端专属：把标题、日期与注记（红圈部分）放在图片上方 */}
      <div className="ep-mobile-top-note">{headerAndNoteBlock}</div>

      <div className="ep-layout">
        <section
          className={`ep-media-col ${isSeries && desktopMode === 'strip' ? 'is-strip' : ''} ${
            isTallImage && tallFitMode === 'width' && (!isSeries || desktopMode === 'page') ? 'is-tall-read' : ''
          }`}
        >
          {(!isSeries || desktopMode === 'page') && (
            <div
              className={`ep-stage-desktop ${isTallImage && tallFitMode === 'width' ? 'is-tall-width' : ''}`}
            >
              {isTallImage && (
                <div className="ep-tall-toolbar">
                  <button
                    type="button"
                    className={tallFitMode === 'width' ? 'active' : ''}
                    onClick={() => setTallFitMode('width')}
                    title="按可读宽度展开，纵向滚动看清小字"
                  >
                    宽读看清字
                  </button>
                  <button
                    type="button"
                    className={tallFitMode === 'fit' ? 'active' : ''}
                    onClick={() => setTallFitMode('fit')}
                    title="缩小至一屏查看全图比例"
                  >
                    整图概览
                  </button>
                </div>
              )}

              <button
                type="button"
                className="stage-nav-btn stage-prev"
                disabled={!canGoPrev}
                onClick={() => slideTo(-1)}
                title={
                  !neighborItems.prev && prevMonthKey
                    ? `进入上一展馆（${prevMonthKey}）最后一张`
                    : undefined
                }
                aria-label={isSeries ? '上一页' : '上一件'}
              >
                <ChevronLeft size={24} />
              </button>

              {isTallImage && tallFitMode === 'width' ? (
                <div className="ep-tall-scroll-wrap">
                  <img
                    src={resolveAssetUrl(config, active.year, active.fullPath)}
                    alt={getDisplayTitle(active)}
                    className="ep-tall-img"
                    decoding="async"
                    onClick={openFullscreenViewer}
                  />
                  {isSeries && (
                    <span className="ep-page-counter tabular">
                      {safePageIdx + 1} / {seriesItems.length}
                    </span>
                  )}
                </div>
              ) : (
                /* 真·三栏连续滑动视口：prev | active | next */
                <div
                  ref={stageRef}
                  className="ep-carousel-viewport"
                  onTouchStart={onTouchStart}
                  onTouchMove={onTouchMove}
                  onTouchEnd={onTouchEnd}
                >
                  <div className="ep-carousel-track" style={trackStyle}>
                    <CarouselSlide slot="prev" item={prevItem} config={config} />
                    <CarouselSlide slot="current" item={active} config={config} onImageClick={openFullscreenViewer} />
                    <CarouselSlide slot="next" item={nextItem} config={config} />
                  </div>
                  {isSeries && (
                    <span className="ep-page-counter tabular">
                      {safePageIdx + 1} / {seriesItems.length}
                    </span>
                  )}
                </div>
              )}

              <button
                type="button"
                className="stage-nav-btn stage-next"
                disabled={!canGoNext}
                onClick={() => slideTo(1)}
                title={
                  !neighborItems.next && nextMonthKey
                    ? `进入下一展馆（${nextMonthKey}）第一张`
                    : undefined
                }
                aria-label={isSeries ? '下一页' : '下一件'}
              >
                <ChevronRight size={24} />
              </button>

              {isSeries && (
                <div className="series-thumb-rail ep-thumb-rail">
                  {seriesItems.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      className={`rail-thumb ${i === safePageIdx ? 'active' : ''}`}
                      onClick={() => setPageIdx(i)}
                      aria-label={`跳至第 ${i + 1} 页`}
                    >
                      <img src={resolveAssetUrl(config, it.year, it.thumbPath)} alt="" />
                      <span>{i + 1}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {isSeries && desktopMode === 'strip' && (
            <div className="strip-reader ep-strip-reader">
              {seriesItems.map((it, i) => (
                <figure key={it.id} className="strip-frame">
                  <img
                    src={resolveAssetUrl(config, it.year, it.fullPath)}
                    alt={getDisplayTitle(it, i + 1)}
                    onClick={() => {
                      setPageIdx(i);
                      setFullscreen(true);
                    }}
                  />
                  <figcaption>
                    <span className="tabular">
                      第 {i + 1} / {seriesItems.length} 页 · {it.catalogNo}
                    </span>
                    {it.caption && <p>{it.caption}</p>}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}

          <div className="ep-swipe-hint">
            ← 左右滑动衔接切换{isSeries ? '页面' : '展品'} · 点击图片全屏查看 →
          </div>
          <div className="ep-mobile-pager">
            <button type="button" className="btn-ghost compact" disabled={!canGoPrev} onClick={() => slideTo(-1)}>
              <ChevronLeft size={15} />
              {isSeries && safePageIdx > 0
                ? '上一页'
                : !neighborItems.prev && prevMonthKey
                  ? `${prevMonthKey.slice(5)}月末`
                  : '上一件'}
            </button>
            <span className="tabular ep-mobile-pager-text">
              {isSeries ? `${safePageIdx + 1} / ${seriesItems.length}` : `#${String(targetItem.order).padStart(3, '0')}`}
            </span>
            <button type="button" className="btn-ghost compact" disabled={!canGoNext} onClick={() => slideTo(1)}>
              {isSeries && safePageIdx < seriesItems.length - 1
                ? '下一页'
                : !neighborItems.next && nextMonthKey
                  ? `${nextMonthKey.slice(5)}月首`
                  : '下一件'}
              <ChevronRight size={15} />
            </button>
          </div>
        </section>

        <aside className="ep-info-col">
          {/* 桌面端专属：X 推文栏顶部标题与注记 */}
          <div className="ep-desktop-top-note">{headerAndNoteBlock}</div>

          <div className="ep-actions">
            <button type="button" className="btn-primary compact" onClick={handleExport} disabled={exporting}>
              <Download size={15} />
              <span>{exporting ? '裱糊中...' : '导出分享卡'}</span>
            </button>
            <button type="button" className="btn-ghost compact" onClick={onRandomNext}>
              <Shuffle size={15} />
              <span>随机下一件</span>
            </button>
            <button type="button" className="btn-ghost compact" onClick={handleCopyLink}>
              <Link2 size={15} />
              <span>复制链接</span>
            </button>
          </div>
          {feedback && <p className="dossier-feedback">{feedback}</p>}

          {/* 馆长专属「调试模式」编辑面板（仅登录馆长且处于馆长视角时可见） */}
          {isCuratorMode && (
            <section className="ep-debug-card" aria-label="馆长调试模式">
              <div className="ep-debug-head">
                <div className="ep-debug-title">
                  <Wrench size={15} />
                  <span>馆长调试模式</span>
                </div>
                <span className="ep-debug-badge">仅馆长可见</span>
              </div>

              <div className="ep-debug-quick-row">
                {onUpdateHomepageConfig && (
                  <>
                    <button
                      type="button"
                      className={`btn-ghost compact ${isFeaturedTreasure ? 'is-accent-active' : ''}`}
                      onClick={handleToggleFeaturedTreasure}
                    >
                      <Crown size={14} />
                      <span>{isFeaturedTreasure ? '已是镇馆之宝' : '设为镇馆之宝'}</span>
                    </button>
                    <button
                      type="button"
                      className={`btn-ghost compact ${isRecommendedNow ? 'is-accent-active' : ''}`}
                      onClick={handleSetDailyRecommended}
                    >
                      <Star size={14} />
                      <span>{isRecommendedNow ? '已锁为推荐' : '设为馆藏推荐'}</span>
                    </button>
                  </>
                )}
                {onStartMergeSeries && (
                  <button
                    type="button"
                    className={`btn-ghost compact ep-debug-merge-btn ${isSeries ? 'is-accent-active' : ''}`}
                    onClick={() => onStartMergeSeries(active)}
                    title="跳至本月图片一览视角，以当前图片为中心点选要合并的组图"
                  >
                    <Layers size={14} />
                    <span>{isSeries ? `管理组图（${seriesItems.length} 张）` : '合并组图'}</span>
                  </button>
                )}
              </div>

              <div className="ep-debug-fields">
                <label>
                  <span>展品标题</span>
                  <input
                    type="text"
                    value={debugTitle}
                    onChange={(e) => setDebugTitle(e.target.value)}
                    placeholder="填写展品标题..."
                  />
                </label>

                <label>
                  <span>考据注释</span>
                  <textarea
                    rows={4}
                    value={debugCaption}
                    onChange={(e) => setDebugCaption(e.target.value)}
                    placeholder="填写历史背景、梗来源或考据注释..."
                  />
                </label>

                <div className="ep-debug-tags-block">
                  <div className="ep-debug-tags-head">
                    <span className="ep-debug-label">专题标签（点击增删）</span>
                    {onCreateEvent && (
                      <button
                        type="button"
                        className={`ep-debug-add-tag-btn ${showNewTag ? 'is-open' : ''}`}
                        onClick={() => setShowNewTag((v) => !v)}
                        title="直接创建新专题标签"
                        aria-label="创建新专题标签"
                      >
                        <Plus size={14} />
                        <span>新建专题</span>
                      </button>
                    )}
                  </div>
                  {showNewTag && onCreateEvent && (
                    <div className="ep-debug-newtag-row">
                      <input
                        type="text"
                        value={newTagTitle}
                        onChange={(e) => setNewTagTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickCreateTag();
                          }
                        }}
                        placeholder="新专题名（如：AI笑话）"
                        autoFocus
                      />
                      <select
                        value={newTagCat}
                        onChange={(e) => setNewTagCat(e.target.value as 'event' | 'ip')}
                        aria-label="新专题类型"
                      >
                        <option value="ip">IP梗</option>
                        <option value="event">事件</option>
                      </select>
                      <button
                        type="button"
                        className="btn-primary compact"
                        disabled={newTagBusy}
                        onClick={() => void handleQuickCreateTag()}
                      >
                        {newTagBusy ? '…' : '创建'}
                      </button>
                    </div>
                  )}
                  {(() => {
                    const eventList = events.filter((e) => e.category !== 'ip');
                    const ipList = events.filter((e) => e.category === 'ip');
                    const renderTagBtn = (ev: HistoricalEvent) => {
                      const activeTag = debugEventIds.includes(ev.id);
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          className={`ep-debug-tag-btn ${ev.category === 'ip' ? 'is-ip' : 'is-event'} ${activeTag ? 'is-on' : ''}`}
                          onClick={() => toggleDebugEvent(ev.id)}
                        >
                          {activeTag ? '✓ ' : '+ '}
                          {ev.title}
                        </button>
                      );
                    };
                    return (
                      <div className="ep-debug-tag-groups">
                        {eventList.length > 0 && (
                          <div className="ep-debug-tag-group">
                            <span className="ep-debug-sublabel is-event">重大事件</span>
                            <div className="ep-debug-tag-grid">{eventList.map(renderTagBtn)}</div>
                          </div>
                        )}
                        <div className="ep-debug-tag-group">
                          <span className="ep-debug-sublabel is-ip">IP 与圈层梗</span>
                          <div className="ep-debug-tag-grid">
                            {ipList.map(renderTagBtn)}
                            {onCreateEvent && !showNewTag && (
                              <button
                                type="button"
                                className="ep-debug-tag-btn ep-debug-tag-plus"
                                onClick={() => setShowNewTag(true)}
                                title="直接创建新专题标签"
                                aria-label="新建专题标签"
                              >
                                <Plus size={14} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="ep-debug-kw-block">
                  <span className="ep-debug-label">索引关键词（回车或空格添加，点 × 删除）</span>
                  {debugKeywords.length > 0 && (
                    <div className="ep-debug-kw-chips">
                      {debugKeywords.map((kw) => (
                        <span key={kw} className="ep-debug-kw-chip">
                          <span>{kw}</span>
                          <button
                            type="button"
                            onClick={() => setDebugKeywords((prev) => prev.filter((x) => x !== kw))}
                            aria-label={`移除关键词 ${kw}`}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="ep-debug-kw-input-row">
                    <input
                      type="text"
                      value={debugKwInput}
                      onChange={(e) => setDebugKwInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          commitKwInput();
                        }
                      }}
                      placeholder="输入关键词，支持空格/逗号批量添加"
                    />
                    <button type="button" className="btn-ghost compact" onClick={commitKwInput}>
                      添加
                    </button>
                  </div>
                </div>

                <label className="check-toggle">
                  <input
                    type="checkbox"
                    checked={debugTreasure}
                    onChange={(e) => setDebugTreasure(e.target.checked)}
                  />
                  <span>标记为「镇馆」档案印记</span>
                </label>

                <button
                  type="button"
                  className="btn-primary compact ep-debug-save-btn"
                  disabled={deleting}
                  onClick={handleSaveDebug}
                >
                  <Save size={14} />
                  <span>{debugSaving ? '加入队列...' : '保存并后台同步'}</span>
                </button>

                {onDeleteExhibit && (
                  <div className="ep-debug-danger-zone">
                    {!confirmDelete ? (
                      <button
                        type="button"
                        className="ep-debug-delete-btn"
                        disabled={debugSaving || deleting}
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 size={14} />
                        <span>删除此展品</span>
                      </button>
                    ) : (
                      <div className="ep-debug-delete-confirm" role="alertdialog" aria-label="确认删除展品">
                        <span className="ep-debug-delete-prompt">
                          确定删除 <strong>{active.catalogNo}</strong>？（仅馆长可操作）
                        </span>
                        <div className="ep-debug-delete-actions">
                          <button
                            type="button"
                            className="ep-debug-delete-yes"
                            disabled={deleting}
                            onClick={() => void handleConfirmDelete()}
                          >
                            {deleting ? '删除中...' : '确认删除'}
                          </button>
                          <button
                            type="button"
                            className="btn-ghost compact"
                            disabled={deleting}
                            onClick={() => setConfirmDelete(false)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 文物登记卡（专题标签移入此处，明显可点击变色！） */}
          <section className="ep-dossier-card">
            <h2 className="dossier-subtitle">馆藏文物登记卡</h2>
            <dl className="dossier-table">
              <div>
                <dt>馆藏编号</dt>
                <dd className="tabular">{active.catalogNo}</dd>
              </div>
              {linkedEvents.length > 0 && (
                <div>
                  <dt>关联专题</dt>
                  <dd className="ep-dossier-tags">
                    {linkedEvents.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        className="ep-tag-link"
                        onClick={() => onOpenEvent(ev.id)}
                      >
                        #{ev.title} ↗
                      </button>
                    ))}
                  </dd>
                </div>
              )}
              {(active.keywords && active.keywords.length > 0) && (
                <div>
                  <dt>索引关键词</dt>
                  <dd className="ep-dossier-tags">
                    {active.keywords.map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        className="ep-kw-link"
                        onClick={() => onSearchWord?.(kw)}
                        title={`检索全馆包含「${kw}」的展品`}
                      >
                        {kw}
                      </button>
                    ))}
                  </dd>
                </div>
              )}
              <div>
                <dt>介质形制</dt>
                <dd>{active.material}</dd>
              </div>
              <div>
                <dt>保存品相</dt>
                <dd>{active.condition}</dd>
              </div>
              <div>
                <dt>尺幅体积</dt>
                <dd className="tabular">
                  {active.width} × {active.height} px · 原图 {formatBytes(active.origBytes)}
                </dd>
              </div>
              {isSeries && (
                <div>
                  <dt>系列页数</dt>
                  <dd className="tabular">
                    第 {safePageIdx + 1} 页 / 共 {seriesItems.length} 页
                  </dd>
                </div>
              )}
            </dl>
          </section>

          <GiscusPanel config={config} term={discussionTerm} theme={theme} />

          {relatedItems.length > 0 && (
            <section className="ep-related">
              <h2 className="dossier-subtitle">{inContext ? '本展厅相邻切片' : '同月相邻切片'}</h2>
              <div className="ep-related-grid">
                {relatedItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    className="ep-related-tile"
                    onClick={() => onOpenExhibitId(it.id)}
                    title={getDisplayTitle(it)}
                  >
                    <img
                      src={resolveAssetUrl(config, it.year, it.thumbPath)}
                      alt={getDisplayTitle(it)}
                      loading="lazy"
                    />
                  </button>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>

      {/* 升级版全屏高清查看器：支持滚轮缩放、拖拽平移、长图宽读与 1:1 原尺寸 */}
      {fullscreen && (
        <div
          className="ep-fullscreen-overlay is-zoom-viewer"
          role="dialog"
          aria-modal="true"
          onWheel={(e) => {
            if (fsMode === 'width' || fsMode === 'actual') return;
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.25 : -0.25;
            setFsZoom((z) => {
              const nz = Math.min(4, Math.max(0.5, Number((z + delta).toFixed(2))));
              if (nz <= 1) setFsPan({ x: 0, y: 0 });
              return nz;
            });
          }}
        >
          <div className="ep-fs-toolbar">
            <span className="ep-fs-counter-inline tabular">
              {isSeries ? `${safePageIdx + 1} / ${seriesItems.length} · ` : ''}
              {active.catalogNo}
            </span>
            <div className="ep-fs-btn-group">
              <button
                type="button"
                className={fsMode === 'width' ? 'active' : ''}
                onClick={() => {
                  setFsMode('width');
                  setFsZoom(1);
                  setFsPan({ x: 0, y: 0 });
                }}
              >
                宽读长图
              </button>
              <button
                type="button"
                className={fsMode === 'fit' ? 'active' : ''}
                onClick={() => {
                  setFsMode('fit');
                  setFsZoom(1);
                  setFsPan({ x: 0, y: 0 });
                }}
              >
                适应屏幕
              </button>
              <button
                type="button"
                className={fsMode === 'actual' ? 'active' : ''}
                onClick={() => {
                  setFsMode('actual');
                  setFsZoom(1);
                  setFsPan({ x: 0, y: 0 });
                }}
              >
                1:1 原图
              </button>
              <button
                type="button"
                onClick={() => {
                  setFsMode('fit');
                  setFsZoom((z) => {
                    const nz = Math.max(0.5, Number((z - 0.5).toFixed(2)));
                    if (nz <= 1) setFsPan({ x: 0, y: 0 });
                    return nz;
                  });
                }}
                aria-label="缩小"
              >
                <ZoomOut size={15} />
              </button>
              <span className="ep-fs-zoom-val tabular">{Math.round(fsZoom * 100)}%</span>
              <button
                type="button"
                onClick={() => {
                  setFsMode('fit');
                  setFsZoom((z) => Math.min(4, Number((z + 0.5).toFixed(2))));
                }}
                aria-label="放大"
              >
                <ZoomIn size={15} />
              </button>
              <button
                type="button"
                className="ep-fs-close-btn"
                onClick={() => setFullscreen(false)}
                aria-label="退出全屏"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {fsMode === 'width' || fsMode === 'actual' ? (
            <div className="ep-fs-scroll-stage" onClick={() => setFullscreen(false)}>
              <img
                src={resolveAssetUrl(config, active.year, active.fullPath)}
                alt={getDisplayTitle(active)}
                className={fsMode === 'actual' ? 'ep-fs-img-actual' : 'ep-fs-img-width'}
                draggable={false}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setFsMode(fsMode === 'actual' ? 'width' : 'actual');
                }}
              />
            </div>
          ) : (
            <div
              className="ep-fs-pan-stage"
              onClick={() => {
                if (fsZoom <= 1) setFullscreen(false);
              }}
              onMouseDown={(e) => {
                if (fsZoom <= 1) return;
                e.preventDefault();
                fsPanDragRef.current = { sx: e.clientX, sy: e.clientY, ox: fsPan.x, oy: fsPan.y };
              }}
              onMouseMove={(e) => {
                const d = fsPanDragRef.current;
                if (!d) return;
                setFsPan({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) });
              }}
              onMouseUp={() => {
                fsPanDragRef.current = null;
              }}
              onMouseLeave={() => {
                fsPanDragRef.current = null;
              }}
            >
              <img
                src={resolveAssetUrl(config, active.year, active.fullPath)}
                alt={getDisplayTitle(active)}
                className={`ep-fs-img-fit ${fsZoom > 1 ? 'is-zoomed' : ''}`}
                style={{
                  transform: `translate3d(${fsPan.x}px, ${fsPan.y}px, 0) scale(${fsZoom})`,
                }}
                draggable={false}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (fsZoom > 1) {
                    setFsZoom(1);
                    setFsPan({ x: 0, y: 0 });
                  } else {
                    setFsZoom(2);
                  }
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
