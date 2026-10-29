/* 页面地址与状态的唯一映射；不依赖 DOM，兼容旧 query/hash 链接。 */
export const MEDIA_PATHS = ['movie', 'comic', 'novel', 'music'];
export const PAGE_KEYS = ['media', 'view', 'q', 'channel', 'genre', 'region', 'year', 'language', 'sort', 'source'];
const VIEWS = ['discover', 'categories', 'history', 'favorites'];
const QUERY_KEYS = ['q', 'channel', 'genre', 'region', 'year', 'language', 'sort', 'source'];
const PATH_RE = /^\/(movie|comic|novel|music)(?:\/(categories|history|favorites|search)|\/detail\/([^/]+))?\/?$/;
export function isPagePath(pathname) {
  if (pathname === '/' || pathname === '/index.html') return true;
  const match = PATH_RE.exec(pathname);
  return !!match && (!match[3] || !['.', '..'].includes(match[3]) && !/[\\\u0000-\u001f]/.test(match[3]));
}
export function readPageRoute(input) {
  const url = input instanceof URL ? input : new URL(input, 'http://localhost');
  const p = url.searchParams, match = PATH_RE.exec(url.pathname);
  const media = match?.[1] || (MEDIA_PATHS.includes(p.get('media')) ? p.get('media') : 'movie');
  const pathView = match?.[2];
  const view = pathView === 'search' ? (VIEWS.includes(p.get('view')) ? p.get('view') : 'categories') : pathView || (VIEWS.includes(p.get('view')) ? p.get('view') : 'discover');
  const state = {media, view, q: '', channel: '', genre: '', region: '', year: '', language: '', sort: 'curated', source: ''};
  for (const key of QUERY_KEYS) if (p.has(key)) state[key] = p.get(key).slice(0, key === 'q' ? 100 : 200);
  if (!['curated', 'newest', 'oldest', 'rating', 'title'].includes(state.sort)) state.sort = 'curated';
  let detailId = '';
  try { detailId = match?.[3] ? decodeURIComponent(match[3]) : new URLSearchParams(url.hash.slice(1)).get('movie') || ''; } catch {}
  return {state, detailId};
}
export function pageURL(state, {detailId = ''} = {}) {
  const media = MEDIA_PATHS.includes(state.media) ? state.media : 'movie';
  const view = VIEWS.includes(state.view) ? state.view : 'discover';
  const segment = detailId ? '/detail/' + encodeURIComponent(detailId) : state.q?.trim() ? '/search' : view === 'discover' ? '' : '/' + view;
  const p = new URLSearchParams();
  if (detailId && view !== 'discover' || !detailId && state.q?.trim() && view !== 'categories') p.set('view', view);
  for (const key of QUERY_KEYS) {
    const value = state[key];
    if (value && !(key === 'sort' && value === 'curated') && !(key === 'source' && media !== 'comic')) p.set(key, value);
  }
  return '/' + media + segment + (p.size ? '?' + p : '');
}
export function detailURL(work, background = {}) {
  const media = ['comic', 'novel', 'music'].includes(work.channel) ? work.channel : 'movie';
  return pageURL({...background, media}, {detailId: work.id});
}
export function localAsset(value) {
  return /^(?:assets|fonts|vendor)\//.test(String(value || '')) ? '/' + value : value;
}
