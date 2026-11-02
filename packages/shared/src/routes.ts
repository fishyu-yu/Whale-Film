/** Route table and URL <-> state mapping. Mirrors frontend/page-router.js of the legacy site. */

import { MEDIA, SORTS, VIEWS, type Media, type Sort, type View } from './types.js';

export const PAGE_KEYS = [
  'media', 'view', 'q', 'channel', 'genre', 'region', 'year', 'language', 'sort', 'source',
] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

export interface PageState {
  media: Media;
  view: View;
  q: string;
  channel: string;
  genre: string;
  region: string;
  year: string;
  language: string;
  sort: Sort;
  source: string;
}

export const EMPTY_STATE: PageState = {
  media: 'movie',
  view: 'discover',
  q: '',
  channel: '',
  genre: '',
  region: '',
  year: '',
  language: '',
  sort: 'curated',
  source: '',
};

const PATH_RE = /^\/(movie|comic|novel)(?:\/(categories|history|favorites|search)|\/detail\/([^/]+))?\/?$/;

/** `/comic/<id>` is accepted as an alias for `/comic/detail/<id>` (requirement), but
 *  reserved segments keep their meaning. */
const RESERVED = new Set(['categories', 'history', 'favorites', 'search', 'detail']);
const SHORT_DETAIL_RE = /^\/(comic|novel)\/([^/]+)\/?$/;

const QUERY_KEYS = ['q', 'channel', 'genre', 'region', 'year', 'language', 'sort', 'source'] as const;

export function isPagePath(pathname: string): boolean {
  if (pathname === '/' || pathname === '/index.html') return true;
  if (pathname === '/admin' || pathname === '/admin.html') return true;
  const match = PATH_RE.exec(pathname);
  if (match && (!match[3] || (match[3] !== '.' && match[3] !== '..' && !/[\\\u0000-\u001f]/.test(match[3])))) return true;
  const short = SHORT_DETAIL_RE.exec(pathname);
  return !!short && !RESERVED.has(short[2]!);
}

export interface ParsedRoute {
  state: PageState;
  detailId: string;
}

export function readPageRoute(input: string | URL): ParsedRoute {
  const url = input instanceof URL ? input : new URL(input, 'http://localhost');
  const p = url.searchParams;
  let match = PATH_RE.exec(url.pathname);
  let detailId = '';
  if (!match) {
    const short = SHORT_DETAIL_RE.exec(url.pathname);
    if (short && !RESERVED.has(short[2]!)) {
      match = [url.pathname, short[1]!, '', short[2]!] as unknown as RegExpExecArray;
    }
  }
  const media: Media = (match?.[1] as Media) ?? (MEDIA.includes(p.get('media') as Media) ? (p.get('media') as Media) : 'movie');
  const pathView = match?.[2];
  const view: View =
    pathView === 'search'
      ? VIEWS.includes(p.get('view') as View) ? (p.get('view') as View) : 'categories'
      : (pathView as View) ?? (VIEWS.includes(p.get('view') as View) ? (p.get('view') as View) : 'discover');
  const state: PageState = { ...EMPTY_STATE, media, view };
  for (const key of QUERY_KEYS) {
    const value = p.get(key);
    if (value !== null) (state as unknown as Record<string, string>)[key] = value.slice(0, key === 'q' ? 100 : 200);
  }
  if (!(SORTS as readonly string[]).includes(state.sort)) state.sort = 'curated';
  if (match?.[3]) {
    try { detailId = decodeURIComponent(match[3]); } catch { detailId = ''; }
  }
  if (!detailId && url.hash.length > 1) {
    detailId = new URLSearchParams(url.hash.slice(1)).get('movie') ?? '';
  }
  return { state, detailId };
}

export interface PageURLOptions {
  detailId?: string;
}

export function pageURL(state: PageState, { detailId = '' }: PageURLOptions = {}): string {
  const media: Media = MEDIA.includes(state.media) ? state.media : 'movie';
  const view: View = VIEWS.includes(state.view) ? state.view : 'discover';
  const segment = detailId
    ? '/detail/' + encodeURIComponent(detailId)
    : state.q?.trim()
      ? '/search'
      : view === 'discover'
        ? ''
        : '/' + view;
  const p = new URLSearchParams();
  if ((detailId && view !== 'discover') || (!detailId && state.q?.trim() && view !== 'categories')) p.set('view', view);
  for (const key of QUERY_KEYS) {
    const value = state[key];
    if (!value) continue;
    if (key === 'sort' && value === 'curated') continue;
    if (key === 'source' && media === 'movie') continue;
    p.set(key, value);
  }
  return '/' + media + segment + (p.size ? '?' + p.toString() : '');
}

export function detailURL(work: { id: string; channel?: string }, background: PageState): string {
  const media: Media = work.channel === 'comic' || work.channel === 'novel' ? work.channel : 'movie';
  return pageURL({ ...background, media }, { detailId: work.id });
}

/** Library query for `/api/movies` (mirrors frontend/query-cache.js `libraryQuery`). */
export function libraryQuery(state: PageState): URLSearchParams {
  const query = new URLSearchParams({ pagination: 'cursor', pageSize: '60', sort: state.sort || 'curated' });
  const search = (state.q || '').normalize('NFKC').toLowerCase().trim().slice(0, 100).replace(/\s+/gu, ' ');
  if (search) query.set('q', search);
  for (const [key, max] of [['channel', 50], ['genre', 30], ['region', 30], ['language', 50]] as const) {
    const value = (state[key] || '').trim().slice(0, max);
    if (value) query.set(key, value);
  }
  if (state.year) query.set('yearBefore', String(Number(state.year)));
  return query;
}

/** The URL routes the requirement says must keep working. */
export const PUBLIC_URLS = [
  '/movie', '/movie/categories', '/movie/history', '/movie/favorites', '/movie/search',
  '/comic', '/comic/categories', '/comic/history', '/comic/favorites', '/comic/search',
  '/novel', '/novel/categories', '/novel/history', '/novel/favorites', '/novel/search',
  '/admin', '/admin.html',
] as const;
