import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Rows3,
  Shuffle,
  X,
} from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MuseumConfig, ThemeMode } from '../types';
import { formatBytes, getDisplayTitle, resolveAssetUrl } from '../lib/data';
import { exportArtifactCardPng } from '../lib/cardExporter';
import { SealStamp } from './MuseumIcons';
import { GiscusPanel } from './GiscusPanel';

interface Props {
  items: ExhibitItem[]; // 单张长度为 1, 连续系列长度 >= 2
  series: ExhibitSeries | null;
  initialIndex?: number;
  config: MuseumConfig;
  events: HistoricalEvent[];
  theme: ThemeMode;
  onClose: () => void;
  onOpenEvent: (eventId: string) => void;
  onOpenMonth: (ym: string) => void;
  onRandomNext: () => void;
}

export const ExhibitLightbox: React.FC<Props> = ({
  items,
  series,
  initialIndex = 0,
  config,
  events,
  theme,
  onClose,
  onOpenEvent,
  onOpenMonth,
  onRandomNext,
}) => {
  const isSeries = items.length > 1;
  const [index, setIndex] = useState(Math.min(initialIndex, items.length - 1));
  const [viewMode, setViewMode] = useState<'page' | 'strip'>('page');
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState('');

  useEffect(() => {
    setIndex(Math.min(initialIndex, items.length - 1));
    setViewMode('page');
    setExportMsg('');
  }, [items, initialIndex]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (isSeries && viewMode === 'page') {
        if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
        if (e.key === 'ArrowRight') setIndex((i) => Math.min(items.length - 1, i + 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose, isSeries, viewMode, items.length]);

  const active = items[index] || items[0];
  const fullUrl = resolveAssetUrl(config, active.year, active.fullPath);

  const eventIdSet = new Set<string>([...(series?.eventIds || []), ...(active.eventIds || [])]);
  const linkedEvents = Array.from(eventIdSet)
    .map((id) => events.find((e) => e.id === id))
    .filter((e): e is HistoricalEvent => Boolean(e));

  const handleExport = async () => {
    setExporting(true);
    setExportMsg('');
    try {
      await exportArtifactCardPng({
        item: active,
        config,
        events,
        theme,
        seriesCount: isSeries ? items.length : undefined,
      });
      setExportMsg('文物卡片已生成下载');
    } catch (e: any) {
      setExportMsg(String(e?.message || '导出失败（可能受跨域限制）'));
    } finally {
      setExporting(false);
    }
  };

  const discussionTerm = isSeries ? `series-${series?.id || active.seriesId}` : `exhibit-${active.catalogNo}`;

  return (
    <div className="modal-backdrop lightbox-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="lightbox-shell" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-topbar">
          <div className="lightbox-topbar-title">
            <SealStamp text={isSeries ? '系列' : active.isTreasure ? '镇' : '藏'} size={28} />
            <span>
              {isSeries ? series?.title || `${items[0].catalogNo} 连续组图` : getDisplayTitle(active)}
            </span>
          </div>

          <div className="lightbox-topbar-actions">
            {isSeries && (
              <div className="segmented-toggle" role="tablist" aria-label="系列阅读方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'page'}
                  className={viewMode === 'page' ? 'active' : ''}
                  onClick={() => setViewMode('page')}
                >
                  <Columns2 size={14} />
                  <span>翻页</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'strip'}
                  className={viewMode === 'strip' ? 'active' : ''}
                  onClick={() => setViewMode('strip')}
                >
                  <Rows3 size={14} />
                  <span>连读</span>
                </button>
              </div>
            )}
            <button type="button" className="icon-plain-btn" onClick={onClose} aria-label="关闭展品详览">
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="lightbox-body">
          <div className={`lightbox-stage ${viewMode === 'strip' && isSeries ? 'is-strip' : ''}`}>
            {isSeries && viewMode === 'strip' ? (
              <div className="strip-reader">
                {items.map((it, i) => (
                  <figure key={it.id} className="strip-frame">
                    <img
                      src={resolveAssetUrl(config, it.year, it.fullPath)}
                      alt={getDisplayTitle(it, i + 1)}
                    />
                    <figcaption>
                      <span>
                        第 {i + 1} / {items.length} 页 · {it.catalogNo}
                      </span>
                      {it.caption && <p>{it.caption}</p>}
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : (
              <div className="page-reader">
                {isSeries && (
                  <button
                    type="button"
                    className="stage-nav-btn stage-prev"
                    disabled={index === 0}
                    onClick={() => setIndex((i) => Math.max(0, i - 1))}
                    aria-label="上一页"
                  >
                    <ChevronLeft size={24} />
                  </button>
                )}

                <div className="page-image-box">
                  <img src={fullUrl} alt={getDisplayTitle(active)} />
                </div>

                {isSeries && (
                  <button
                    type="button"
                    className="stage-nav-btn stage-next"
                    disabled={index === items.length - 1}
                    onClick={() => setIndex((i) => Math.min(items.length - 1, i + 1))}
                    aria-label="下一页"
                  >
                    <ChevronRight size={24} />
                  </button>
                )}

                {isSeries && (
                  <div className="series-thumb-rail">
                    {items.map((it, i) => (
                      <button
                        key={it.id}
                        type="button"
                        className={`rail-thumb ${i === index ? 'active' : ''}`}
                        onClick={() => setIndex(i)}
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
          </div>

          <aside className="lightbox-dossier">
            <div className="dossier-section">
              <h2 className="dossier-title">馆藏文物登记卡</h2>
              <dl className="dossier-table">
                <div>
                  <dt>馆藏编号</dt>
                  <dd className="tabular">{active.catalogNo}</dd>
                </div>
                <div>
                  <dt>断代年月</dt>
                  <dd>
                    <button
                      type="button"
                      className="inline-link-btn"
                      onClick={() => {
                        onOpenMonth(active.ym);
                        onClose();
                      }}
                    >
                      {active.year} 年 {active.month} 月展馆
                    </button>
                  </dd>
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
                <div>
                  <dt>归档时间</dt>
                  <dd className="tabular">{active.capturedAt}</dd>
                </div>
                {isSeries && (
                  <div>
                    <dt>系列页数</dt>
                    <dd className="tabular">
                      第 {index + 1} 页 / 共 {items.length} 页（连续切片）
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {linkedEvents.length > 0 && (
              <div className="dossier-section">
                <h3 className="dossier-subtitle">关联历史事件</h3>
                <div className="dossier-events">
                  {linkedEvents.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      className="dossier-event-link"
                      onClick={() => {
                        onOpenEvent(ev.id);
                        onClose();
                      }}
                    >
                      <strong>{ev.title}</strong>
                      <span>{ev.period}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="dossier-section">
              <h3 className="dossier-subtitle">馆长注记与史料考据</h3>
              {isSeries && series?.caption && (
                <p className="dossier-note series-note">系列总注：{series.caption}</p>
              )}
              <p className="dossier-note">
                {active.caption?.trim() ||
                  '此件电子文物尚未撰写考据注释。如果你是亲历者，欢迎在下方留言簿补充当年背景，或由馆长在策展台编目补录。'}
              </p>
            </div>

            <div className="dossier-actions">
              <button type="button" className="btn-primary" onClick={handleExport} disabled={exporting}>
                <Download size={16} />
                <span>{exporting ? '正在裱糊卡片...' : '导出文物分享卡'}</span>
              </button>
              <button type="button" className="btn-ghost" onClick={onRandomNext}>
                <Shuffle size={15} />
                <span>随机下一件</span>
              </button>
            </div>
            {exportMsg && <p className="dossier-feedback">{exportMsg}</p>}

            <GiscusPanel config={config} term={discussionTerm} theme={theme} />
          </aside>
        </div>
      </div>
    </div>
  );
};
