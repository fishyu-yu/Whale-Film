/* Replace English catalog metadata with Chinese data from Douban.
   Flow: Douban search (mobile site, movie results) -> subject page -> poster download -> writeMovie.
   The mobile JSON endpoint is used when available; under its IP rate limit the public
   subject page is parsed instead (title, synopsis, poster, year; no credits).
   Titles that Douban search cannot resolve fall back to WMDB's IMDb-id search (10s rate limit).
   Idempotent: rows whose title already contains Chinese are skipped unless --force.

   Usage:
     node --env-file=.local-postgres/app.env scripts/localize-movies-zh.mjs [--limit N] [--only imdb:tt...] [--force] [--dry-run]
     node --env-file=.local-postgres/app.env scripts/localize-movies-zh.mjs --repair
     node --env-file=.local-postgres/app.env scripts/localize-movies-zh.mjs --credits
   --repair revisits rows already localized from the HTML page and fills in the
   Chinese director / language / genres once Douban's JSON endpoint is available again.
   --credits fills the same fields from WMDB's Chinese records (one request per 10s)
   when Douban's JSON endpoint stays rate limited.
*/
import fs from 'node:fs';
import path from 'node:path';
import { db, writeMovie } from '../backend/lib/db.mjs';
import { downloadPoster } from '../backend/lib/images.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CACHE_FILE = path.join(ROOT, '.local-postgres', 'zh-cache.json');
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const DOUBAN_HEADERS = {
  'User-Agent': MOBILE_UA,
  Referer: 'https://m.douban.com/',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};
const SEARCH_GAP_MS = 1800;
const DETAIL_GAP_MS = 4000;
const HTML_GAP_MS = 1200;
const WMDB_GAP_MS = 10500;
const WMDB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

const args = process.argv.slice(2);
const flag = (name) => args.includes('--' + name);
const option = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const LIMIT = Number(option('limit')) || 0;
const ONLY = option('only');
const FORCE = flag('force');
const REPAIR = flag('repair');
const CREDITS = flag('credits');
const DRY = flag('dry-run');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '');
const hasCjk = (s) => /[一-鿿]/.test(String(s || ''));
const yearOf = (s) => Number(String(s || '').match(/(?:19|20)\d{2}/)?.[0] || 0);

async function get(url, { json = false, retries = 3 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: DOUBAN_HEADERS, signal: AbortSignal.timeout(20000) });
    } catch (err) {
      if (attempt < retries) {
        await sleep(5000 * (attempt + 1));
        continue;
      }
      throw err;
    }
    if (res.ok) return json ? res.json() : res.text();
    if ([403, 429, 500, 502, 503].includes(res.status) && attempt < retries) {
      await sleep(30000);
      continue;
    }
    throw new Error('HTTP ' + res.status + ' ' + url);
  }
}

async function doubanSearchIds(title) {
  const html = await get('https://m.douban.com/search/?query=' + encodeURIComponent(title) + '&type=1002');
  return [...new Set([...html.matchAll(/\/movie\/subject\/(\d+)\//g)].map((m) => m[1]))];
}

// Douban throttles anonymous JSON requests per IP (code 1309). A rate-limited
// answer is not an error worth waiting for here: fall back to the public HTML
// page immediately and leave credits for a later --repair pass.
let rexxarLimited = 0;
let rexxarBlocked = false;
async function doubanDetail(id) {
  if (rexxarBlocked) return null;
  try {
    const res = await fetch('https://m.douban.com/rexxar/api/v2/movie/' + id, {
      headers: { ...DOUBAN_HEADERS, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (/rate_limit|1309/.test(text) && ++rexxarLimited >= 3) {
        rexxarBlocked = true;
        console.warn('    豆瓣 JSON 接口限流，本次运行改用网页详情');
      }
      return null;
    }
    const body = await res.json();
    return body.title ? body : null;
  } catch {
    return null;
  }
}

// Fallback for the rare case where the JSON endpoint refuses: parse the public subject page.
async function doubanDetailFromHtml(id) {
  const html = await get('https://m.douban.com/movie/subject/' + id + '/');
  const text = (re) => html.match(re)?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const original = html.match(/<div class="sub-original-title">([^<]*?)（(\d{4})）/);
  const title = text(/<div class="sub-title">([^<]*)<\/div>/);
  const intro = text(/<section class="subject-intro">[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
  const pic = html.match(/<img src="(https:\/\/img\d\.doubanio\.com\/view\/photo\/s_ratio_poster[^"]+)"/)?.[1];
  if (!title) return null;
  return {
    id,
    title,
    original_title: original?.[1]?.trim() || '',
    year: original?.[2] || '',
    intro: intro || '',
    pic: pic ? { large: pic.replace('/s_ratio_poster/', '/m_ratio_poster/') } : null,
    genres: [],
    countries: [],
    languages: [],
    durations: [],
    directors: [],
  };
}

function titleMatches(detail, englishTitle) {
  const target = norm(englishTitle);
  if (!target) return false;
  const names = [detail.original_title, detail.title, ...(detail.aka || [])].map(norm).filter(Boolean);
  if (names.some((n) => n === target)) return true;
  // Douban lists TV seasons as "Show Season 1"; allow that suffix but keep short titles exact.
  if (target.length < 5) return false;
  return names.some((n) => n.startsWith(target) && n.length <= target.length + 10);
}

function yearFits(detail, year) {
  const dy = yearOf(detail.year);
  return !year || !dy || Math.abs(dy - year) <= 1;
}

let lastWmdbAt = 0;
async function doubanIdFromWmdb(imdbId, title) {
  const wait = lastWmdbAt + WMDB_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastWmdbAt = Date.now();
  const url =
    'https://api.wmdb.tv/api/v1/movie/search?q=' + encodeURIComponent(title) + '&lang=En&limit=20';
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': WMDB_UA },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return (body.data || []).find((x) => x.imdbId === imdbId)?.doubanId || null;
  } catch {
    return null;
  }
}

const parseRuntime = (s) => {
  const n = Number(String(s || '').match(/\d+/)?.[0] || 0);
  return n > 0 ? n : 0;
};
const stripSeason = (t) => t.replace(/\s*第[一二三四五六七八九十百0-9]+季\s*$/, '').trim();

function loadCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch {
    return {};
  }
}
function saveCache(cache) {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

const detailGap = () => (REPAIR ? 7000 : rexxarBlocked ? HTML_GAP_MS : DETAIL_GAP_MS);
const detailMemo = new Map();

async function getDetail(id) {
  if (detailMemo.has(id)) return detailMemo.get(id);
  let detail = await doubanDetail(id);
  if (!detail) detail = await doubanDetailFromHtml(id);
  detailMemo.set(id, detail);
  return detail;
}

async function resolveDoubanId(row, cache) {
  const cached = cache[row.id];
  if (cached?.doubanId) return { doubanId: cached.doubanId, detail: await getDetail(cached.doubanId) };

  const imdb = row.id.startsWith('imdb:') ? row.id.slice(5) : '';
  const englishTitle = row.originaltitle || row.title;
  const year = Number(row.year) || 0;

  const ids = await doubanSearchIds(englishTitle);
  await sleep(SEARCH_GAP_MS);
  for (const id of ids.slice(0, rexxarBlocked ? 3 : 5)) {
    const detail = await getDetail(id);
    await sleep(detailGap());
    if (detail && titleMatches(detail, englishTitle) && yearFits(detail, year)) {
      cache[row.id] = { doubanId: String(id), title: detail.title, at: Date.now() };
      saveCache(cache);
      return { doubanId: String(id), detail };
    }
  }

  if (!imdb) return null;
  const fallback = await doubanIdFromWmdb(imdb, englishTitle);
  if (fallback) {
    const detail = await getDetail(fallback);
    cache[row.id] = { doubanId: String(fallback), title: detail?.title || null, at: Date.now(), via: 'wmdb' };
    saveCache(cache);
    return { doubanId: String(fallback), detail };
  }
  cache[row.id] = { doubanId: null, at: Date.now(), status: 'missing' };
  saveCache(cache);
  return null;
}

async function localize(row, cache) {
  const englishTitle = row.originaltitle || row.title;
  const resolved = await resolveDoubanId(row, cache);
  if (!resolved?.doubanId) return { status: 'missing' };
  const { doubanId } = resolved;
  let detail = resolved.detail;
  if (!detail) {
    detail = await getDetail(doubanId);
    await sleep(detailGap());
  }
  if (!detail) return { status: 'missing' };

  let poster = row.poster;
  if (!REPAIR) {
    const pic = detail.pic?.large || detail.pic?.normal;
    if (pic) {
      const large = pic.replace('/m_ratio_poster/', '/l/').replace('/s_ratio_poster/', '/l/');
      try {
        poster = (await downloadPoster(large)) || poster;
      } catch (err) {
        console.warn('    poster failed:', err.message);
      }
    }
  }

  const extra = typeof row.extra === 'string' ? JSON.parse(row.extra || '{}') : row.extra || {};
  let title = detail.title || row.title;
  if (row.channel === 'tv') title = stripSeason(title) || title;
  const next = {
    id: row.id,
    order: row.ord,
    title,
    originalTitle: englishTitle,
    year: yearOf(detail.year) || row.year,
    channel: row.channel,
    type: row.type,
    genres: detail.genres?.length ? detail.genres : row.genres,
    countries: detail.countries?.length ? detail.countries : row.countries,
    language: detail.languages?.[0] || row.language,
    director: detail.directors?.map((d) => d.name).filter(Boolean).join('、') || row.director,
    runtime: parseRuntime(detail.durations?.[0]) || row.runtime,
    summary: (detail.intro || '').trim() || row.summary,
    source: '资料 / 豆瓣',
    sourceUrl: 'https://movie.douban.com/subject/' + doubanId + '/',
    poster,
    backdrop: row.backdrop,
    logo: row.logo,
    ...extra,
    doubanId,
    doubanRating: detail.rating?.value ?? extra.doubanRating,
    doubanVotes: detail.rating?.count ?? extra.doubanVotes,
  };
  if (!DRY) await writeMovie(next);
  const partial = !detail.directors?.length && !detail.genres?.length;
  return { status: partial ? 'partial' : 'updated', title, doubanId };
}

// WMDB's Chinese records carry director names, language, genres and countries.
// Used to complete rows localized from Douban's HTML page while its JSON API was limited.
async function repairCredits(row) {
  const imdb = row.id.startsWith('imdb:') ? row.id.slice(5) : '';
  if (!imdb) return { status: 'missing' };
  const wait = lastWmdbAt + WMDB_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastWmdbAt = Date.now();
  let body;
  try {
    const res = await fetch(
      'https://api.wmdb.tv/api/v1/movie/search?q=' + encodeURIComponent(row.title) + '&lang=Cn&limit=10',
      { headers: { 'User-Agent': WMDB_UA }, signal: AbortSignal.timeout(20000) },
    );
    if (!res.ok) return { status: 'missing' };
    body = await res.json();
  } catch {
    return { status: 'missing' };
  }
  const hit = (body.data || []).find((x) => x.imdbId === imdb);
  if (!hit) return { status: 'missing' };
  const cn = (hit.data || []).find((d) => d.lang === 'Cn') || {};
  const directors = [
    ...new Set(
      (hit.director || [])
        .flatMap((d) => d.data || [])
        .filter((d) => d.lang === 'Cn')
        .map((d) => d.name)
        .filter(Boolean),
    ),
  ];
  if (!directors.length && !cn.language) return { status: 'missing' };
  const extra = typeof row.extra === 'string' ? JSON.parse(row.extra || '{}') : row.extra || {};
  const next = {
    id: row.id,
    order: row.ord,
    title: row.title,
    originalTitle: row.originaltitle,
    year: row.year,
    channel: row.channel,
    type: row.type,
    genres: cn.genre ? cn.genre.split('/').map((s) => s.trim()).filter(Boolean) : row.genres,
    countries: cn.country ? cn.country.split(',').map((s) => s.trim()).filter(Boolean) : row.countries,
    language: cn.language || row.language,
    director: directors.join('、') || row.director,
    runtime: row.runtime,
    summary: row.summary,
    source: row.source,
    sourceUrl: row.sourceurl,
    poster: row.poster,
    backdrop: row.backdrop,
    logo: row.logo,
    ...extra,
  };
  if (!DRY) await writeMovie(next);
  return { status: 'updated', title: row.title, director: directors.join('、') };
}

const rows = await db.prepare('SELECT * FROM movies ORDER BY ord, id').all();
const cache = loadCache();
const needsRepair = (row) =>
  row.source === '资料 / 豆瓣' && (!hasCjk(row.director) || !row.language);
const targets = rows.filter((row) => {
  if (ONLY && row.id !== ONLY) return false;
  if (REPAIR || CREDITS) return needsRepair(row);
  if (!FORCE && hasCjk(row.title)) return false;
  return true;
});
const queue = LIMIT ? targets.slice(0, LIMIT) : targets;

console.log(`[中文资料] 待处理 ${queue.length} / 共 ${rows.length} 条${DRY ? '（试运行，不写库）' : ''}`);
let updated = 0;
let partial = 0;
let missing = 0;
let failed = 0;
for (const [i, row] of queue.entries()) {
  if (REPAIR && rexxarBlocked) {
    console.log('豆瓣 JSON 接口限流未恢复，停止补演职人员，请稍后再运行 --repair');
    break;
  }
  const label = `${row.id} ${row.originaltitle || row.title}`;
  try {
    const result = CREDITS ? await repairCredits(row) : await localize(row, cache);
    if (result.status === 'updated') {
      updated++;
      if (CREDITS) console.log(`[${i + 1}/${queue.length}] ${label} → 导演：${result.director || '—'}`);
      else console.log(`[${i + 1}/${queue.length}] ${label} → ${result.title} (douban ${result.doubanId})`);
    } else if (result.status === 'partial') {
      partial++;
      console.log(`[${i + 1}/${queue.length}] ${label} → ${result.title} (douban ${result.doubanId}) · 仅网页资料，缺演职人员`);
    } else {
      missing++;
      console.log(`[${i + 1}/${queue.length}] ${label} → 未匹配到豆瓣条目，保留原资料`);
    }
  } catch (err) {
    failed++;
    console.warn(`[${i + 1}/${queue.length}] ${label} → 失败：${err.message}`);
  }
  await sleep(SEARCH_GAP_MS);
}
console.log(
  CREDITS
    ? `[中文资料] 完成：补齐 ${updated}，未找到 ${missing}，失败 ${failed}`
    : `[中文资料] 完成：完整 ${updated}，仅网页 ${partial}，未匹配 ${missing}，失败 ${failed}`,
);
await db.close();
