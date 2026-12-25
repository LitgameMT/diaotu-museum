import React from 'react';
import { Layers, Play } from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MuseumConfig } from '../types';
import { getDisplayTitle, resolveAssetUrl } from '../lib/data';

interface SingleProps {
  item: ExhibitItem;
  config: MuseumConfig;
  eventsById: Map<string, HistoricalEvent>;
  onClick: () => void;
}

export const SingleExhibitCard: React.FC<SingleProps> = React.memo(
  ({ item, config, eventsById, onClick }) => {
    const thumb = resolveAssetUrl(config, item.year, item.thumbPath);
    const firstEvent = item.eventIds.length > 0 ? eventsById.get(item.eventIds[0]) || null : null;
    const hasNote = Boolean(item.title?.trim() || item.caption?.trim());

    return (
      <button type="button" className="exhibit-card" onClick={onClick}>
        <div className="exhibit-frame">
          <div className="exhibit-image-wrap">
            <img src={thumb} alt={getDisplayTitle(item)} loading="lazy" decoding="async" />
            {item.animated && (
              <span className="corner-mark" title="动态影画">
                <Play size={11} fill="currentColor" />
                动
              </span>
            )}
            {item.isTreasure && (
              <span className="corner-mark treasure-mark" title="镇馆之宝">
                镇馆
              </span>
            )}
          </div>
        </div>

        <div className="exhibit-plate">
          <div className="exhibit-plate-top">
            <span className="exhibit-no">{item.catalogNo}</span>
            {firstEvent && <span className="exhibit-event-hint">{firstEvent.title}</span>}
          </div>
          {hasNote && (
            <div className="exhibit-caption-preview">
              {item.title?.trim() || item.caption.trim()}
            </div>
          )}
        </div>
      </button>
    );
  }
);

interface SeriesProps {
  items: ExhibitItem[];
  series: ExhibitSeries | null;
  config: MuseumConfig;
  eventsById: Map<string, HistoricalEvent>;
  onClick: () => void;
}

/** 连续同系列合并卡: 三层物理错位宣纸叠框, 一眼区分于单张馆藏 */
export const SeriesExhibitCard: React.FC<SeriesProps> = React.memo(
  ({ items, series, config, eventsById, onClick }) => {
    const cover = items[0];
    const thumb = resolveAssetUrl(config, cover.year, cover.thumbPath);
    const title = series?.title?.trim() || cover.title?.trim() || `${cover.catalogNo} 等连续组图`;
    const firstEventId = series?.eventIds?.[0] || cover.eventIds?.[0];
    const firstEvent = firstEventId ? eventsById.get(firstEventId) || null : null;

    return (
      <button type="button" className="exhibit-card series-card" onClick={onClick}>
        <div className="series-stack">
          <div className="series-layer series-layer-back" aria-hidden="true" />
          <div className="series-layer series-layer-mid" aria-hidden="true" />
          <div className="exhibit-frame series-layer-front">
            <div className="exhibit-image-wrap">
              <img src={thumb} alt={title} loading="lazy" decoding="async" />
              <span className="corner-mark series-count-mark">
                <Layers size={12} />
                {items.length} 页
              </span>
            </div>
          </div>
        </div>

        <div className="exhibit-plate">
          <div className="exhibit-plate-top">
            <span className="exhibit-no">{cover.catalogNo} 系列</span>
            {firstEvent && <span className="exhibit-event-hint">{firstEvent.title}</span>}
          </div>
          <div className="exhibit-caption-preview">{title}</div>
        </div>
      </button>
    );
  }
);
