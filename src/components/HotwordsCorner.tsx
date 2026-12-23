import React, { useEffect, useState } from 'react';
import { BookOpen, Flame, Pause, Play, RefreshCw, Search, X } from 'lucide-react';
import type { HotwordItem, HotwordsData } from '../types';
import { SealStamp } from './MuseumIcons';

interface Props {
  hotwords: HotwordsData | null;
  onSearchWord: (word: string) => void;
  onHotwordsUpdated?: (next: HotwordsData) => void;
}

const AUTO_PAUSE_KEY = 'diaotu-hotwords-auto-paused';
const REFRESH_INTERVAL_MS = 1000 * 60 * 60 * 6; // 6 小时

export const HotwordsCorner: React.FC<Props> = ({
  hotwords,
  onSearchWord,
  onHotwordsUpdated,
}) => {
  const [modalKind, setModalKind] = useState<'annual' | 'monthly' | null>(null);
  const [annualTab, setAnnualTab] = useState<'meme' | 'ywjz'>('meme');
  const [autoPaused, setAutoPaused] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTO_PAUSE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [fetching, setFetching] = useState(false);
  const [fetchMsg, setFetchMsg] = useState('');
  const [rotateOffset, setRotateOffset] = useState(0);

  const togglePaused = () => {
    setAutoPaused((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AUTO_PAUSE_KEY, next ? '1' : '0');
      } catch {}
      setFetchMsg(next ? '已暂停热词自动抓取与轮播' : '已恢复热词自动抓取与轮播');
      return next;
    });
  };

  // 卡片内 Top 10 词条自动温和轮换（可暂停；共 15 条时在前 10 与后 10 间平滑切换）
  useEffect(() => {
    if (autoPaused || !hotwords?.monthly?.items?.length) return;
    const timer = window.setInterval(() => {
      setRotateOffset((n) => (n === 0 ? 5 : 0));
    }, 10000);
    return () => window.clearInterval(timer);
  }, [autoPaused, hotwords?.monthly?.items?.length]);

  const handleManualFetch = async () => {
    if (fetching) return;
    setFetching(true);
    setFetchMsg('正在更新本月语料池并统计新词...');
    try {
      if (import.meta.env.DEV) {
        const res = await fetch('/__curate/fetch-hotwords', { method: 'POST' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || '抓取失败');
        if (json.data && onHotwordsUpdated) onHotwordsUpdated(json.data);
        setFetchMsg('本月新词速递已更新完毕');
      } else {
        // 线上环境重新拉取最新 hotwords.json（配合 GitHub Actions 定时抓取）
        const res = await fetch(`./data/hotwords.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as HotwordsData;
        if (onHotwordsUpdated) onHotwordsUpdated(data);
        setFetchMsg(`已同步最新新词速递快照（${data.monthly.updatedAt}）`);
      }
    } catch (e: any) {
      setFetchMsg(`抓取失败：${e?.message || e}`);
    } finally {
      setFetching(false);
    }
  };

  // 本地开发模式下若未暂停，定期自动触发后台刷新检查
  useEffect(() => {
    if (autoPaused || !import.meta.env.DEV) return;
    const timer = window.setInterval(() => {
      void handleManualFetch();
    }, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [autoPaused]);

  if (!hotwords) return null;

  const annualTop = hotwords.annual.items.slice(0, 10);
  const monthlyAll = hotwords.monthly.items;
  const monthlyStart = monthlyAll.length > 10 ? rotateOffset % Math.max(1, monthlyAll.length - 9) : 0;
  const monthlyVisible = monthlyAll.slice(monthlyStart, monthlyStart + 10);
  const activeAnnualList: HotwordItem[] =
    annualTab === 'meme' ? hotwords.annual.items : hotwords.annual.yaowenjiaozi;

  const isDev = import.meta.env.DEV;

  return (
    <>
      <aside className="hotword-corner hotword-left" aria-label="26年年度热词">
        <div className="hw-head">
          <div className="hw-title">
            <Flame size={14} className="hw-icon-accent" />
            <span>{hotwords.annual.label}</span>
          </div>
          <button type="button" className="hw-more-btn" onClick={() => setModalKind('annual')}>
            详榜
          </button>
        </div>
        <ol className="hw-list">
          {annualTop.map((it) => (
            <li key={`${it.rank}-${it.word}`}>
              <button
                type="button"
                className="hw-item-btn"
                onClick={() => onSearchWord(it.word.split('/')[0])}
                title={it.note || it.word}
              >
                <span className={`hw-rank tabular ${it.rank <= 3 ? 'is-top' : ''}`}>{it.rank}</span>
                <span className="hw-word">{it.word}</span>
                {it.score !== undefined && <span className="hw-score tabular">{it.score}</span>}
              </button>
            </li>
          ))}
        </ol>
        <div className="hw-foot">
          <span>语料 424 万字实测</span>
        </div>
      </aside>

      <aside className="hotword-corner hotword-right" aria-label={hotwords.monthly.label}>
        <div className="hw-head">
          <div className="hw-title">
            <BookOpen size={14} className="hw-icon-gold" />
            <span>{hotwords.monthly.label}</span>
          </div>
          <button type="button" className="hw-more-btn" onClick={() => setModalKind('monthly')}>
            详榜
          </button>
        </div>
        <ol className="hw-list">
          {monthlyVisible.map((it) => (
            <li key={`${it.rank}-${it.word}`}>
              <button
                type="button"
                className="hw-item-btn"
                onClick={() => onSearchWord(it.word)}
                title={it.note || it.word}
              >
                <span className={`hw-rank tabular ${it.rank <= 3 ? 'is-top' : ''}`}>{it.rank}</span>
                <span className="hw-word">
                  {it.word}
                  {it.revived && <em className="hw-revived-dot" title={it.tag || '老梗翻红'}>翻</em>}
                </span>
                {it.score !== undefined && it.score > 0 ? (
                  <span className="hw-score tabular" title={`跨 ${it.df ?? 1} 个视频/词组命中 ${it.score} 次`}>
                    {it.score}
                  </span>
                ) : (
                  it.tag && <span className="hw-tag">{it.tag.slice(0, 2)}</span>
                )}
              </button>
            </li>
          ))}
        </ol>
        <div className="hw-foot hw-foot-controls">
          <button
            type="button"
            className={`hw-ctrl-btn ${autoPaused ? 'is-paused' : ''}`}
            onClick={togglePaused}
            title={autoPaused ? '恢复自动轮播与本地定时抓取' : '暂停自动轮播与本地定时抓取'}
          >
            {autoPaused ? <Play size={11} /> : <Pause size={11} />}
            <span>{autoPaused ? '已暂停' : '自动中'}</span>
          </button>
          <button
            type="button"
            className="hw-ctrl-btn"
            onClick={handleManualFetch}
            disabled={fetching}
            title={
              isDev
                ? '本地模式：调用 scripts/fetch_hotwords.py 立即重新抓取并提炼'
                : '线上模式：重新拉取服务器最新 hotwords.json 快照（不调用 Python 脚本）'
            }
          >
            <RefreshCw size={11} className={fetching ? 'ep-spin' : ''} />
            <span>{fetching ? '处理中' : isDev ? '重抓' : '同步'}</span>
          </button>
        </div>
      </aside>

      {/* 完整榜单弹窗 */}
      {modalKind && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={() => setModalKind(null)}>
          <div className="hw-modal" onClick={(e) => e.stopPropagation()}>
            <div className="hw-modal-head">
              <div className="hw-modal-title-group">
                <SealStamp text={modalKind === 'annual' ? '年' : '月'} size={34} />
                <div>
                  <h2>{modalKind === 'annual' ? hotwords.annual.label : hotwords.monthly.label}</h2>
                  <p>
                    {modalKind === 'annual'
                      ? `${hotwords.annual.period} · ${hotwords.annual.corpusNote}`
                      : `最近更新：${hotwords.monthly.updatedAt}${
                          hotwords.monthly.windowSpan ? `（语料跨度 ${hotwords.monthly.windowSpan}）` : ''
                        } · ${hotwords.monthly.sources.join('、')}${
                          hotwords.monthly.filteredOldCount !== undefined
                            ? ` · 已拦老词 ${hotwords.monthly.filteredOldCount} 个`
                            : ''
                        }${
                          hotwords.monthly.revivedCount
                            ? ` · 翻红 ${hotwords.monthly.revivedCount} 个`
                            : ''
                        }${
                          hotwords.monthly.webRejectedCount
                            ? `（智谱踢老 ${hotwords.monthly.webRejectedCount}）`
                            : ''
                        }${
                          hotwords.monthly.newDiscoveredCount
                            ? ` · 新入库 ${hotwords.monthly.newDiscoveredCount} 个`
                            : ''
                        }`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="header-icon-btn"
                onClick={() => setModalKind(null)}
                aria-label="关闭榜单"
              >
                <X size={18} />
              </button>
            </div>

            {modalKind === 'annual' && (
              <div className="hw-modal-tabs">
                <button
                  type="button"
                  className={annualTab === 'meme' ? 'active' : ''}
                  onClick={() => setAnnualTab('meme')}
                >
                  2026 流行词 Top {hotwords.annual.items.length}
                </button>
                <button
                  type="button"
                  className={annualTab === 'ywjz' ? 'active' : ''}
                  onClick={() => setAnnualTab('ywjz')}
                >
                  《咬文嚼字》十大流行语
                </button>
              </div>
            )}

            {modalKind === 'monthly' && (
              <div className="hw-modal-toolbar">
                <button
                  type="button"
                  className={`btn-ghost compact ${autoPaused ? 'is-paused' : ''}`}
                  onClick={togglePaused}
                >
                  {autoPaused ? <Play size={14} /> : <Pause size={14} />}
                  <span>{autoPaused ? '恢复自动抓取' : '暂停自动抓取'}</span>
                </button>
                <button
                  type="button"
                  className="btn-primary compact"
                  onClick={handleManualFetch}
                  disabled={fetching}
                >
                  <RefreshCw size={14} className={fetching ? 'ep-spin' : ''} />
                  <span>{fetching ? '处理中...' : isDev ? '立即运行抓取脚本' : '同步最新热词快照'}</span>
                </button>
                {fetchMsg && <span className="hw-fetch-msg">{fetchMsg}</span>}
              </div>
            )}

            <div className="hw-modal-body">
              <div className="hw-rank-grid">
                {(modalKind === 'annual' ? activeAnnualList : hotwords.monthly.items).map((it) => (
                  <div key={`${it.rank}-${it.word}`} className="hw-rank-row">
                    <span className={`hw-rank-num tabular ${it.rank <= 3 ? 'is-top' : ''}`}>
                      {String(it.rank).padStart(2, '0')}
                    </span>
                    <div className="hw-rank-main">
                      <div className="hw-rank-word-line">
                        <strong>{it.word}</strong>
                        {it.revived && <span className="hw-revived-badge">{it.tag || '翻红'}</span>}
                        {it.source && <span className="hw-rank-src">{it.source}</span>}
                        {it.score !== undefined && (
                          <span className="hw-rank-score tabular">{it.score} 次</span>
                        )}
                      </div>
                      {it.note && <p className="hw-rank-note">{it.note}</p>}
                    </div>
                    <button
                      type="button"
                      className="header-icon-btn hw-search-jump"
                      title={`在馆藏中检索「${it.word}」`}
                      onClick={() => {
                        setModalKind(null);
                        onSearchWord(it.word.split('/')[0]);
                      }}
                    >
                      <Search size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <p className="hw-modal-footnote">
                {modalKind === 'annual'
                  ? '采集方法参照 F:\\AI-sin\\cn-corpus-2026-wordfreq 交接文档：词库种子 + 共现邻域法实测。点击右侧放大镜可在馆内搜索关联展品。'
                  : '本月新词速递基于近 1 个月泛二次元真实语料池（B站每周必看、WBI 时间窗搜索、分区热门与高赞热评 + 抖音二次元联想词 + 智谱近月全网检索），经词级 stop_forms 与最长匹配消重后拦截常青老词；但因新漫剧/新视频二创而重新爆火的「翻红老梗 / 旧歌翻红」（如扎啤、旧歌词配新视频）会单独标注放行上榜。GitHub Actions 定时任务自动按北京时间计算当月月份。'}
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
