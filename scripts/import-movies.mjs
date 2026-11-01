/* 从 Cinemeta 公开元数据源导入电影与剧集，补齐本机预览片库。
   用法：node --env-file=.local-postgres/app.env scripts/import-movies.mjs
   导入后执行 scripts/localize-images.mjs，把远端海报/背景图落到本地 assets，
   否则 images.metahub.space 不可达时首页轮播与货架会空白。
   需要中文标题、简介和海报时，再执行 scripts/localize-movies-zh.mjs（豆瓣资料，
   可按 IMDb id 精确匹配，幂等，已中文化的条目会自动跳过）。
   幂等：按 imdb id 覆盖写入。 */
import { writeMovie } from '../backend/lib/db.mjs';

const CATALOGS = [
  'https://cinemeta-catalogs.strem.io/top/catalog/movie/top.json',
  'https://cinemeta-catalogs.strem.io/top/catalog/movie/imdbRating.json',
  'https://cinemeta-catalogs.strem.io/top/catalog/movie/year.json',
  'https://cinemeta-catalogs.strem.io/top/catalog/series/top.json',
];

const GENRE = {
  Action: '动作', Adventure: '冒险', Animation: '动画', Biography: '传记', Comedy: '喜剧', Crime: '犯罪',
  Documentary: '纪录', Drama: '剧情', Family: '家庭', Fantasy: '奇幻', History: '历史', Horror: '恐怖',
  Music: '音乐', Musical: '歌舞', Mystery: '悬疑', Romance: '爱情', 'Sci-Fi': '科幻', Short: '短片',
  Sport: '运动', Thriller: '惊悚', War: '战争', Western: '西部', 'Film-Noir': '黑色电影', Reality: '真人秀',
  Talk: '脱口秀', Game: '游戏', News: '新闻', Adult: '成人', 'Sci-Fi & Fantasy': '科幻',
};
const COUNTRY = {
  'United States': '美国', 'United Kingdom': '英国', Japan: '日本', China: '中国', 'Hong Kong': '中国香港',
  Taiwan: '中国台湾', Korea: '韩国', 'South Korea': '韩国', France: '法国', Germany: '德国', Italy: '意大利',
  Spain: '西班牙', India: '印度', Canada: '加拿大', Australia: '澳大利亚', Russia: '俄罗斯', Thailand: '泰国',
  Sweden: '瑞典', Denmark: '丹麦', Norway: '挪威', Brazil: '巴西', Mexico: '墨西哥', Ireland: '爱尔兰',
  Belgium: '比利时', Netherlands: '荷兰', Poland: '波兰', Turkey: '土耳其', Iran: '伊朗', Argentina: '阿根廷',
};

const fetchJson = async url => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
};

const metaToMovie = (meta, index) => {
  const id = String(meta.imdb_id || meta.id || '').trim();
  if (!id || !meta.name) return null;
  const poster = String(meta.poster || meta.background || '');
  if (!poster) return null;
  const genres = (meta.genre || meta.genres || []).slice(0, 6).map(value => GENRE[value] || value);
  const countries = String(meta.country || '').split(',').map(value => value.trim()).filter(Boolean)
    .slice(0, 3).map(value => COUNTRY[value] || value);
  const runtime = Number(String(meta.runtime || '').match(/\d+/)?.[0] || 0);
  const year = Number(String(meta.year || meta.releaseInfo || '').match(/\d{4}/)?.[0] || 0) || undefined;
  const rating = Number(meta.imdbRating || 0);
  return {
    id: 'imdb:' + id,
    order: index,
    title: String(meta.name).slice(0, 120),
    originalTitle: String(meta.name).slice(0, 120),
    year,
    channel: meta.type === 'series' ? 'tv' : 'movie',
    type: meta.type === 'series' ? 'tv' : 'movie',
    genres,
    countries,
    language: '',
    director: Array.isArray(meta.director) ? meta.director.join('、') : String(meta.director || meta.cast?.[0] || '').slice(0, 80),
    runtime: Number.isFinite(runtime) ? runtime : 0,
    summary: String(meta.description || '').slice(0, 2000),
    source: '资料 / Cinemeta',
    sourceUrl: 'https://www.imdb.com/title/' + id,
    poster,
    backdrop: String(meta.background || ''),
    rating: Number.isFinite(rating) && rating > 0 ? rating : undefined,
    imdbRating: Number.isFinite(rating) && rating > 0 ? rating : undefined,
  };
};

const seen = new Set();
let written = 0, order = 0;
for (const url of CATALOGS) {
  let data;
  try { data = await fetchJson(url); }
  catch (error) { console.warn('[跳过]', url, error.message); continue; }
  const metas = data.metas || [];
  console.log('[抓取]', url.split('/catalog/')[1], metas.length, '条');
  for (const meta of metas) {
    const movie = metaToMovie(meta, order);
    if (!movie || seen.has(movie.id)) continue;
    seen.add(movie.id);
    try { await writeMovie(movie); written++; order++; }
    catch (error) { console.warn('[失败]', movie.title, error.message); }
  }
}
console.log('完成：写入', written, '部影片/剧集');
