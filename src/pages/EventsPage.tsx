import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type {
  BrowseContext,
  EventCategory,
  ExhibitItem,
  ExhibitSeries,
  HistoricalEvent,
  MonthMeta,
  MuseumConfig,
  SearchEntry,
} from '../types';
import { groupIntoUnits, loadMonthsProgressive, prefetchMonthItems, resolveAssetUrl } from '../lib/data';
import { SeriesExhibitCard, SingleExhibitCard } from '../components/GalleryCard';
import { CuratorChibi, SealStamp } from '../components/MuseumIcons';

const PAGE_BATCH = 60;

interface Props {
  config: MuseumConfig;
  events: HistoricalEvent[];
  months: MonthMeta[];
  seriesList: ExhibitSeries[];
  searchIndex: SearchEntry[];
  activeEventId: string | null;
  onSelectEvent: (eventId: string | null) => void;
  onOpenExhibit: (item: ExhibitItem, ctx?: BrowseContext) => void;
  onGoCurate: () => void;
}

const CATEGORY_LABEL: Record<EventCategory, string> = {
  event: '重大事件',
  ip: 'IP 与圈层梗',
};

export const EventsPage: React.FC<Props> = ({
  config,
  events,
  months: _months,
  seriesList,
  searchIndex,
  activeEventId,
  onSelectEvent,
  onOpenExhibit,
  onGoCurate,
}) => {
  const [catFilter, setCatFilter] = useState<'all' | EventCategory>('all');
  const eventsById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const searchById = useMemo(() => new Map(searchIndex.map((s) => [s.id, s])), [searchIndex]);

  const activeEvent = activeEventId ? eventsById.get(activeEventId) || null : null;
  const [loadedItems, setLoadedItems] = useState<ExhibitItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 预计算每个专题涉及的月份列表，供悬停预加载与跨馆渐进调阅复用
  const monthsByEventId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const ev of events) {
      const ymSet = new Set<string>();
      for (const id of ev.itemIds) {
        const hit = searchById.get(id);
        if (hit) ymSet.add(hit.ym);
      }
      map.set(ev.id, Array.from(ymSet).sort().reverse()); // 最新月份优先上屏！
    }
    return map;
  }, [events, searchById]);

  useEffect(() => {
    setVisibleCount(PAGE_BATCH);
    if (!activeEvent) {
      setLoadedItems([]);
      setProgressText('');
      setLoading(false);
      return;
    }
    let cancelled = false;
    const idSet = new Set(activeEvent.itemIds);
    const neededMonths = monthsByEventId.get(activeEvent.id) || [];
    if (neededMonths.length === 0) {
      setLoadedItems([]);
      setProgressText('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setProgressText(`正在调阅 0 / ${neededMonths.length} 个月展馆…`);
    void loadMonthsProgressive(
      neededMonths,
      6,
      (chunks, done, total) => {
        if (cancelled) return;
        const flat = chunks
          .flat()
          .filter((it) => idSet.has(it.id) || (it.eventIds || []).includes(activeEvent.id));
        flat.sort((a, b) => a.sortTs - b.sortTs);
        setLoadedItems(flat);
        if (done > 0) setLoading(false);
        setProgressText(done < total ? `已调阅 ${done} / ${total} 个月（持续载入更多…）` : '');
      },
      () => cancelled
    ).finally(() => {
      if (!cancelled) {
        setLoading(false);
        setProgressText('');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeEvent?.id, monthsByEventId]);

  const units = useMemo(
    () => (activeEvent ? groupIntoUnits(loadedItems, seriesList, 'asc') : []),
    [activeEvent, loadedItems, seriesList]
  );

  // 严格按专题展厅当前展示顺序构造翻页列表
  const eventOrderedIds = useMemo(() => {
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

  const buildEventCtx = (): BrowseContext | undefined => {
    if (!activeEvent) return undefined;
    return {
      source: 'event',
      label: `专题：${activeEvent.title}`,
      itemIds: eventOrderedIds,
      returnHash: `/events/${activeEvent.id}`,
      strict: true,
    };
  };

  useEffect(() => {
    if (!activeEvent || visibleCount >= units.length) return;
    const node = sentinelRef.current;
    if (!node) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((c) => Math.min(units.length, c + PAGE_BATCH));
        }
      },
      { rootMargin: '600px' }
    );
    io.observe(node);
    return () => io.disconnect();
  }, [activeEvent, visibleCount, units.length]);

  const majorEvents = useMemo(() => events.filter((e) => (e.category || 'event') === 'event'), [events]);
  const ipEvents = useMemo(() => events.filter((e) => e.category === 'ip'), [events]);

  if (activeEvent) {
    const visibleUnits = units.slice(0, visibleCount);
    const cat = activeEvent.category || 'event';
    return (
      <main className="container hall-main">
        <button type="button" className="back-link-btn" onClick={() => onSelectEvent(null)}>
          <ArrowLeft size={15} />
          <span>返回全部专题展厅</span>
        </button>

        <div className="event-hero-sheet">
          <div className="event-hero-head">
            <SealStamp text={cat === 'ip' ? '梗' : '事'} size={40} />
            <div>
              <h1>{activeEvent.title}</h1>
              <p className="hall-subtitle tabular">
                {CATEGORY_LABEL[cat]} · {activeEvent.period} · 跨月汇集 {loadedItems.length}
                {activeEvent.itemIds.length > loadedItems.length ? ` / ${activeEvent.itemIds.length}` : ''} 件展品
                {progressText ? ` · ${progressText}` : ''}
              </p>
            </div>
          </div>
          <p className="event-hero-desc">
            {activeEvent.description || activeEvent.subtitle || '本专题汇集了反映同一重大事件或 IP 谱系的多时期切片。'}
          </p>
          {activeEvent.aliases && activeEvent.aliases.length > 0 && (
            <p className="event-aliases-line">
              收录关键词：{activeEvent.aliases.join('、')}
            </p>
          )}
        </div>

        {loading && loadedItems.length === 0 ? (
          <div className="hall-loading">{progressText || '正在跨馆调阅文物...'}</div>
        ) : units.length === 0 ? (
          <div className="hall-empty">
            本专题已设立展厅，暂未批量归入展品。你可在「策展台」勾选对应梗图归入，或用 AI 策展脚本按关键词自动归集。
          </div>
        ) : (
          <>
            <div className="exhibit-grid">
              {visibleUnits.map((u) =>
                u.kind === 'series' ? (
                  <SeriesExhibitCard
                    key={`series-${u.seriesId}`}
                    items={u.items}
                    series={u.series}
                    config={config}
                    eventsById={eventsById}
                    onClick={() => onOpenExhibit(u.items[0], buildEventCtx())}
                  />
                ) : (
                  <SingleExhibitCard
                    key={u.item.id}
                    item={u.item}
                    config={config}
                    eventsById={eventsById}
                    onClick={() => onOpenExhibit(u.item, buildEventCtx())}
                  />
                )
              )}
            </div>
            {visibleCount < units.length && (
              <div ref={sentinelRef} className="hall-load-more">
                <button
                  type="button"
                  className="btn-ghost compact"
                  onClick={() => setVisibleCount((c) => Math.min(units.length, c + PAGE_BATCH))}
                >
                  继续加载（已展示 {visibleCount} / {units.length} 组）
                </button>
              </div>
            )}
          </>
        )}
      </main>
    );
  }

  const prefetchEventMonths = (evId: string) => {
    const list = monthsByEventId.get(evId) || [];
    for (const ym of list.slice(0, 3)) {
      prefetchMonthItems(ym);
    }
  };

  const renderGroup = (title: string, subtitle: string, list: HistoricalEvent[]) => {
    const populated = list.filter((ev) => ev.itemIds.length > 0);
    const planned = list.filter((ev) => ev.itemIds.length === 0);
    return (
      <section className="event-group-section">
        <div className="section-head">
          <h2>{title}</h2>
          <p className="section-desc">{subtitle}</p>
        </div>

        {populated.length > 0 && (
          <div className="event-showcase-grid">
            {populated.map((ev) => {
              const cover = searchById.get(ev.coverId);
              return (
                <button
                  key={ev.id}
                  type="button"
                  className="event-banner-card"
                  onMouseEnter={() => prefetchEventMonths(ev.id)}
                  onFocus={() => prefetchEventMonths(ev.id)}
                  onClick={() => onSelectEvent(ev.id)}
                >
                  <div className="event-banner-media">
                    {cover ? (
                      <img
                        src={resolveAssetUrl(config, cover.year, cover.thumbPath)}
                        alt={ev.title}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className="event-banner-placeholder">
                        <SealStamp text={ev.category === 'ip' ? '梗' : '事'} size={40} variant="outline" />
                      </div>
                    )}
                  </div>
                  <div className="event-banner-body">
                    <h3>{ev.title}</h3>
                    <span className="event-period tabular">
                      {ev.period} · 汇集 {ev.itemIds.length} 件展品
                    </span>
                    <p>{ev.description || ev.subtitle}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {planned.length > 0 && (
          <div className="event-planned-grid" style={{ marginTop: populated.length > 0 ? 18 : 0 }}>
            {planned.map((ev) => (
              <button
                key={ev.id}
                type="button"
                className="event-planned-card"
                onClick={() => onSelectEvent(ev.id)}
              >
                <div className="event-planned-head">
                  <strong>{ev.title}</strong>
                  <span className="tabular">{ev.period}</span>
                </div>
                <p>{ev.description || ev.subtitle}</p>
                <span className="event-planned-meta">常设筹备中 · 待归档入馆</span>
              </button>
            ))}
          </div>
        )}
      </section>
    );
  };

  return (
    <main className="container hall-main">
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text="特" size={38} />
          <div>
            <h1>专题展厅</h1>
            <p className="hall-subtitle">
              专收影响力广泛的重大现实事件与长期演化的 IP 梗图谱系，区别于单月时间线与连续组图。
            </p>
          </div>
        </div>

        <div className="segmented-toggle" role="tablist" aria-label="专题分类">
          <button
            type="button"
            role="tab"
            aria-selected={catFilter === 'all'}
            className={catFilter === 'all' ? 'active' : ''}
            onClick={() => setCatFilter('all')}
          >
            全部（{events.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={catFilter === 'event'}
            className={catFilter === 'event' ? 'active' : ''}
            onClick={() => setCatFilter('event')}
          >
            重大事件（{majorEvents.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={catFilter === 'ip'}
            className={catFilter === 'ip' ? 'active' : ''}
            onClick={() => setCatFilter('ip')}
          >
            IP 与圈层梗（{ipEvents.length}）
          </button>
        </div>
      </div>

      {events.length === 0 ? (
        <div className="empty-hall-banner" style={{ marginTop: 24 }}>
          <CuratorChibi size={54} />
          <div>
            <strong>暂无已开放的专题展厅</strong>
            <p>在「策展台」新建重大事件或 IP 专题后，系统会自动在此处陈列。</p>
            <button type="button" className="btn-primary compact" style={{ marginTop: 12 }} onClick={onGoCurate}>
              前往策展台建展
            </button>
          </div>
        </div>
      ) : (
        <div className="event-groups-wrap">
          {(catFilter === 'all' || catFilter === 'event') &&
            renderGroup(
              '重大事件展区',
              '跨越平台与圈层、具有广泛公共记忆的时代事件切片，如俄乌冲突、高考、AI 大模型浪潮等。',
              majorEvents
            )}
          {(catFilter === 'all' || catFilter === 'ip') &&
            renderGroup(
              'IP 与圈层梗展区',
              '围绕经典游戏、动漫、创作者或电竞生态持续演化的二创模因，如原神、黑神话：悟空、宫崎英高笑话等。',
              ipEvents
            )}
        </div>
      )}
    </main>
  );
};
