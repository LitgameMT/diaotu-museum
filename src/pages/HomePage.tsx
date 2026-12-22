import React, { useMemo } from 'react';
import { ArrowRight, Shuffle } from 'lucide-react';
import type { HistoricalEvent, MonthMeta, MuseumConfig, SearchEntry } from '../types';
import { CURATOR_NOTES_POOL, getDailyTreasureSeed, resolveAssetUrl } from '../lib/data';
import { CornerOrnament, CuratorChibi, SealStamp } from '../components/MuseumIcons';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
  searchIndex: SearchEntry[];
  onEnterTimeline: (ym?: string) => void;
  onOpenEvents: (eventId?: string) => void;
  onPickEntry: (entry: SearchEntry) => void;
  onRandomVisit: () => void;
}

export const HomePage: React.FC<Props> = ({
  config,
  months,
  events,
  searchIndex,
  onEnterTimeline,
  onOpenEvents,
  onPickEntry,
  onRandomVisit,
}) => {
  const totalCount = useMemo(() => months.reduce((sum, m) => sum + m.count, 0), [months]);
  const years = useMemo(() => {
    const map = new Map<number, MonthMeta[]>();
    for (const m of months) {
      const arr = map.get(m.year) || [];
      arr.push(m);
      map.set(m.year, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [months]);

  // 首页真实馆藏精选展墙: 跨月份均匀抽 8 张
  const wallPicks = useMemo(() => {
    if (searchIndex.length === 0) return [];
    const treasures = searchIndex.filter((x) => x.isTreasure);
    const chosen: SearchEntry[] = [...treasures];
    const step = Math.max(1, Math.floor(searchIndex.length / 8));
    for (let i = 0; i < searchIndex.length && chosen.length < 8; i += step) {
      const cand = searchIndex[i];
      if (!chosen.some((x) => x.id === cand.id)) chosen.push(cand);
    }
    return chosen.slice(0, 8);
  }, [searchIndex]);

  const dailyTreasure = useMemo(() => {
    if (searchIndex.length === 0) return null;
    const pool = searchIndex.filter((x) => x.isTreasure);
    if (pool.length > 0) return pool[getDailyTreasureSeed(pool.length)];
    return searchIndex[getDailyTreasureSeed(searchIndex.length)];
  }, [searchIndex]);

  const curatorTip = useMemo(() => {
    const idx = getDailyTreasureSeed(CURATOR_NOTES_POOL.length);
    return CURATOR_NOTES_POOL[idx];
  }, []);

  return (
    <main className="home-main">
      {/* 居中宏伟匾额 + 真实馆藏预览拼展舞台 */}
      <section className="hero-plaque">
        <div className="hero-plaque-frame">
          <CornerOrnament className="ornament tl" />
          <CornerOrnament className="ornament tr" />
          <CornerOrnament className="ornament bl" />
          <CornerOrnament className="ornament br" />

          <div className="hero-seal-row">
            <SealStamp text="弔" size={44} />
          </div>
          <h1 className="hero-title">弔图博物馆</h1>
          <p className="hero-subtitle">
            昔人修史于竹帛，今人留影于梗图。编纂新世代的互联网记忆。
          </p>
          <div className="hero-action-row">
            <button type="button" className="btn-primary hero-cta" onClick={() => onEnterTimeline()}>
              <span>步入基本陈列</span>
              <ArrowRight size={17} />
            </button>
          </div>
        </div>

        {wallPicks.length > 0 && (
          <div className="hero-gallery-strip" aria-label="馆藏精选预览">
            {wallPicks.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                className={`hero-strip-tile tile-${idx % 4}`}
                onClick={() => onPickEntry(entry)}
                title={`查看 ${entry.catalogNo}`}
              >
                <img
                  src={resolveAssetUrl(config, entry.year, entry.thumbPath)}
                  alt={entry.title || entry.catalogNo}
                  loading={idx < 4 ? 'eager' : 'lazy'}
                />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 今日镇馆之宝 + Q 版小馆员导览 */}
      {dailyTreasure && (
        <section className="home-section container daily-feature">
          <div className="daily-card">
            <button type="button" className="daily-image-btn" onClick={() => onPickEntry(dailyTreasure)}>
              <img
                src={resolveAssetUrl(config, dailyTreasure.year, dailyTreasure.thumbPath)}
                alt={dailyTreasure.title || dailyTreasure.catalogNo}
              />
            </button>
            <div className="daily-content">
              <div className="daily-title-row">
                <h2>今日馆藏推荐</h2>
                <SealStamp text="典" size={30} variant="outline" />
              </div>
              <p className="daily-meta tabular">
                {dailyTreasure.catalogNo} · 断代于 {dailyTreasure.year} 年 {dailyTreasure.month} 月
              </p>
              <p className="daily-desc">
                {dailyTreasure.caption ||
                  '每一张穿越三年时光的梗图，都是当时语境的琥珀。点开详览，看看你还记不记得它是哪一天的快乐源泉。'}
              </p>
              <div className="daily-guide-line">
                <CuratorChibi size={42} mood="happy" />
                <span>{curatorTip}</span>
              </div>
              <div className="daily-actions">
                <button type="button" className="btn-primary" onClick={onRandomVisit}>
                  <Shuffle size={15} />
                  <span>随机逛展抽一张</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* 基本陈列：编年展厅导览 */}
      <section className="home-section container">
        <div className="section-head">
          <h2>基本陈列</h2>
          <p className="section-desc">
            现已上线 {months.length} 个月度展厅，共计 <span className="tabular">{totalCount}</span> 件电子文物。
          </p>
        </div>

        <div className={`year-corridor ${years.every(([, l]) => l.length <= 2) ? 'is-compact-years' : ''}`}>
          {years.map(([year, list]) => (
            <div key={year} className="year-row">
              <div className="year-pillar">
                <span className="year-num tabular">{year}</span>
                <span className="year-count tabular">
                  {list.reduce((s, m) => s + m.count, 0)} 件
                </span>
              </div>
              <div className="year-months">
                {list.map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    className="month-door-card"
                    onClick={() => onEnterTimeline(m.key)}
                  >
                    <div className="month-door-thumb">
                      {m.coverThumb && (
                        <img
                          src={resolveAssetUrl(config, m.year, m.coverThumb)}
                          alt={m.label}
                          loading="lazy"
                        />
                      )}
                    </div>
                    <div className="month-door-info">
                      <strong>{m.label}</strong>
                      <span className="tabular">
                        {m.count} 件{m.animatedCount > 0 ? ` · 含 ${m.animatedCount} 动图` : ''}
                      </span>
                      {m.eraTitle && <span className="month-door-era">{m.eraTitle}</span>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 专题展厅：重大事件 & IP 与圈层梗 */}
      <section className="home-section container">
        <div className="section-head">
          <h2>专题展厅</h2>
          <p className="section-desc">
            专收影响力广泛的重大事件（如俄乌冲突、高考）与知名 IP 梗（如原神、黑神话：悟空、宫崎英高笑话）。
            {' '}
            <button type="button" className="inline-link-btn" onClick={() => onOpenEvents()}>
              浏览全部 {events.length} 个专题
            </button>
          </p>
        </div>

        {events.length === 0 ? (
          <div className="empty-hall-banner">
            <CuratorChibi size={48} />
            <div>
              <strong>首批专题展厅正在筹备策展</strong>
              <p>馆长可在「策展台」批量勾选一组图片挂接重大事件或 IP 专题，此处将自动开放专题入口。</p>
            </div>
          </div>
        ) : (
          <div className="event-showcase-grid">
            {[...events]
              .sort((a, b) => b.itemIds.length - a.itemIds.length)
              .slice(0, 6)
              .map((ev) => {
                const coverEntry = searchIndex.find((x) => x.id === ev.coverId);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    className="event-banner-card"
                    onClick={() => onOpenEvents(ev.id)}
                  >
                    <div className="event-banner-media">
                      {coverEntry ? (
                        <img
                          src={resolveAssetUrl(config, coverEntry.year, coverEntry.thumbPath)}
                          alt={ev.title}
                          loading="lazy"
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
                        {ev.category === 'ip' ? 'IP 与圈层梗' : '重大事件'} · {ev.period} ·{' '}
                        {ev.itemIds.length > 0 ? `${ev.itemIds.length} 件展品` : '筹备中'}
                      </span>
                      <p>{ev.description || ev.subtitle}</p>
                    </div>
                  </button>
                );
              })}
          </div>
        )}
      </section>
    </main>
  );
};
