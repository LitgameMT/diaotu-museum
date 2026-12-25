import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { HistoricalEvent, MuseumConfig, SearchEntry } from '../types';
import { resolveAssetUrl } from '../lib/data';

interface Props {
  open: boolean;
  initialQuery?: string;
  onClose: () => void;
  searchIndex: SearchEntry[];
  events: HistoricalEvent[];
  config: MuseumConfig;
  onPickExhibit: (entry: SearchEntry) => void;
  onPickEvent: (eventId: string) => void;
}

export const SearchModal: React.FC<Props> = ({
  open,
  initialQuery = '',
  onClose,
  searchIndex,
  events,
  config,
  onPickExhibit,
  onPickEvent,
}) => {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setTimeout(() => inputRef.current?.focus(), 40);
    } else {
      setQuery('');
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const matchedEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return events.slice(0, 4);
    return events.filter(
      (ev) =>
        ev.title.toLowerCase().includes(q) ||
        ev.subtitle.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.period.toLowerCase().includes(q) ||
        (ev.aliases || []).some((a) => a.toLowerCase().includes(q))
    );
  }, [events, query]);

  const matchedItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return searchIndex.filter((x) => x.isTreasure || x.caption || x.title).slice(0, 12);
    }
    return searchIndex
      .filter(
        (x) =>
          x.catalogNo.toLowerCase().includes(q) ||
          x.ym.includes(q) ||
          (x.title || '').toLowerCase().includes(q) ||
          (x.caption || '').toLowerCase().includes(q) ||
          (x.keywords || []).some((k) => k.toLowerCase().includes(q))
      )
      .slice(0, 24);
  }, [searchIndex, query]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="馆藏检索">
      <div className="search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search-input-row">
          <Search size={18} strokeWidth={1.8} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文物编号（如 DT-202512）、年份月份、历史事件或注释..."
          />
          <button className="icon-plain-btn" onClick={onClose} aria-label="关闭检索">
            <X size={18} />
          </button>
        </div>

        <div className="search-results">
          {matchedEvents.length > 0 && (
            <div className="search-section">
              <div className="search-section-title">专题展厅（历史事件）</div>
              <div className="search-event-list">
                {matchedEvents.map((ev) => (
                  <button
                    key={ev.id}
                    className="search-event-row"
                    onClick={() => {
                      onPickEvent(ev.id);
                      onClose();
                    }}
                  >
                    <span className="search-event-name">{ev.title}</span>
                    <span className="search-event-meta">
                      {ev.period} · {ev.itemIds.length} 件展品
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="search-section">
            <div className="search-section-title">
              {query.trim() ? `匹配馆藏（${matchedItems.length} 件）` : '精选与已注记馆藏'}
            </div>
            {matchedItems.length === 0 ? (
              <p className="search-empty">暂未检索到对应文物，可尝试输入 2022-12、2024-06 或 2025-12。</p>
            ) : (
              <div className="search-grid">
                {matchedItems.map((entry) => (
                  <button
                    key={entry.id}
                    className="search-item-card"
                    onClick={() => {
                      onPickExhibit(entry);
                      onClose();
                    }}
                  >
                    <img
                      src={resolveAssetUrl(config, entry.year, entry.thumbPath)}
                      alt={entry.title || entry.catalogNo}
                      loading="lazy"
                    />
                    <div className="search-item-text">
                      <span className="search-item-title">{entry.title || entry.catalogNo}</span>
                      <span className="search-item-sub">
                        {entry.year} 年 {entry.month} 月
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
