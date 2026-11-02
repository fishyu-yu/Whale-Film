/** Shared contract between apps/web and apps/api. Keep this file dependency-free. */

export const MEDIA = ['movie', 'comic', 'novel'] as const;
export type Media = (typeof MEDIA)[number];

export const MOVIE_CHANNELS = ['movie', 'tv', 'anime'] as const;
export type MovieChannel = (typeof MOVIE_CHANNELS)[number];

export const VIEWS = ['discover', 'categories', 'history', 'favorites'] as const;
export type View = (typeof VIEWS)[number];

export const SORTS = ['curated', 'newest', 'oldest', 'rating', 'title'] as const;
export type Sort = (typeof SORTS)[number];

export const READING_KINDS = ['comic', 'novel'] as const;
export type ReadingKind = (typeof READING_KINDS)[number];

export const CHANNEL_NAMES: Record<string, string> = {
  movie: '电影',
  tv: '电视剧',
  anime: '动漫',
  comic: '漫画',
  novel: '小说',
};

export const MEDIA_LIBS = {
  movie: { name: '影视', icon: 'movie', accent: '#4c7dd0', tagline: '光影之间，总有一个属于你的故事。' },
  comic: { name: '漫画', icon: 'auto_stories', accent: '#a06ad8', tagline: '每一话，都值得追更。' },
  novel: { name: '小说', icon: 'menu_book', accent: '#d09a4c', tagline: '文字的世界，比想象更深。' },
} as const;

/** 漫画题材（前端兜底词表，货架接口优先）。 */
export const COMIC_GENRE_FALLBACK = [
  '耽美', '恋爱', '校园', '霸总', '都市', '穿越', '古风', '玄幻', '奇幻', '科幻',
  '灵异', '动作', '悬疑', '冒险', '搞笑', '热血', '恐怖', '系统', '逆袭', '脑洞',
  '复仇', '真人', '其它',
] as const;

/** 小说题材，与后端 NOVEL_SHELF_GENRES 完全一致。 */
export const NOVEL_GENRES = [
  '玄幻', '仙侠', '武侠', '都市', '历史', '军事', '悬疑', '科幻', '游戏', '灵异', '言情', '穿越',
] as const;

export const COMIC_AREAS = ['大陆', '欧美', '港台', '日韩', '国漫'] as const;
export const NOVEL_AREAS = ['大陆', '港台', '日韩', '欧美'] as const;

export const YEAR_PRESETS = ['2026', '2025', '2024', '2023', '2022', '2020', '2015', '2010', '2000', '1990'] as const;

export const REGION_ORDER = ['中国大陆', '中国香港', '美国', '日本', '韩国', '英国', '法国'] as const;
export const LANGUAGE_ORDER = ['普通话', '粤语', '英语', '日语', '韩语', '法语', '德语', '西班牙语'] as const;

/* ------------------------------------------------------------------ */
/* DTO                                                                 */
/* ------------------------------------------------------------------ */

export interface Card {
  id: string;
  order: number;
  title: string;
  originalTitle: string;
  year: number | null;
  channel: string;
  type: string;
  genres: string[];
  countries: string[];
  language: string;
  director: string;
  poster: string;
  rating: number;
}

export interface Movie extends Card {
  runtime: number;
  summary: string;
  source: string;
  sourceUrl: string;
  backdrop: string;
  logo: string;
  py: string;
  pyAb: string;
  [extra: string]: unknown;
}

export interface Work {
  id: string;
  title: string;
  originalTitle: string;
  channel: 'comic' | 'novel';
  type: 'comic' | 'novel';
  year: number | null;
  poster: string;
  posterFallback?: string;
  backdrop: string;
  director: string;
  author: string;
  genres: string[];
  countries: string[];
  language: string;
  runtime: number;
  summary: string;
  source: string;
  sourceId: string;
  sourceName: string;
  sourceUrl: string;
  order: number;
  sourceCount?: number;
  recovery?: { sourceId: string; comicId: string };
  unavailable?: boolean;
  readingState?: ReadingState | null;
}

export interface ReadingState {
  favorite: boolean;
  entryId: string | null;
  chapterId: string | null;
  chapterTitle: string;
  chapterIndex: number;
  chapterTotal: number;
  position: number;
  page: number;
  revision: number;
  updatedAt: number;
  historyAt: number;
}

export interface SourceEntry {
  id: string;
  sourceId: string;
  sourceName: string;
  engine: string;
  enabled: boolean;
  title: string;
  author: string;
  summary: string;
  cover: string;
  externalUrl: string;
  updatedAt: number;
}

export interface Chapter {
  id: string;
  title: string;
  number: number;
}

export interface ChapterContent {
  type: 'images' | 'text';
  pages?: { url: string; fallback?: string }[];
  paragraphs?: string[];
  attribution?: string;
  accessNote?: string;
  sourceUrl?: string;
  licenseUrl?: string;
}

export interface PublicUser {
  id: string;
  username: string;
  role: 'user' | 'admin';
  builtin: boolean;
  mustChangePassword: boolean;
  createdAt: number;
}

export interface Paged<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
  total?: number;
  page?: number;
  pages?: number;
}

export interface Shelf {
  id: string;
  name: string;
  channel: string;
  region: string;
  genre: string;
  year: string;
  sort: Sort;
  limit: number;
  enabled: boolean;
}

export interface Filters {
  genres: string[];
  regions: string[];
  languages: string[];
  total: number;
}

export interface HomeShelf {
  id: string;
  name: string;
  channel?: string;
  channels?: string;
  genre?: string;
  items: Card[];
}

export interface HomeData {
  hero: Movie[];
  shelves: HomeShelf[];
  hasMore: boolean;
  nextOffset: number;
}

export interface ComicSource {
  id: string;
  name: string;
  key: string;
  version: string;
  enabled: boolean;
}

export interface ComicShelfIndex {
  batch: number;
  refreshedAt: number;
  stale: boolean;
  fallback?: boolean;
  shelves: { genre: string; name: string; count: number }[];
}

export interface ComicShelf {
  genre: string;
  name: string;
  count: number;
  refreshedAt: number;
  source?: string;
  live?: boolean;
  items: Work[];
}

export interface ComicBrowseResult extends Paged<Work> {
  errors: string[];
  pending?: boolean;
  pollCursor?: string | null;
  completed?: number;
  total?: number;
  mode?: 'explore' | 'genre' | 'all';
}

export interface ComicSearchResult extends Paged<Work> {
  errors: string[];
  warnings: string[];
  pending?: boolean;
  pollCursor?: string | null;
  completed?: number;
  total?: number;
  cached?: boolean;
}

export interface NovelSearchResult {
  items: Work[];
  errors: string[];
  hasMore: boolean;
  warnings: string[];
}

export interface NovelShelfList {
  shelves: { genre: string; name: string; count: number; ord: number }[];
  refreshedAt: number;
  errors: string[];
}

export interface NovelShelf {
  genre: string;
  items: Work[];
  errors: string[];
}

export interface NovelBrowse {
  items: Work[];
  errors: string[];
}

export interface AdminUser extends PublicUser {}

export interface AdminUsersPage {
  users: AdminUser[];
  me: PublicUser;
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

export interface ApiError {
  error: string;
}

/* ------------------------------------------------------------------ */
/* Error codes                                                         */
/* ------------------------------------------------------------------ */

export const ERR = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PRECONDITION_REQUIRED: 428,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  SOURCE_FAILED: 502,
  UNAVAILABLE: 503,
  GONE: 410,
} as const;

export type ErrorCode = (typeof ERR)[keyof typeof ERR];

/* ------------------------------------------------------------------ */
/* Client messages (UI copy shared by web + tests)                     */
/* ------------------------------------------------------------------ */

export const MESSAGES = {
  network: '网络错误，请重试',
  loadFailed: '加载失败，请稍后重试',
  retry: '重试',
  retryLoad: '重试加载',
  empty: '暂时没有内容',
  loginRequired: '请先登录',
  noSourceComic: '还没有导入漫画源。管理员可在后台「漫画源」导入 Venera 兼容脚本。',
  noSourceNovel: '还没有导入小说源。管理员可在后台「小说源」导入 Legado JSON。',
  sourceExpired: '作品缓存已过期，请重新搜索',
  chapterExpired: '章节已过期，请重新打开目录',
  progressConflict: '阅读记录已在别处更新',
  progressSaved: '进度已同步',
  progressLocal: '已保存在此浏览器',
} as const;
