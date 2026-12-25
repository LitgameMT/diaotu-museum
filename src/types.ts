export interface MuseumConfig {
  museumTitle: string;
  museumSubtitle: string;
  curator: string;
  repoOwner: string;
  repoName: string;
  repoBranch: string;
  blogUrl: string;
  assetMode: 'per-year-pages' | 'single' | 'custom';
  assetBases: Record<string, string>;
  giscus: {
    repo: string;
    repoId: string;
    category: string;
    categoryId: string;
    lang: string;
  };
  supabase: {
    enabled: boolean;
    url: string;
    anonKey: string;
    bucket: string;
  };
  /** 首页上方「镇馆之宝」精选展墙（不限数量，超过 8 张自动启用横幅滚动长卷；不足 8 张自动补齐） */
  featuredTreasureIds?: string[];
  /** 首页「今日馆藏推荐」主卡锁定展品 ID（留空则每日从 isTreasure 池轮换） */
  recommendedItemId?: string;
  /** 首页「今日馆藏推荐」主卡自定义考据注释（留空则使用该展品本身的 caption） */
  recommendedNote?: string;
  updatedAt?: string;
}

export interface HotwordItem {
  rank: number;
  word: string;
  score?: number;
  df?: number;
  seenDays?: number;
  isNew?: boolean;
  revived?: boolean;
  tag?: string;
  source?: string;
  note?: string;
  url?: string;
}

export interface HotwordsData {
  updatedAt: string;
  annual: {
    label: string;
    period: string;
    source: string;
    corpusNote: string;
    items: HotwordItem[];
    yaowenjiaozi: HotwordItem[];
  };
  monthly: {
    label: string;
    ym: string;
    updatedAt: string;
    paused: boolean;
    mode?: string;
    windowSpan?: string;
    sources: string[];
    poolDocs?: number;
    poolChars?: number;
    corpusDays?: number;
    filteredOldCount?: number;
    revivedCount?: number;
    revivedWords?: string[];
    newDiscoveredCount?: number;
    webVerifiedCount?: number;
    webRejectedCount?: number;
    suppressedOldPreview?: string[];
    items: HotwordItem[];
  };
}

export interface MonthMeta {
  key: string; // YYYY-MM
  year: number;
  month: number;
  label: string;
  shortLabel: string;
  folderName: string;
  count: number;
  animatedCount: number;
  origMB: number;
  thumbMB: number;
  fullMB: number;
  coverThumb: string;
  coverId: string;
  eraTitle: string;
  eraSubtitle: string;
}

export interface ExhibitItem {
  id: string;
  catalogNo: string;
  year: number;
  month: number;
  ym: string;
  order: number;
  sha1: string;
  originalName: string;
  origExt: string;
  thumbPath: string;
  fullPath: string;
  fullExt: string;
  width: number;
  height: number;
  animated: boolean;
  origBytes: number;
  thumbBytes: number;
  fullBytes: number;
  capturedAt: string;
  sortTs: number;
  title: string;
  caption: string;
  material: string;
  condition: string;
  seriesId: string | null;
  seriesOrder: number | null;
  eventIds: string[];
  /** 索引关键词（源自 AI 验核 searchQuery 或馆长手工编辑，展示在文物登记卡并参与检索） */
  keywords?: string[];
  isTreasure: boolean;
  aiDraft: {
    suggestedTitle?: string;
    suggestedEvent?: string;
    suggestedSeriesGroup?: string;
    confidence?: number;
  } | null;
}

export interface ExhibitSeries {
  id: string;
  title: string;
  caption: string;
  ym: string;
  itemIds: string[];
  eventIds: string[];
}

export type EventCategory = 'event' | 'ip';

export interface HistoricalEvent {
  id: string;
  title: string;
  subtitle: string;
  category?: EventCategory; // 'event' = 重大事件, 'ip' = IP 与圈层梗
  aliases?: string[];       // 同义词/触发关键词，供 AI 归类与检索复用
  period: string;
  description: string;
  coverId: string;
  coverYm?: string;
  coverThumb?: string;
  accent: string;
  itemIds: string[];
}

export interface SearchEntry {
  id: string;
  catalogNo: string;
  ym: string;
  title: string;
  caption: string;
  eventIds: string[];
  keywords?: string[];
  seriesId: string | null;
  thumbPath: string;
  year: number;
  month: number;
  animated: boolean;
  isTreasure: boolean;
}

/** 展示单元: 单张展品 或 连续同系列折叠卡 */
export type GalleryUnit =
  | { kind: 'single'; item: ExhibitItem }
  | { kind: 'series'; seriesId: string; series: ExhibitSeries | null; items: ExhibitItem[] };

export type ThemeMode = 'light' | 'dark';

/** 基本陈列持久化筛选与分页状态（进入详情页后返回完整保留） */
export interface TimelineFilterState {
  scope: string;       // 'YYYY-MM' 或 'YYYY'（全年）
  eventFilter: string; // 'all' | 'annotated' | eventId
  onlySeries: boolean;
  sortOrder: 'asc' | 'desc';
  page: number;
}

/** 展厅浏览上下文（从专题展厅或筛选列表进入详情页时严格沿用该顺序） */
export interface BrowseContext {
  source: 'event' | 'year' | 'timeline';
  label: string;
  itemIds: string[];
  returnHash: string;
  strict: boolean;     // true = 严禁跳出 itemIds；false = 边界处可跨月/跨年衔接
  sortOrder?: 'asc' | 'desc';
}
