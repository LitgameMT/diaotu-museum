import React, { useCallback, useEffect, useState } from 'react';
import { Menu, Moon, Search, Shuffle, Sun, X } from 'lucide-react';
import type {
  ExhibitItem,
  ExhibitSeries,
  HistoricalEvent,
  HotwordsData,
  MonthMeta,
  MuseumConfig,
  SearchEntry,
  ThemeMode,
} from './types';
import {
  applyCurationOverride,
  loadBootstrapData,
  loadLocalCurationOverride,
  loadMonthItems,
  saveLocalCurationOverride,
} from './lib/data';
import { commitConfigToGitHub, getSavedGhToken } from './lib/githubApi';
import { SealStamp } from './components/MuseumIcons';
import { SearchModal } from './components/SearchModal';
import { HomePage } from './pages/HomePage';
import { TimelinePage } from './pages/TimelinePage';
import { EventsPage } from './pages/EventsPage';
import { CuratePage } from './pages/CuratePage';
import { ContributePage } from './pages/ContributePage';
import { ExhibitPage } from './pages/ExhibitPage';

type Route =
  | { page: 'home' }
  | { page: 'timeline'; ym?: string }
  | { page: 'events'; eventId?: string }
  | { page: 'exhibit'; id: string }
  | { page: 'contribute' }
  | { page: 'curate' };

function parseHash(): Route {
  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  if (!hash) return { page: 'home' };
  const parts = hash.split('/').filter(Boolean);
  if (parts[0] === 'timeline') return { page: 'timeline', ym: parts[1] };
  if (parts[0] === 'events') return { page: 'events', eventId: parts[1] };
  if (parts[0] === 'exhibit' && parts[1]) return { page: 'exhibit', id: decodeURIComponent(parts[1]) };
  if (parts[0] === 'contribute') return { page: 'contribute' };
  if (parts[0] === 'curate') return { page: 'curate' };
  return { page: 'home' };
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [route, setRoute] = useState<Route>(parseHash);
  const lastListHashRef = React.useRef<string>('');
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSeed, setSearchSeed] = useState('');

  const [config, setConfig] = useState<MuseumConfig | null>(null);
  const [hotwords, setHotwords] = useState<HotwordsData | null>(null);
  const [months, setMonths] = useState<MonthMeta[]>([]);
  const [events, setEvents] = useState<HistoricalEvent[]>([]);
  const [seriesList, setSeriesList] = useState<ExhibitSeries[]>([]);
  const [searchIndex, setSearchIndex] = useState<SearchEntry[]>([]);
  const [loadError, setLoadError] = useState('');

  const [activeYm, setActiveYm] = useState('');
  const [monthCache, setMonthCache] = useState<Record<string, ExhibitItem[]>>({});
  const [monthLoading, setMonthLoading] = useState(false);

  useEffect(() => {
    loadBootstrapData()
      .then((data) => {
        const mergedCfg = applyCurationOverride(data.config, loadLocalCurationOverride());
        setConfig(mergedCfg);
        setHotwords(data.hotwords);
        setMonths(data.months);
        setEvents(data.events);
        setSeriesList(data.series);
        setSearchIndex(data.searchIndex);
        const initialYm = data.months[data.months.length - 1]?.key || '';
        setActiveYm((prev) => prev || initialYm);
      })
      .catch((err) => setLoadError(String(err?.message || err)));
  }, []);

  const handleUpdateHomepageConfig = useCallback(
    async (patch: {
      featuredTreasureIds?: string[];
      recommendedItemId?: string;
      recommendedNote?: string;
    }): Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }> => {
      if (!config) {
        return { persisted: 'browser', message: '配置尚未加载' };
      }
      const next: MuseumConfig = {
        ...config,
        ...(patch.featuredTreasureIds !== undefined ? { featuredTreasureIds: patch.featuredTreasureIds } : {}),
        ...(patch.recommendedItemId !== undefined ? { recommendedItemId: patch.recommendedItemId } : {}),
        ...(patch.recommendedNote !== undefined ? { recommendedNote: patch.recommendedNote } : {}),
      };
      setConfig(next);

      if (import.meta.env.DEV) {
        const res = await fetch('/__curate/save-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error(await res.text());
        saveLocalCurationOverride(null);
        return { persisted: 'local', message: '已保存至本地 config.json，首页已立即更新' };
      }

      const token = getSavedGhToken();
      if (token) {
        await commitConfigToGitHub(token, next);
        saveLocalCurationOverride(null);
        return { persisted: 'github', message: '已同步提交至 GitHub 仓库 config.json，线上部署约 1 分钟生效' };
      }

      saveLocalCurationOverride({
        featuredTreasureIds: next.featuredTreasureIds,
        recommendedItemId: next.recommendedItemId,
        recommendedNote: next.recommendedNote,
      });
      return {
        persisted: 'browser',
        message: '已在当前浏览器即时生效（如需全网同步，请在策展台填入 GitHub Token 后保存）',
      };
    },
    [config]
  );

  const handleSearchWord = useCallback((word: string) => {
    setSearchSeed(word);
    setSearchOpen(true);
  }, []);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setRoute(next);
      if (next.page === 'timeline' && next.ym) {
        setActiveYm(next.ym);
      }
      setMobileOpen(false);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    };
    window.addEventListener('hashchange', onHash);
    if (route.page === 'timeline' && route.ym) setActiveYm(route.ym);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleTheme = () => {
    const next: ThemeMode = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('diaotu-theme', next);
    } catch {}
  };

  const navigate = useCallback((hash: string) => {
    if (!hash.startsWith('/exhibit/')) {
      lastListHashRef.current = hash;
    }
    window.location.hash = hash;
    setMobileOpen(false);
  }, []);

  const openExhibitById = useCallback((id: string) => {
    const currentHash = window.location.hash.replace(/^#/, '');
    if (currentHash && !currentHash.startsWith('/exhibit/')) {
      lastListHashRef.current = currentHash;
    }
    navigate(`/exhibit/${encodeURIComponent(id)}`);
  }, [navigate]);

  // 详情页内左右滑动/切换上下张时，用 replaceState 替换 URL，绝不污染 history 栈！
  const replaceExhibitById = useCallback((id: string) => {
    const nextHash = `#/exhibit/${encodeURIComponent(id)}`;
    window.history.replaceState(null, '', nextHash);
    setRoute({ page: 'exhibit', id });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleBackFromExhibit = useCallback((fallbackYm?: string) => {
    if (lastListHashRef.current && !lastListHashRef.current.startsWith('/exhibit/')) {
      window.location.hash = lastListHashRef.current;
      return;
    }
    if (fallbackYm) {
      navigate(`/timeline/${fallbackYm}`);
      return;
    }
    if (window.history.length > 1) {
      window.history.back();
    } else {
      navigate(`/timeline/${activeYm || months[months.length - 1]?.key || ''}`);
    }
  }, [activeYm, months, navigate]);

  // 按需加载月份展品
  useEffect(() => {
    if (!activeYm || monthCache[activeYm]) return;
    let cancelled = false;
    setMonthLoading(true);
    loadMonthItems(activeYm)
      .then((list) => {
        if (!cancelled) {
          setMonthCache((prev) => ({ ...prev, [activeYm]: list }));
        }
      })
      .finally(() => {
        if (!cancelled) setMonthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeYm, monthCache]);

  const handleCacheMonth = useCallback((ym: string, items: ExhibitItem[]) => {
    setMonthCache((prev) => (prev[ym] ? prev : { ...prev, [ym]: items }));
  }, []);

  const handleRandomVisit = useCallback(() => {
    if (searchIndex.length === 0) return;
    const pick = searchIndex[Math.floor(Math.random() * searchIndex.length)];
    openExhibitById(pick.id);
  }, [searchIndex, openExhibitById]);

  if (loadError) {
    return (
      <div className="fatal-state">
        <SealStamp text="误" size={44} />
        <h1>开馆失败</h1>
        <p>{loadError}</p>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="fatal-state">
        <SealStamp text="弔" size={44} />
        <p>正在开启展馆大门...</p>
      </div>
    );
  }

  const isExhibitView = route.page === 'exhibit';

  const navItems: { label: string; active: boolean; onClick: () => void }[] = [
    { label: '大殿', active: route.page === 'home', onClick: () => navigate('/') },
    {
      label: '基本陈列',
      active: route.page === 'timeline',
      onClick: () => navigate(`/timeline/${activeYm || months[months.length - 1]?.key || ''}`),
    },
    { label: '专题展厅', active: route.page === 'events', onClick: () => navigate('/events') },
    ...(config.supabase?.enabled
      ? [{ label: '馆外征集', active: route.page === 'contribute', onClick: () => navigate('/contribute') }]
      : []),
    { label: '策展台', active: route.page === 'curate', onClick: () => navigate('/curate') },
  ];

  return (
    <div className={`app-shell ${isExhibitView ? 'is-exhibit-route' : ''}`}>
      <header className={`site-header ${scrolled || isExhibitView ? 'is-scrolled' : ''}`}>
        <div className="header-inner">
            <button type="button" className="brand-btn" onClick={() => navigate('/')}>
              <SealStamp text="弔" size={30} />
              <span className="brand-name">弔图博物馆</span>
            </button>

            <nav className="desktop-nav" aria-label="主导航">
              {navItems.map((n) => (
                <button
                  key={n.label}
                  type="button"
                  className={`nav-link ${n.active ? 'active' : ''}`}
                  onClick={n.onClick}
                >
                  {n.label}
                </button>
              ))}
              <a className="nav-link nav-external" href={config.blogUrl} target="_blank" rel="noopener">
                白玖博客
              </a>
            </nav>

            <div className="header-actions">
              <button
                type="button"
                className="header-tool-btn"
                onClick={handleRandomVisit}
                title="随机抽一张馆藏老图"
                aria-label="随机逛展"
              >
                <Shuffle size={16} />
                <span className="tool-label">随缘看图</span>
              </button>

              <button
                type="button"
                className="header-tool-btn"
                onClick={() => setSearchOpen(true)}
                aria-label="馆藏检索"
                title="馆藏检索 (Ctrl+K)"
              >
                <Search size={16} />
                <span className="tool-label">检索</span>
              </button>

              <button
                type="button"
                className="header-icon-btn"
                onClick={toggleTheme}
                aria-label={theme === 'light' ? '切换为玄墨夜展模式' : '切换为宣纸亮色模式'}
                title={theme === 'light' ? '玄墨夜展' : '宣纸亮色'}
              >
                {theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}
              </button>

              <button
                type="button"
                className="header-icon-btn mobile-menu-btn"
                onClick={() => setMobileOpen((o) => !o)}
                aria-label="展开导航"
              >
                {mobileOpen ? <X size={18} /> : <Menu size={18} />}
              </button>
            </div>
          </div>

          {mobileOpen && (
            <div className="mobile-drawer">
              {navItems.map((n) => (
                <button
                  key={n.label}
                  type="button"
                  className={`mobile-nav-link ${n.active ? 'active' : ''}`}
                  onClick={n.onClick}
                >
                  {n.label}
                </button>
              ))}
            <a className="mobile-nav-link" href={config.blogUrl} target="_blank" rel="noopener">
              返回白玖博客
            </a>
          </div>
        )}
      </header>

      <div className="page-body">
        {route.page === 'home' && (
          <HomePage
            config={config}
            months={months}
            events={events}
            searchIndex={searchIndex}
            hotwords={hotwords}
            onEnterTimeline={(ym) => {
              const target = ym || months[months.length - 1]?.key || '';
              setActiveYm(target);
              navigate(`/timeline/${target}`);
            }}
            onOpenEvents={(eid) => navigate(eid ? `/events/${eid}` : '/events')}
            onPickEntry={(entry) => openExhibitById(entry.id)}
            onRandomVisit={handleRandomVisit}
            onSearchWord={handleSearchWord}
            onHotwordsUpdated={(next) => setHotwords(next)}
          />
        )}

        {route.page === 'timeline' && (
          <TimelinePage
            config={config}
            months={months}
            activeYm={activeYm}
            items={monthCache[activeYm] || []}
            loading={monthLoading && !monthCache[activeYm]}
            seriesList={seriesList}
            events={events}
            onSelectMonth={(ym) => {
              setActiveYm(ym);
              navigate(`/timeline/${ym}`);
            }}
            onOpenExhibit={(item) => openExhibitById(item.id)}
            onOpenEvent={(eid) => navigate(`/events/${eid}`)}
          />
        )}

        {route.page === 'events' && (
          <EventsPage
            config={config}
            events={events}
            months={months}
            seriesList={seriesList}
            searchIndex={searchIndex}
            activeEventId={route.eventId || null}
            onSelectEvent={(eid) => navigate(eid ? `/events/${eid}` : '/events')}
            onOpenExhibit={(item) => openExhibitById(item.id)}
            onGoCurate={() => navigate('/curate')}
          />
        )}

        {route.page === 'exhibit' && (
          <ExhibitPage
            exhibitId={route.id}
            config={config}
            events={events}
            seriesList={seriesList}
            monthCache={monthCache}
            onCacheMonth={handleCacheMonth}
            theme={theme}
            onBack={handleBackFromExhibit}
            onOpenMonth={(ym) => {
              setActiveYm(ym);
              navigate(`/timeline/${ym}`);
            }}
            onOpenEvent={(eid) => navigate(`/events/${eid}`)}
            onOpenExhibitId={replaceExhibitById}
            onRandomNext={() => {
              if (searchIndex.length === 0) return;
              const pick = searchIndex[Math.floor(Math.random() * searchIndex.length)];
              replaceExhibitById(pick.id);
            }}
            onUpdateHomepageConfig={handleUpdateHomepageConfig}
          />
        )}

        {route.page === 'contribute' && (
          <ContributePage config={config} months={months} events={events} />
        )}

        {route.page === 'curate' && (
          <CuratePage
            config={config}
            months={months}
            events={events}
            seriesList={seriesList}
            searchIndex={searchIndex}
            onUpdateHomepageConfig={handleUpdateHomepageConfig}
            onDataUpdated={(next) => {
              if (next.months) setMonths(next.months);
              if (next.events) setEvents(next.events);
              if (next.series) setSeriesList(next.series);
              if (next.ym && next.items) {
                setMonthCache((prev) => ({ ...prev, [next.ym!]: next.items! }));
              }
            }}
          />
        )}
      </div>

      {!isExhibitView && (
        <footer className="site-footer">
          <div className="container footer-inner">
            <div className="footer-brand">
              <SealStamp text="藏" size={24} variant="outline" />
              <span>弔图博物馆 · 由 {config.curator} 维护典藏</span>
            </div>
            <div className="footer-links">
              <button type="button" className="footer-link-btn" onClick={() => navigate('/timeline/' + activeYm)}>
                基本陈列
              </button>
              <button type="button" className="footer-link-btn" onClick={() => navigate('/events')}>
                专题展厅
              </button>
              <a href={config.blogUrl} target="_blank" rel="noopener">
                白玖博客
              </a>
              <a href={`https://github.com/${config.repoOwner}/${config.repoName}`} target="_blank" rel="noopener">
                GitHub 仓库
              </a>
            </div>
          </div>
        </footer>
      )}

      <SearchModal
        open={searchOpen}
        initialQuery={searchSeed}
        onClose={() => {
          setSearchOpen(false);
          setSearchSeed('');
        }}
        searchIndex={searchIndex}
        events={events}
        config={config}
        onPickExhibit={(entry) => openExhibitById(entry.id)}
        onPickEvent={(eid) => navigate(`/events/${eid}`)}
      />
    </div>
  );
};

export default App;
