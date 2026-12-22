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

  // 卡片内 Top 词条自动温和轮换（可暂停）
  useEffect(() => {
    if (autoPaused || !hotwords?.monthly?.items?.length) return;
    const timer = window.setInterval(() => {
      setRotateOffset((n) => n + 5);
    }, 9000);
    return () => window.clearInterval(timer);
  }, [autoPaused, hotwords?.monthly?.items?.length]);

  const handleManualFetch = async () => {
    if (fetching) return;
    setFetching(true);
    setFetchMsg('正在抓取公开热榜并提炼热词...');
    try {
      if (import.meta.env.DEV) {
        const res = await fetch('/__curate/fetch-hotwords', { method: 'POST' });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || '抓取失败');
        if (json.data && onHotwordsUpdated) onHotwordsUpdated(json.data);
        setFetchMsg('已从最新热榜更新完毕');
      } else {
        // 线上环境重新拉取最新 hotwords.json（配合 GitHub Actions 定时抓取）
        const res = await fetch(`./data/hotwords.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as HotwordsData;
        if (onHotwordsUpdated) onHotwordsUpdated(data);
        setFetchMsg(`已同步最新热词快照（${data.monthly.updatedAt}）`);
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

  const annualTop = hotwords.annual.items.slice(0, 5);
  const monthlyAll = hotwords.monthly.items;
  const monthlyStart = monthlyAll.length > 5 ? rotateOffset % Math.max(1, monthlyAll.length - 4) : 0;
  const monthlyVisible = monthlyAll.slice(monthlyStart, monthlyStart + 5);
  const activeAnnualList: HotwordItem[] =
    annualTab === 'meme' ? hotwords.annual.items : hotwords.annual.yaowenjiaozi;

  return (
    <>
      <div className="hero-hotwords-layer">
        {/* 左上角：26年年度热词 */}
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
            <span>语料 424 万字实测 · 含咬文嚼字</span>
          </div>
        </aside>

        {/* 右上角：26年12月月度热词（含可暂停自动抓取） */}
        <aside className="hotword-corner hotword-right" aria-label="26年12月月度热词">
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
                  <span className="hw-word">{it.word}</span>
                  {it.tag && <span className="hw-tag">{it.tag.slice(0, 2)}</span>}
                </button>
              </li>
            ))}
          </ol>
          <div className="hw-foot hw-foot-controls">
            <button
              type="button"
              className={`hw-ctrl-btn ${autoPaused ? 'is-paused' : ''}`}
              onClick={togglePaused}
              title={autoPaused ? '恢复自动抓取与轮播' : '暂停自动抓取与轮播'}
            >
              {autoPaused ? <Play size={11} /> : <Pause size={11} />}
              <span>{autoPaused ? '已暂停' : '自动中'}</span>
            </button>
            <button
              type="button"
              className="hw-ctrl-btn"
              onClick={handleManualFetch}
              disabled={fetching}
              title="立即刷新最新热词"
            >
              <RefreshCw size={11} className={fetching ? 'ep-spin' : ''} />
              <span>{fetching ? '抓取中' : '刷新'}</span>
            </button>
          </div>
        </aside>
      </div>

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
                      : `最近抓取：${hotwords.monthly.updatedAt} · 来源：${hotwords.monthly.sources.join('、')}`}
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
                  <span>{fetching ? '正在抓取...' : '立即抓取 / 同步'}</span>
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
                  : '月度热词通过公开接口抓取知乎热榜、B站热门、抖音热榜（可用时）与联网检索并由 LongCat 提炼；GitHub Actions 定时任务亦受仓库变量 HOTWORDS_AUTO_ENABLED 控制。'}
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
