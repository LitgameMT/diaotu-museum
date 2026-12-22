import React, { useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, CalendarRange, Layers } from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig } from '../types';
import { groupIntoUnits, resolveAssetUrl } from '../lib/data';
import { SeriesExhibitCard, SingleExhibitCard } from '../components/GalleryCard';
import { SealStamp } from '../components/MuseumIcons';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  activeYm: string;
  items: ExhibitItem[];
  loading: boolean;
  seriesList: ExhibitSeries[];
  events: HistoricalEvent[];
  onSelectMonth: (ym: string) => void;
  onOpenUnit: (items: ExhibitItem[], series: ExhibitSeries | null, idx?: number) => void;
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
  onOpenUnit,
  onOpenEvent,
}) => {
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [eventFilter, setEventFilter] = useState<string>('all');
  const [onlySeries, setOnlySeries] = useState(false);

  const years = useMemo(() => Array.from(new Set(months.map((m) => m.year))).sort((a, b) => a - b), [months]);
  const activeMonth = useMemo(() => months.find((m) => m.key === activeYm) || months[0], [months, activeYm]);
  const activeYear = activeMonth?.year || years[0];
  const monthsInYear = useMemo(() => months.filter((m) => m.year === activeYear), [months, activeYear]);

  // 该月关联到的所有历史事件（用于展厅顶部策展条与筛选）
  const monthEvents = useMemo(() => {
    const idCount = new Map<string, number>();
    for (const it of items) {
      for (const eid of it.eventIds || []) {
        idCount.set(eid, (idCount.get(eid) || 0) + 1);
      }
    }
    return Array.from(idCount.entries())
      .map(([eid, count]) => {
        const ev = events.find((e) => e.id === eid);
        return ev ? { ev, count } : null;
      })
      .filter((x): x is { ev: HistoricalEvent; count: number } => Boolean(x));
  }, [items, events]);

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

      {/* 年 / 月 两级导航条 */}
      <div className="chronology-bar">
        <div className="segmented-toggle" role="tablist" aria-label="年份选择">
          {years.map((y) => (
            <button
              key={y}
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

        <div className="month-tabs" role="tablist" aria-label="月份选择">
          {monthsInYear.map((m) => (
            <button
              key={m.key}
              type="button"
              role="tab"
              aria-selected={m.key === activeYm}
              className={m.key === activeYm ? 'active' : ''}
              onClick={() => {
                setEventFilter('all');
                onSelectMonth(m.key);
              }}
            >
              <span className="tabular">{m.shortLabel}</span>
              <span className="month-tab-count tabular">{m.count}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 工具控制栏 */}
      <div className="hall-toolbar">
        <div className="hall-toolbar-left">
          <label className="select-wrap">
            <CalendarRange size={15} />
            <select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} aria-label="按历史事件筛选">
              <option value="all">全部展品</option>
              <option value="annotated">仅看已注记</option>
              {monthEvents.map(({ ev, count }) => (
                <option key={ev.id} value={ev.id}>
                  事件：{ev.title}（{count} 件）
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

      {/* 历史事件策展条（集体标注的一大类图） */}
      {monthEvents.length > 0 && (
        <div className="event-curate-strip" aria-label="本月关联历史事件">
          {monthEvents.map(({ ev, count }) => (
            <div key={ev.id} className="event-strip-item">
              <div className="event-strip-text">
                <strong>{ev.title}</strong>
                <span>
                  本月共标注 {count} 件 · {ev.subtitle || ev.description}
                </span>
              </div>
              <div className="event-strip-actions">
                <button
                  type="button"
                  className="inline-link-btn"
                  onClick={() => setEventFilter((f) => (f === ev.id ? 'all' : ev.id))}
                >
                  {eventFilter === ev.id ? '取消筛选' : '仅看此事件'}
                </button>
                <button type="button" className="inline-link-btn" onClick={() => onOpenEvent(ev.id)}>
                  进入专题展厅
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 展墙网格 */}
      {loading ? (
        <div className="hall-loading">正在布展中，请稍候...</div>
      ) : units.length === 0 ? (
        <div className="hall-empty">当前筛选条件下没有匹配展品，可切换至「全部展品」。</div>
      ) : (
        <div className="exhibit-grid">
          {units.map((u) =>
            u.kind === 'series' ? (
              <SeriesExhibitCard
                key={`series-${u.seriesId}`}
                items={u.items}
                series={u.series}
                config={config}
                events={events}
                onClick={() => onOpenUnit(u.items, u.series, 0)}
              />
            ) : (
              <SingleExhibitCard
                key={u.item.id}
                item={u.item}
                config={config}
                events={events}
                onClick={() => onOpenUnit([u.item], null, 0)}
              />
            )
          )}
        </div>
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

      {/* 隐式预取邻居月份的第一张图加速体验 */}
      <div hidden>
        {activeMonth?.coverThumb && (
          <img src={resolveAssetUrl(config, activeMonth.year, activeMonth.coverThumb)} alt="" />
        )}
      </div>
    </main>
  );
};
