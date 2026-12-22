import React, { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig, SearchEntry } from '../types';
import { groupIntoUnits, loadMonthItems, resolveAssetUrl } from '../lib/data';
import { SeriesExhibitCard, SingleExhibitCard } from '../components/GalleryCard';
import { CuratorChibi, SealStamp } from '../components/MuseumIcons';

interface Props {
  config: MuseumConfig;
  events: HistoricalEvent[];
  months: MonthMeta[];
  seriesList: ExhibitSeries[];
  searchIndex: SearchEntry[];
  activeEventId: string | null;
  onSelectEvent: (eventId: string | null) => void;
  onOpenUnit: (items: ExhibitItem[], series: ExhibitSeries | null, idx?: number) => void;
  onGoCurate: () => void;
}

export const EventsPage: React.FC<Props> = ({
  config,
  events,
  months,
  seriesList,
  searchIndex,
  activeEventId,
  onSelectEvent,
  onOpenUnit,
  onGoCurate,
}) => {
  const activeEvent = activeEventId ? events.find((e) => e.id === activeEventId) || null : null;
  const [loadedItems, setLoadedItems] = useState<ExhibitItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!activeEvent) {
      setLoadedItems([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const idSet = new Set(activeEvent.itemIds);
    const neededMonths = Array.from(
      new Set(searchIndex.filter((s) => idSet.has(s.id)).map((s) => s.ym))
    );
    const fallbackMonths = neededMonths.length > 0 ? neededMonths : months.map((m) => m.key);
    Promise.all(fallbackMonths.map((ym) => loadMonthItems(ym).catch(() => [])))
      .then((chunks) => {
        if (cancelled) return;
        const flat = chunks.flat().filter((it) => idSet.has(it.id) || (it.eventIds || []).includes(activeEvent.id));
        flat.sort((a, b) => a.sortTs - b.sortTs);
        setLoadedItems(flat);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeEvent, searchIndex, months]);

  if (activeEvent) {
    const units = groupIntoUnits(loadedItems, seriesList, 'asc');
    return (
      <main className="container hall-main">
        <button type="button" className="back-link-btn" onClick={() => onSelectEvent(null)}>
          <ArrowLeft size={15} />
          <span>返回全部专题展厅</span>
        </button>

        <div className="event-hero-sheet">
          <div className="event-hero-head">
            <SealStamp text="特" size={40} />
            <div>
              <h1>{activeEvent.title}</h1>
              <p className="hall-subtitle tabular">
                {activeEvent.period} · 跨月汇集 {loadedItems.length} 件展品
              </p>
            </div>
          </div>
          <p className="event-hero-desc">
            {activeEvent.description || activeEvent.subtitle || '本专题汇集了反映同一历史事件的多时期互联网切片。'}
          </p>
        </div>

        {loading ? (
          <div className="hall-loading">正在跨馆调阅文物...</div>
        ) : units.length === 0 ? (
          <div className="hall-empty">该专题下暂无已关联展品，可在「策展台」批量勾选图片归入本专题。</div>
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
      </main>
    );
  }

  return (
    <main className="container hall-main">
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text="特" size={38} />
          <div>
            <h1>专题展厅</h1>
            <p className="hall-subtitle">
              超越单月时间线，对反映同一历史事件或网络热潮的一大类梗图进行集体标注与跨月汇总。
            </p>
          </div>
        </div>
      </div>

      {events.length === 0 ? (
        <div className="empty-hall-banner">
          <CuratorChibi size={54} />
          <div>
            <strong>暂无已开放的专题展厅</strong>
            <p>
              在「策展台」新建历史事件专题并批量勾选相关梗图后，系统会自动在此处陈列。
            </p>
            <button type="button" className="btn-primary compact" style={{ marginTop: 12 }} onClick={onGoCurate}>
              前往策展台建展
            </button>
          </div>
        </div>
      ) : (
        <div className="event-showcase-grid">
          {events.map((ev) => {
            const cover = searchIndex.find((x) => x.id === ev.coverId);
            return (
              <button
                key={ev.id}
                type="button"
                className="event-banner-card"
                onClick={() => onSelectEvent(ev.id)}
              >
                <div className="event-banner-media">
                  {cover ? (
                    <img
                      src={resolveAssetUrl(config, cover.year, cover.thumbPath)}
                      alt={ev.title}
                      loading="lazy"
                    />
                  ) : (
                    <div className="event-banner-placeholder">
                      <SealStamp text="特" size={40} variant="outline" />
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
    </main>
  );
};
