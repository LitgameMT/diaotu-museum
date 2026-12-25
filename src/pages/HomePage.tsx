import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, Shuffle } from 'lucide-react';
import type { HistoricalEvent, HotwordsData, MonthMeta, MuseumConfig, SearchEntry } from '../types';
import { CURATOR_NOTES_POOL, getDailyTreasureSeed, resolveAssetUrl } from '../lib/data';
import { CornerOrnament, CuratorChibi, SealStamp } from '../components/MuseumIcons';
import { HotwordsCorner } from '../components/HotwordsCorner';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
  searchIndex: SearchEntry[];
  hotwords: HotwordsData | null;
  onEnterTimeline: (ym?: string) => void;
  onOpenEvents: (eventId?: string) => void;
  onPickEntry: (entry: SearchEntry) => void;
  onRandomVisit: () => void;
  onSearchWord: (word: string) => void;
  onHotwordsUpdated: (next: HotwordsData) => void;
}

export const HomePage: React.FC<Props> = ({
  config,
  months,
  events,
  searchIndex,
  hotwords,
  onEnterTimeline,
  onOpenEvents,
  onPickEntry,
  onRandomVisit,
  onSearchWord,
  onHotwordsUpdated,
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

  const searchById = useMemo(() => new Map(searchIndex.map((x) => [x.id, x])), [searchIndex]);

  // 首页「镇馆之宝」展墙: 全部展示馆长手动置顶的 featuredTreasureIds（不限数量！），不足 8 张再用 isTreasure / 均匀抽样补齐
  const wallPicks = useMemo(() => {
    if (searchIndex.length === 0) return [];
    const chosen: SearchEntry[] = [];
    for (const id of config.featuredTreasureIds || []) {
      const hit = searchById.get(id);
      if (hit && !chosen.some((x) => x.id === hit.id)) {
        chosen.push(hit);
      }
    }
    if (chosen.length < 8) {
      for (const t of searchIndex.filter((x) => x.isTreasure)) {
        if (chosen.length >= 8) break;
        if (!chosen.some((x) => x.id === t.id)) chosen.push(t);
      }
      const step = Math.max(1, Math.floor(searchIndex.length / 8));
      for (let i = 0; i < searchIndex.length && chosen.length < 8; i += step) {
        const cand = searchIndex[i];
        if (!chosen.some((x) => x.id === cand.id)) chosen.push(cand);
      }
    }
    return chosen;
  }, [searchIndex, searchById, config.featuredTreasureIds]);

  const isWallMarquee = wallPicks.length > 8;
  const wallScrollRef = useRef<HTMLDivElement>(null);
  const [wallPaused, setWallPaused] = useState(false);
  const wallHoverRef = useRef(false);

  // 超过 8 件时启用丝滑自动横幅滚播（悬停/触摸自动暂停，到头无缝循环）
  useEffect(() => {
    if (!isWallMarquee || wallPaused) return;
    let rafId = 0;
    let lastTs = 0;
    let frac = 0;
    const step = (ts: number) => {
      const el = wallScrollRef.current;
      if (el && !wallHoverRef.current) {
        if (lastTs === 0) lastTs = ts;
        const dt = Math.min(64, ts - lastTs);
        lastTs = ts;
        const half = el.scrollWidth / 2;
        if (half > el.clientWidth) {
          frac += dt * 0.038; // 约 38px/s，温和典雅不眩晕
          if (frac >= 1) {
            const px = Math.floor(frac);
            frac -= px;
            el.scrollLeft += px;
            if (el.scrollLeft >= half) {
              el.scrollLeft -= half;
            }
          }
        }
      } else {
        lastTs = ts;
      }
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [isWallMarquee, wallPaused]);

  const scrollWallBy = (dir: -1 | 1) => {
    const el = wallScrollRef.current;
    if (!el) return;
    const delta = Math.max(240, Math.floor(el.clientWidth * 0.72)) * dir;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  };

  // 首页「今日馆藏推荐」主卡: 优先使用馆长锁定的 recommendedItemId，否则从 isTreasure 池按日轮换
  const dailyTreasure = useMemo(() => {
    if (searchIndex.length === 0) return null;
    if (config.recommendedItemId) {
      const pinned = searchIndex.find((x) => x.id === config.recommendedItemId);
      if (pinned) return pinned;
    }
    const pool = searchIndex.filter((x) => x.isTreasure);
    if (pool.length > 0) return pool[getDailyTreasureSeed(pool.length)];
    return searchIndex[getDailyTreasureSeed(searchIndex.length)];
  }, [searchIndex, config.recommendedItemId]);

  const dailyCaption = useMemo(() => {
    if (config.recommendedNote?.trim()) return config.recommendedNote.trim();
    const raw = (dailyTreasure?.caption || '').trim();
    if (!raw) {
      return '此件展品暂未补充考据注释，点开详览即可查看馆藏档案，或前往「策展台」补充出处与背景。';
    }
    // 清理旧的「示例注释：」前缀，统一为「考据注释：」
    return raw.replace(/^示例注释[：:]\s*/, '');
  }, [config.recommendedNote, dailyTreasure]);

  const curatorTip = useMemo(() => {
    const idx = getDailyTreasureSeed(CURATOR_NOTES_POOL.length);
    return CURATOR_NOTES_POOL[idx];
  }, []);

  return (
    <main className="home-main">
      {/* 左右两旁 Top 10 热词榜 + 居中宏伟匾额 + 真实馆藏精选展墙 */}
      <section className="hero-plaque">
        <div className="hero-plaque-layout">
          <HotwordsCorner
            hotwords={hotwords}
            onSearchWord={onSearchWord}
            onHotwordsUpdated={onHotwordsUpdated}
          />

          <div className="hero-center-stack">
            <div className="hero-plaque-frame">
              <CornerOrnament className="ornament tl" />
              <CornerOrnament className="ornament tr" />
              <CornerOrnament className="ornament bl" />
              <CornerOrnament className="ornament br" />

              <div className="hero-center-content">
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
            </div>

            {wallPicks.length > 0 && !isWallMarquee && (
              <div className="hero-gallery-strip" aria-label="镇馆之宝精选展墙">
                {wallPicks.map((entry, idx) => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`hero-strip-tile tile-${idx % 4} ${entry.isTreasure || (config.featuredTreasureIds || []).includes(entry.id) ? 'is-pinned-treasure' : ''}`}
                    onClick={() => onPickEntry(entry)}
                    title={`查看 ${entry.title || entry.catalogNo}`}
                  >
                    <img
                      src={resolveAssetUrl(config, entry.year, entry.thumbPath)}
                      alt={entry.title || entry.catalogNo}
                      loading={idx < 4 ? 'eager' : 'lazy'}
                    />
                    {(entry.isTreasure || (config.featuredTreasureIds || []).includes(entry.id)) && (
                      <span className="hero-strip-badge">镇</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {wallPicks.length > 0 && isWallMarquee && (
              <div
                className="hero-gallery-marquee-wrap"
                aria-label="镇馆之宝滚动长卷"
                onMouseEnter={() => { wallHoverRef.current = true; }}
                onMouseLeave={() => { wallHoverRef.current = false; }}
                onTouchStart={() => { wallHoverRef.current = true; }}
                onTouchEnd={() => { window.setTimeout(() => { wallHoverRef.current = false; }, 1200); }}
              >
                <div className="hero-marquee-bar">
                  <span className="hero-marquee-label tabular">
                    镇馆之宝长卷 · 共 {wallPicks.length} 件
                  </span>
                  <div className="hero-marquee-ctrls">
                    <button
                      type="button"
                      className="hero-marquee-btn"
                      onClick={() => setWallPaused((p) => !p)}
                      title={wallPaused ? '恢复自动横幅滚动' : '暂停自动横幅滚动'}
                      aria-label={wallPaused ? '恢复滚动' : '暂停滚动'}
                    >
                      {wallPaused ? <Play size={12} /> : <Pause size={12} />}
                      <span>{wallPaused ? '播放' : '暂停'}</span>
                    </button>
                    <button
                      type="button"
                      className="hero-marquee-btn is-icon"
                      onClick={() => scrollWallBy(-1)}
                      aria-label="向左滚动"
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="hero-marquee-btn is-icon"
                      onClick={() => scrollWallBy(1)}
                      aria-label="向右滚动"
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
                <div className="hero-marquee-viewport" ref={wallScrollRef}>
                  <div className="hero-marquee-track">
                    {[...wallPicks, ...wallPicks].map((entry, idx) => {
                      const isPinned =
                        entry.isTreasure || (config.featuredTreasureIds || []).includes(entry.id);
                      const isClone = idx >= wallPicks.length;
                      return (
                        <button
                          key={`${entry.id}-${idx}`}
                          type="button"
                          aria-hidden={isClone ? true : undefined}
                          tabIndex={isClone ? -1 : 0}
                          className={`hero-strip-tile hero-marquee-tile ${isPinned ? 'is-pinned-treasure' : ''}`}
                          onClick={() => onPickEntry(entry)}
                          title={`查看 ${entry.title || entry.catalogNo}`}
                        >
                          <img
                            src={resolveAssetUrl(config, entry.year, entry.thumbPath)}
                            alt={isClone ? '' : entry.title || entry.catalogNo}
                            loading={idx < 10 ? 'eager' : 'lazy'}
                          />
                          {isPinned && <span className="hero-strip-badge">镇</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 今日馆藏推荐 + Q 版小馆员导览 */}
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
                {dailyTreasure.title ? `${dailyTreasure.title} · ` : ''}
                {dailyTreasure.catalogNo} · 断代于 {dailyTreasure.year} 年 {dailyTreasure.month} 月
              </p>
              <p className="daily-desc">
                <strong className="daily-note-label">考据注释：</strong>
                {dailyCaption}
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
                <button type="button" className="btn-ghost" onClick={() => onPickEntry(dailyTreasure)}>
                  <span>查看文物详档</span>
                  <ArrowRight size={15} />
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
                const coverEntry = searchById.get(ev.coverId);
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
