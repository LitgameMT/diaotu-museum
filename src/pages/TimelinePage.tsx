import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Calendar, Layers } from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig } from '../types';
import { groupIntoUnits, prefetchMonthItems, resolveAssetUrl } from '../lib/data';
import { SeriesExhibitCard, SingleExhibitCard } from '../components/GalleryCard';
import { SealStamp } from '../components/MuseumIcons';

const PAGE_BATCH = 60;

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  activeYm: string;
  items: ExhibitItem[];
  loading: boolean;
  seriesList: ExhibitSeries[];
  events: HistoricalEvent[];
  onSelectMonth: (ym: string) => void;
  onOpenExhibit: (item: ExhibitItem) => void;
  onOpenEvent: (eventId: string) => void;
}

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
}) => {
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [onlySeries, setOnlySeries] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const eventsById = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

  const years = useMemo(() => Array.from(new Set(months.map((m) => m.year))).sort((a, b) => a - b), [months]);
  const activeMonth = useMemo(() => months.find((m) => m.key === activeYm) || months[0], [months, activeYm]);
  const activeYear = activeMonth?.year || years[0];
  const activeYearRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeYearRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [activeYear]);

  // 切换月份或筛选时重置分批计数，并静默预加载相邻上下月 JSON（跨月翻馆 0ms 瞬开！）
  useEffect(() => {
    setVisibleCount(PAGE_BATCH);
  }, [activeYm, eventFilter, onlySeries, sortOrder]);

  useEffect(() => {
    if (!activeMonth) return;
    const idx = months.findIndex((m) => m.key === activeMonth.key);
    const t = window.setTimeout(() => {
      if (idx > 0) prefetchMonthItems(months[idx - 1].key);
      if (idx >= 0 && idx < months.length - 1) prefetchMonthItems(months[idx + 1].key);
    }, 350);
    return () => window.clearTimeout(t);
  }, [activeMonth, months]);

  const monthsInYear = useMemo(() => months.filter((m) => m.year === activeYear), [months, activeYear]);

  // 该月关联到的高频专题关键词（按件数倒序）
  const monthEvents = useMemo(() => {
    const idCount = new Map<string, number>();
    for (const it of items) {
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
  }, [items, eventsById]);

  const annotatedCount = useMemo(
    () => items.filter((it) => it.caption?.trim() || it.title?.trim()).length,
    [items]
  );

  const filteredItems = useMemo(() => {
    if (eventFilter === 'all') return items;
    if (eventFilter === 'annotated') return items.filter((it) => it.caption?.trim() || it.title?.trim());
    return items.filter((it) => (it.eventIds || []).includes(eventFilter));
  }, [items, eventFilter]);

  const units = useMemo(() => {
    const grouped = groupIntoUnits(filteredItems, seriesList, sortOrder);
    return onlySeries ? grouped.filter((u) => u.kind === 'series') : grouped;
  }, [filteredItems, seriesList, sortOrder, onlySeries]);

  const seriesCount = useMemo(
    () => groupIntoUnits(items, seriesList, 'asc').filter((u) => u.kind === 'series').length,
    [items, seriesList]
  );

  // 触底自动追加下一批卡片（大月 450+ 张也能首帧瞬开！）
  useEffect(() => {
    if (visibleCount >= units.length) return;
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
  }, [visibleCount, units.length]);

  const visibleUnits = useMemo(() => units.slice(0, visibleCount), [units, visibleCount]);

  return (
    <main className="container hall-main">
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text={String(activeMonth?.year || '').slice(2) || '史'} size={38} />
          <div>
            <h1>{activeMonth ? `${activeMonth.label}展厅` : '基本陈列'}</h1>
            <p className="hall-subtitle">
              {activeMonth?.eraTitle
                ? `${activeMonth.eraTitle} · ${activeMonth.eraSubtitle || '按保存时间序陈列'}`
                : '按互联网保存时间顺序编目，连续保存的切片彼此相邻。'}
            </p>
          </div>
        </div>
        {activeMonth && (
          <div className="hall-summary-meta tabular">
            <span>{items.length} 件展品</span>
            <span>{seriesCount} 组系列</span>
            <span>{activeMonth.animatedCount} 幅动图</span>
          </div>
        )}
      </div>

      {/* 年份分段条（手机端可完整横滑，不裁切） + 本月高频关键词 */}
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
                  const first = months.find((m) => m.year === y);
                  if (first) {
                    setEventFilter('all');
                    onSelectMonth(first.key);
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
              全部 <span className="tabular">{items.length}</span>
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

      {/* 工具控制栏：月份下拉（原「全部展品」位置）+ 仅看系列 + 排序 */}
      <div className="hall-toolbar">
        <div className="hall-toolbar-left">
          <label className="select-wrap month-select-wrap">
            <Calendar size={15} />
            <select
              value={activeYm}
              onChange={(e) => {
                setEventFilter('all');
                onSelectMonth(e.target.value);
              }}
              aria-label="选择月份"
            >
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
        </div>

        <button
          type="button"
          className="btn-ghost compact"
          onClick={() => setSortOrder((s) => (s === 'asc' ? 'desc' : 'asc'))}
        >
          {sortOrder === 'asc' ? <ArrowUpNarrowWide size={15} /> : <ArrowDownWideNarrow size={15} />}
          <span>{sortOrder === 'asc' ? '正序（保存先后）' : '倒序（最新在前）'}</span>
        </button>
      </div>

      {/* 当前选中专题的直达提示条 */}
      {eventFilter !== 'all' && eventFilter !== 'annotated' && (() => {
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

      {/* 展墙网格 */}
      {loading ? (
        <div className="hall-loading">正在布展中，请稍候...</div>
      ) : units.length === 0 ? (
        <div className="hall-empty">当前筛选条件下没有匹配展品，可切换至「全部」。</div>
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
                  onClick={() => onOpenExhibit(u.items[0])}
                />
              ) : (
                <SingleExhibitCard
                  key={u.item.id}
                  item={u.item}
                  config={config}
                  eventsById={eventsById}
                  onClick={() => onOpenExhibit(u.item)}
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

      {/* 底部翻月引导 */}
      {activeMonth && (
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

      <div hidden>
        {activeMonth?.coverThumb && (
          <img src={resolveAssetUrl(config, activeMonth.year, activeMonth.coverThumb)} alt="" />
        )}
      </div>
    </main>
  );
};
