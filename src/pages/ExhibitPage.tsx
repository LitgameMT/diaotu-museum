import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Link2,
  Maximize2,
  Rows3,
  Shuffle,
  X,
} from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MuseumConfig, ThemeMode } from '../types';
import { formatBytes, getDisplayTitle, loadMonthItems, resolveAssetUrl } from '../lib/data';
import { exportArtifactCardPng } from '../lib/cardExporter';
import { SealStamp } from '../components/MuseumIcons';
import { GiscusPanel } from '../components/GiscusPanel';

interface Props {
  exhibitId: string;
  config: MuseumConfig;
  events: HistoricalEvent[];
  seriesList: ExhibitSeries[];
  monthCache: Record<string, ExhibitItem[]>;
  onCacheMonth: (ym: string, items: ExhibitItem[]) => void;
  theme: ThemeMode;
  onBack: () => void;
  onOpenMonth: (ym: string) => void;
  onOpenEvent: (eventId: string) => void;
  onOpenExhibitId: (id: string) => void;
  onRandomNext: () => void;
}

function inferYmFromId(id: string): string | null {
  const m = id.match(/^DT-(\d{4})(\d{2})-/);
  return m ? `${m[1]}-${m[2]}` : null;
}

/**
 * 独立展品详情页（#/exhibit/:id）
 * - 桌面端参照 X（Twitter）媒体详情页：左侧沉浸大图舞台 + 右侧推文式档案信息与评论栏
 * - 手机端参照 Pixiv 手机版：满宽原比例图流 + 左右跟手滑动切图 + 点击纯图全屏查看 + 底部同月相邻推荐
 */
export const ExhibitPage: React.FC<Props> = ({
  exhibitId,
  config,
  events,
  seriesList,
  monthCache,
  onCacheMonth,
  theme,
  onBack,
  onOpenMonth,
  onOpenEvent,
  onOpenExhibitId,
  onRandomNext,
}) => {
  const inferredYm = inferYmFromId(exhibitId);
  const [monthItems, setMonthItems] = useState<ExhibitItem[]>(() =>
    inferredYm && monthCache[inferredYm] ? monthCache[inferredYm] : []
  );
  const [loading, setLoading] = useState(true);
  const [pageIdx, setPageIdx] = useState(0);
  const [desktopMode, setDesktopMode] = useState<'page' | 'strip'>('page');
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  // Pixiv 式跟手左右滑动状态
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    setPageIdx(0);
    setDesktopMode('page');
    setFeedback('');
    setDragOffset(0);
    if (!inferredYm) {
      setLoading(false);
      return;
    }
    if (monthCache[inferredYm]) {
      setMonthItems(monthCache[inferredYm]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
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
  }, [exhibitId, inferredYm, monthCache, onCacheMonth]);

  const targetItem = useMemo(
    () => monthItems.find((it) => it.id === exhibitId) || null,
    [monthItems, exhibitId]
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

  const isSeries = seriesItems.length > 1;
  const active = seriesItems[pageIdx] || targetItem;

  const neighborIds = useMemo(() => {
    if (!targetItem || monthItems.length === 0) return { prev: null, next: null };
    const idx = monthItems.findIndex((x) => x.id === targetItem.id);
    return {
      prev: idx > 0 ? monthItems[idx - 1].id : null,
      next: idx >= 0 && idx < monthItems.length - 1 ? monthItems[idx + 1].id : null,
    };
  }, [monthItems, targetItem]);

  const goPrev = () => {
    if (isSeries) {
      if (pageIdx > 0) setPageIdx((i) => i - 1);
      else if (neighborIds.prev) onOpenExhibitId(neighborIds.prev);
    } else if (neighborIds.prev) {
      onOpenExhibitId(neighborIds.prev);
    }
  };

  const goNext = () => {
    if (isSeries) {
      if (pageIdx < seriesItems.length - 1) setPageIdx((i) => i + 1);
      else if (neighborIds.next) onOpenExhibitId(neighborIds.next);
    } else if (neighborIds.next) {
      onOpenExhibitId(neighborIds.next);
    }
  };

  const canPrev = isSeries ? pageIdx > 0 || Boolean(neighborIds.prev) : Boolean(neighborIds.prev);
  const canNext = isSeries ? pageIdx < seriesItems.length - 1 || Boolean(neighborIds.next) : Boolean(neighborIds.next);

  // 键盘左右翻页 + Esc 退出全屏
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape' && fullscreen) {
        setFullscreen(false);
        return;
      }
      if (e.key === 'ArrowLeft') goPrev();
      if (e.key === 'ArrowRight') goNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Pixiv 式触摸左右滑动（仅在明显横向滑动时接管，不影响竖滑读长图与评论）
  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    setIsDragging(true);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - start.x;
    const dy = e.touches[0].clientY - start.y;
    if (Math.abs(dx) > Math.abs(dy) * 1.15) {
      // 阻尼感：边缘阻力更大
      const factor = (dx > 0 && !canPrev) || (dx < 0 && !canNext) ? 0.2 : 0.72;
      setDragOffset(Math.max(-140, Math.min(140, dx * factor)));
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    setIsDragging(false);
    setDragOffset(0);
    if (!start || e.changedTouches.length === 0) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      if (dx < 0 && canNext) goNext();
      else if (dx > 0 && canPrev) goPrev();
    }
  };

  const relatedItems = useMemo(() => {
    if (!targetItem || monthItems.length === 0) return [];
    const idx = monthItems.findIndex((x) => x.id === targetItem.id);
    const start = Math.max(0, idx - 4);
    return monthItems.slice(start, idx + 7).filter((x) => x.id !== targetItem.id).slice(0, 6);
  }, [monthItems, targetItem]);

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
        <button type="button" className="back-link-btn" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>返回</span>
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
  const fullImgUrl = resolveAssetUrl(config, active.year, active.fullPath);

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

  const imgStyle: React.CSSProperties = {
    transform: dragOffset ? `translateX(${dragOffset}px)` : undefined,
    transition: isDragging ? 'none' : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
  };

  return (
    <div className="exhibit-page">
      <div className="ep-topbar">
        <div className="ep-topbar-left">
          <button type="button" className="ep-back-btn" onClick={onBack} aria-label="返回上一页">
            <ArrowLeft size={18} />
            <span>返回</span>
          </button>
          <span className="ep-topbar-id tabular">{active.catalogNo}</span>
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
            onClick={() => setFullscreen(true)}
            title="全屏看原图"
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

      <div className="ep-layout">
        <section className={`ep-media-col ${isSeries && desktopMode === 'strip' ? 'is-strip' : ''}`}>
          {(!isSeries || desktopMode === 'page') && (
            <div
              className="ep-stage-desktop"
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
            >
              <button
                type="button"
                className="stage-nav-btn stage-prev"
                disabled={!canPrev}
                onClick={goPrev}
                aria-label={isSeries ? '上一页' : '上一件'}
              >
                <ChevronLeft size={24} />
              </button>

              <div className="ep-stage-img-wrap">
                <img
                  src={fullImgUrl}
                  alt={title}
                  style={imgStyle}
                  onClick={() => setFullscreen(true)}
                />
                {isSeries && (
                  <span className="ep-page-counter tabular">
                    {pageIdx + 1} / {seriesItems.length}
                  </span>
                )}
              </div>

              <button
                type="button"
                className="stage-nav-btn stage-next"
                disabled={!canNext}
                onClick={goNext}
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
                      className={`rail-thumb ${i === pageIdx ? 'active' : ''}`}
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

          {/* 手机端 Pixiv 滑动提示与底栏翻页 */}
          <div className="ep-swipe-hint">
            ← 左右滑动切换{isSeries ? '页面' : '展品'} · 点击图片全屏查看 →
          </div>
          <div className="ep-mobile-pager">
            <button type="button" className="btn-ghost compact" disabled={!canPrev} onClick={goPrev}>
              <ChevronLeft size={15} />
              {isSeries && pageIdx > 0 ? '上一页' : '上一件'}
            </button>
            <span className="tabular ep-mobile-pager-text">
              {isSeries ? `${pageIdx + 1} / ${seriesItems.length}` : `#${String(targetItem.order).padStart(3, '0')}`}
            </span>
            <button type="button" className="btn-ghost compact" disabled={!canNext} onClick={goNext}>
              {isSeries && pageIdx < seriesItems.length - 1 ? '下一页' : '下一件'}
              <ChevronRight size={15} />
            </button>
          </div>
        </section>

        <aside className="ep-info-col">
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

          {linkedEvents.length > 0 && (
            <div className="ep-tags">
              {linkedEvents.map((ev) => (
                <button key={ev.id} type="button" className="kw-btn" onClick={() => onOpenEvent(ev.id)}>
                  #{ev.title}
                </button>
              ))}
            </div>
          )}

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

          <section className="ep-dossier-card">
            <h2 className="dossier-subtitle">馆藏文物登记卡</h2>
            <dl className="dossier-table">
              <div>
                <dt>馆藏编号</dt>
                <dd className="tabular">{active.catalogNo}</dd>
              </div>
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
                    第 {pageIdx + 1} 页 / 共 {seriesItems.length} 页
                  </dd>
                </div>
              )}
            </dl>
          </section>

          <GiscusPanel config={config} term={discussionTerm} theme={theme} />

          {relatedItems.length > 0 && (
            <section className="ep-related">
              <h2 className="dossier-subtitle">同月相邻切片</h2>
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

      {/* Pixiv 式全屏纯图沉浸预览（同样支持左右滑切换 + 点击退出） */}
      {fullscreen && (
        <div
          className="ep-fullscreen-overlay"
          role="dialog"
          aria-modal="true"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <span className="ep-fs-counter tabular">
            {isSeries ? `${pageIdx + 1} / ${seriesItems.length}` : active.catalogNo}
          </span>
          <button
            type="button"
            className="ep-fs-close"
            onClick={() => setFullscreen(false)}
            aria-label="退出全屏"
          >
            <X size={20} />
          </button>
          <div className="ep-fs-img-wrap" onClick={() => setFullscreen(false)}>
            <img src={fullImgUrl} alt={title} style={imgStyle} onClick={(e) => e.stopPropagation()} />
          </div>
        </div>
      )}
    </div>
  );
};
