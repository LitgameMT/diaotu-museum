import type {
  ExhibitItem,
  ExhibitSeries,
  GalleryUnit,
  HistoricalEvent,
  HotwordsData,
  MonthMeta,
  MuseumConfig,
  SearchEntry,
} from '../types';

const IS_DEV = import.meta.env.DEV;

export function resolveAssetUrl(config: MuseumConfig | null, year: number, relPath: string): string {
  if (!relPath) return '';
  if (/^https?:\/\//i.test(relPath)) return relPath;
  const clean = relPath.replace(/^\/+/, '');
  // 本地开发通过 Vite 中间件直接读取 G:\workai\diaotu\diaotu-assets-{year}\ 零拷贝预览
  if (IS_DEV) {
    return `/local-assets/${year}/${clean}`;
  }
  const base = config?.assetBases?.[String(year)] || `https://litgamemt.github.io/diaotu-assets-${year}/`;
  return (base.endsWith('/') ? base : base + '/') + clean;
}

export async function fetchJson<T>(path: string, cacheMode: RequestCache = 'default'): Promise<T> {
  const res = await fetch(`./data/${path}`, { cache: cacheMode });
  if (!res.ok) {
    throw new Error(`加载数据失败: ${path} (${res.status})`);
  }
  return res.json() as Promise<T>;
}

// 模块级单例月份缓存 + 并发请求去重：全站跨馆调阅同一月份永远只请求一次
const monthMemoryCache = new Map<string, ExhibitItem[]>();
const inFlightMonthLoads = new Map<string, Promise<ExhibitItem[]>>();

export function getCachedMonthItems(ym: string): ExhibitItem[] | null {
  return monthMemoryCache.get(ym) || null;
}

export function primeMonthCache(ym: string, items: ExhibitItem[]): void {
  monthMemoryCache.set(ym, items);
}

export function loadMonthItems(ym: string): Promise<ExhibitItem[]> {
  const hit = monthMemoryCache.get(ym);
  if (hit) return Promise.resolve(hit);
  const inflight = inFlightMonthLoads.get(ym);
  if (inflight) return inflight;
  const p = fetchJson<ExhibitItem[]>(`items/${ym}.json`, 'default')
    .then((items) => {
      monthMemoryCache.set(ym, items);
      return items;
    })
    .finally(() => {
      inFlightMonthLoads.delete(ym);
    });
  inFlightMonthLoads.set(ym, p);
  return p;
}

export function prefetchMonthItems(ym: string): void {
  if (!ym || monthMemoryCache.has(ym) || inFlightMonthLoads.has(ym)) return;
  void loadMonthItems(ym).catch(() => {});
}

/**
 * 限流并发跨馆调阅 + 渐进回调：避免一次性打爆 40+ 并发连接，同时每完成一批立即上屏
 */
export async function loadMonthsProgressive(
  yms: string[],
  concurrency: number,
  onProgress: (loadedSoFar: ExhibitItem[][], done: number, total: number) => void,
  isCancelled: () => boolean
): Promise<ExhibitItem[][]> {
  const unique = Array.from(new Set(yms.filter(Boolean)));
  const results: ExhibitItem[][] = [];
  if (unique.length === 0) {
    onProgress([], 0, 0);
    return results;
  }

  // 先立刻把命中的本地内存缓存吐出（0ms 首屏上屏！）
  const missing: string[] = [];
  for (const ym of unique) {
    const cached = monthMemoryCache.get(ym);
    if (cached) results.push(cached);
    else missing.push(ym);
  }
  let done = results.length;
  if (results.length > 0 && !isCancelled()) {
    onProgress([...results], done, unique.length);
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < missing.length && !isCancelled()) {
      const ym = missing[cursor++];
      try {
        const chunk = await loadMonthItems(ym);
        results.push(chunk);
      } catch {
        // 单月失败不拖垮整个专题
      }
      done++;
      if (!isCancelled()) {
        onProgress([...results], done, unique.length);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, missing.length) }, () => worker())
  );
  return results;
}

export async function loadBootstrapData(): Promise<{
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
  series: ExhibitSeries[];
  searchIndex: SearchEntry[];
  hotwords: HotwordsData | null;
}> {
  const [config, months, events, series, searchIndex, hotwords] = await Promise.all([
    fetchJson<MuseumConfig>('config.json', 'no-cache'),
    fetchJson<MonthMeta[]>('months.json', 'no-cache'),
    fetchJson<HistoricalEvent[]>('events.json', 'no-cache'),
    fetchJson<ExhibitSeries[]>('series.json', 'no-cache'),
    fetchJson<SearchEntry[]>('search-index.json', 'default'),
    loadHotwords(),
  ]);
  return { config, months, events, series, searchIndex, hotwords };
}

export async function loadHotwords(): Promise<HotwordsData | null> {
  try {
    return await fetchJson<HotwordsData>('hotwords.json', 'no-cache');
  } catch {
    return null;
  }
}

const LOCAL_CURATION_OVERRIDE_KEY = 'diaotu-curation-override-v1';

export interface LocalCurationOverride {
  featuredTreasureIds?: string[];
  recommendedItemId?: string;
  recommendedNote?: string;
}

export function loadLocalCurationOverride(): LocalCurationOverride | null {
  try {
    const raw = localStorage.getItem(LOCAL_CURATION_OVERRIDE_KEY);
    return raw ? (JSON.parse(raw) as LocalCurationOverride) : null;
  } catch {
    return null;
  }
}

export function saveLocalCurationOverride(override: LocalCurationOverride | null): void {
  try {
    if (!override) {
      localStorage.removeItem(LOCAL_CURATION_OVERRIDE_KEY);
    } else {
      localStorage.setItem(LOCAL_CURATION_OVERRIDE_KEY, JSON.stringify(override));
    }
  } catch {}
}

export function applyCurationOverride(config: MuseumConfig, override: LocalCurationOverride | null): MuseumConfig {
  if (!override) return config;
  return {
    ...config,
    featuredTreasureIds: override.featuredTreasureIds ?? config.featuredTreasureIds,
    recommendedItemId: override.recommendedItemId ?? config.recommendedItemId,
    recommendedNote: override.recommendedNote ?? config.recommendedNote,
  };
}

export function groupIntoUnits(
  items: ExhibitItem[],
  seriesList: ExhibitSeries[],
  sortOrder: 'asc' | 'desc' = 'asc'
): GalleryUnit[] {
  const ordered = [...items].sort((a, b) => {
    const ymCmp = a.ym.localeCompare(b.ym);
    if (ymCmp !== 0) return sortOrder === 'asc' ? ymCmp : -ymCmp;
    return sortOrder === 'asc' ? a.order - b.order : b.order - a.order;
  });
  const seriesMap = new Map(seriesList.map((s) => [s.id, s]));
  const bucket = new Map<string, ExhibitItem[]>();
  for (const it of ordered) {
    if (it.seriesId) {
      const arr = bucket.get(it.seriesId) || [];
      arr.push(it);
      bucket.set(it.seriesId, arr);
    }
  }
  // 系列内部永远按 seriesOrder / order 升序连读
  for (const [sid, arr] of bucket) {
    arr.sort((a, b) => {
      const ao = a.seriesOrder ?? a.order;
      const bo = b.seriesOrder ?? b.order;
      return ao - bo;
    });
    bucket.set(sid, arr);
  }

  const emittedSeries = new Set<string>();
  const units: GalleryUnit[] = [];
  for (const it of ordered) {
    if (it.seriesId) {
      if (emittedSeries.has(it.seriesId)) continue;
      emittedSeries.add(it.seriesId);
      const group = bucket.get(it.seriesId) || [it];
      units.push({
        kind: 'series',
        seriesId: it.seriesId,
        series: seriesMap.get(it.seriesId) || null,
        items: group,
      });
    } else {
      units.push({ kind: 'single', item: it });
    }
  }
  return units;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function getDisplayTitle(item: ExhibitItem, idxFallback?: number): string {
  if (item.title?.trim()) return item.title.trim();
  const base = item.ym.replace('-', ' 年 ') + ' 月藏品';
  return `${base} #${String(idxFallback ?? item.order).padStart(3, '0')}`;
}

export function getDailyTreasureSeed(total: number): number {
  if (total <= 0) return 0;
  const now = new Date();
  const key = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  return (key * 2654435761 >>> 0) % total;
}

export const CURATOR_NOTES_POOL = [
  '本馆友情提示：电子包浆越厚，转发年代越久远。',
  '今日馆长正在擦拭 2024 年的展柜，请勿拍打动图。',
  '有些梗当时笑得前仰后合，三年后再看已成断代史料。',
  '连续保存的弔图多半是同一段聊天记录的幸存切片。',
  '若在展厅偶遇令你沉默三秒的图，说明你确实上网冲浪多年。',
  '馆藏原则：宁可留着以后解释，也不让好梗淹没在聊天过期里。',
];
