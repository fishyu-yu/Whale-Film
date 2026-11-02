/* 阅读频道接口：统一作品目录、来源条目、章节内容、收藏与进度。
   来源只在需要时请求，列表接口不预取目录和图片。 */
import crypto from 'node:crypto';
import { db, rowToMovie } from './db.mjs';
import { currentUser } from './auth.mjs';
import { alignChapter } from './reading-identity.mjs';
import { checkedUrl } from './legado-source.mjs';
import { prepareLegadoImport, saveLegadoImport } from './legado-import.mjs';
import { fetchLegadoText } from './legado-net.mjs';
import { validateSource, probeSource, searchSource, getSourceChapters, getSourceContent, fetchSourceImage, SourceError } from './reading-providers.mjs';
import { configureVirtualPersistence, persistVirtualWork, listComicSources, listComicCategories, searchComicSources, browseComicSources, isVirtualWork, getVirtualWork, restoreVirtualIdentity, getVirtualSources, isVirtualEntry, getVirtualChapters, getVirtualPages, getVirtualEntrySource, getComicSource, importComicSource, importComicRepo, deleteComicSource, testComicSource, setComicSourceEnabled, setComicSourcesEnabled, startComicSourceCheck, getComicSourceCheck, applyComicSourceCheck, configureShelfRestore, configureSearchRestore, configureShelfInvalidation, resolveSourceAllCategory, ALL_CATEGORY_SCOPE } from './comic-sources.mjs';
import { readComicShelfIndex, readComicShelfItems, readComicShelfGenreMap, readComicShelfRandom, restoreComicShelfWork, removeComicShelfSources, comicShelfStatus, buildComicShelfSnapshot, publishComicShelfSnapshot } from './comic-shelves.mjs';
import { readComicSearchWork } from './comic-search-cache.mjs';
import { readCachedChapterList, writeCachedChapterList, readCachedChapter, writeCachedChapter } from './reading-cache.mjs';

configureVirtualPersistence(db);
/* 首页货架与搜索缓存都存了作品快照，进程重启后仍能打开详情与章节。 */
configureShelfRestore(restoreComicShelfWork);
configureSearchRestore(readComicSearchWork);
/* 停用/删除源时立即把它的作品从货架上摘掉。 */
configureShelfInvalidation(removeComicShelfSources);
const KINDS = new Set(['comic', 'novel']);

/* 章节与图片地址都存在服务进程内：重启后重新打开作品即可拿到新地址。 */
const chapterIndex = new Map();
const imageTickets = new Map();
const TICKET_TTL = 6 * 60 * 60 * 1000;

const hash = (value, size = 32) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, size);
const now = () => Date.now();

/* 源站的图片地址常带临时签名（key/sign/expires 等），同一张图每次重新签名，
   若票据直接按原地址算，刷新后地址一变浏览器缓存就全废。这里把签名参数剔掉，
   让同一张图永远得到同一个 /api/reading/images/<token>，浏览器才能长期命中。 */
const VOLATILE_IMAGE_PARAMS = new Set(['key', 'sign', 'signature', 'sig', 'token', 'expires', 'expire', 'exp', 'ts', 't', 'auth', 'auth_key', 'authkey', 'nonce', 'timestamp']);
function stableImageURL(value) {
  try {
    const parsed = new URL(String(value));
    for (const name of [...parsed.searchParams.keys()]) if (VOLATILE_IMAGE_PARAMS.has(name.toLowerCase())) parsed.searchParams.delete(name);
    return parsed.toString();
  } catch { return String(value); }
}

function ticketFor(sourceId, url, headers) {
  const clean = headers && typeof headers === 'object' ? Object.fromEntries(Object.entries(headers).filter(([, value]) => typeof value === 'string').slice(0, 12)) : null;
  const token = hash(sourceId + '\n' + stableImageURL(url) + '\n' + (clean ? JSON.stringify(clean) : ''), 48);
  imageTickets.set(token, { sourceId, url, headers: clean, expires: now() + TICKET_TTL });
  /* 有界清理，避免长时间运行后无限增长。 */
  if (imageTickets.size > 4000) {
    const deadline = now();
    for (const [key, value] of imageTickets) if (value.expires < deadline || imageTickets.size > 3000) imageTickets.delete(key);
  }
  return '/api/reading/images/' + token;
}

/* 封面只给浏览器直连源站，不再回退本站代理；源站不可达时由前端显示占位图。 */
function coverView(sourceId, raw) {
  const value = String(raw || '');
  return { poster: value || 'assets/reading-cover.svg', posterFallback: '' };
}

/* 章节图同样只给浏览器直连，不再经过本站代理。 */
function imageViewFor(source, url) {
  const value = String(url || '');
  return /^https:\/\//i.test(value) ? { url: value, fallback: '' } : { url: '', fallback: '' };
}

async function chapterImageView(source, pages) {
  const list = Array.isArray(pages) ? pages : [];
  return list.map(page => imageViewFor(source, page.url));
}

/* 旧缓存可能保留代理地址；命中缓存时换回直连 fallback，确保全站不再请求图片代理。 */
function directChapterContent(content) {
  if (!content || content.type !== 'images' || !Array.isArray(content.pages)) return content;
  return {
    ...content,
    pages: content.pages.map(page => {
      if (typeof page === 'string') return page;
      const url = String(page?.url || ''), fallback = String(page?.fallback || '');
      if (url.startsWith('/api/reading/images/') && /^https?:\/\//i.test(fallback)) return { ...page, url: fallback, fallback: '' };
      return { ...page, fallback: '' };
    }),
  };
}

/* 列表封面优先直连源站，代理地址作为前端 onerror 的兜底；
   返回新对象而不改原对象——搜索/货架结果来自进程内缓存，改写会污染缓存。 */
function withCoverTickets(value, depth = 0) {
  if (Array.isArray(value)) return value.map(item => withCoverTickets(item, depth + 1));
  if (!value || typeof value !== 'object' || depth > 4) return value;
  const copy = { ...value };
  if (typeof copy.poster === 'string' && /^https?:\/\//i.test(copy.poster) && copy.sourceId) Object.assign(copy, coverView(copy.sourceId, copy.poster));
  for (const key of Object.keys(copy)) {
    const child = copy[key];
    if (child && typeof child === 'object' && key !== 'poster') copy[key] = withCoverTickets(child, depth + 1);
  }
  return copy;
}

/* 章节 id 自带「条目 + 源站章节号」，服务端不用再维护映射表：
   进程重启、跨设备、直接深链都能凭 id 取到正文，正文请求不必先等目录。
   旧格式 chapter-<hash> 仍登记在 chapterIndex 里，老记录继续可用（重启后由目录重建兜底）。 */
const chapterIdOf = (entryId, rawId) => {
  const legacy = 'chapter-' + hash(entryId + ':' + rawId, 32);
  chapterIndex.set(legacy, { entryId, rawId, expires: now() + 30 * 60 * 1000 });
  /* 新 id 已自解释，这里只给老记录过渡用；上限压小，别长期占内存。 */
  if (chapterIndex.size > 2000) {
    const deadline = now();
    for (const [key, value] of chapterIndex) if (value.expires < deadline) chapterIndex.delete(key);
  }
  return 'c-' + Buffer.from(String(entryId) + '\n' + String(rawId), 'utf8').toString('base64url');
};
/* 解开自解释 id；格式不对或来源不匹配都返回 null，交给旧映射/目录重建兜底。 */
function decodeChapterId(value) {
  const text = String(value || '');
  if (!text.startsWith('c-')) return null;
  try {
    const raw = Buffer.from(text.slice(2), 'base64url').toString('utf8');
    const split = raw.indexOf('\n');
    if (split <= 0) return null;
    const entryId = raw.slice(0, split), rawId = raw.slice(split + 1);
    if (!entryId || !rawId || rawId.length > 240) return null;
    return { entryId, rawId };
  } catch { return null; }
}
/* 章节 id → 源站章节号：自解释 id 直接解；旧 id 查进程内映射，查不到再用目录重建一次。 */
async function resolveRawChapterId(chapterKey, entryId, reload, idOf) {
  const decoded = decodeChapterId(chapterKey);
  if (decoded && decoded.entryId === entryId) return decoded.rawId;
  let known = chapterIndex.get(chapterKey);
  if (!known || known.entryId !== entryId) {
    try { (await reload())?.forEach(row => chapterIdOf(entryId, idOf(row))); } catch {}
    known = chapterIndex.get(chapterKey);
  }
  return known && known.entryId === entryId ? known.rawId : null;
}

function encodeCursor(row) {
  return Buffer.from(JSON.stringify([row.ord, row.id]), 'utf8').toString('base64url');
}
function decodeCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    return { ord: Number(parsed[0]), id: String(parsed[1]) };
  } catch { return null; }
}

const workOf = row => {
  const movie = rowToMovie(row);
  return { ...movie, sourceCount: Number(row.source_count || 0), readingState: row.state || null };
};

/* 历史/收藏要自带作品信息：源被停用或作品快照丢失后，记录仍能看出是哪部作品、第几话。 */
const workSnapshotOf = (work, fallbackChannel = '') => ({
  title: String(work?.title || '').slice(0, 300),
  author: String(work?.author || work?.director || '').slice(0, 200),
  poster: String(work?.poster || '').slice(0, 800),
  source: String(work?.sourceName || work?.source || '').slice(0, 120),
  sourceId: String(work?.sourceId || '').slice(0, 80),
  channel: ['comic', 'novel'].includes(work?.channel) ? work.channel : fallbackChannel,
});

/* 快照丢失时的占位作品：标题与章节仍来自 reading_states，前端会标记「来源信息已失效」。 */
const staleWork = (row, channel) => ({
  id: row.work_id, ord: 0,
  title: row.work_title || '未知作品',
  originalTitle: row.work_title || '未知作品',
  year: 0, channel, type: channel,
  genres: [], countries: [], language: '',
  director: row.work_author || '', author: row.work_author || '',
  runtime: 0, summary: '', source: row.work_source || '', sourceName: row.work_source || '',
  sourceId: row.work_source_id || '', sourceUrl: '',
  poster: row.work_poster || 'assets/reading-cover.svg', backdrop: '', logo: '', py: '', pyAb: '',
  extra: {}, sourceCount: 0, state: null, unavailable: true,
});

/* 小说作品不再单独建表（迁移 010 已删除 novels）：简历由命中书目或阅读条目即时构造。
   posterRaw/sourceId 是给货架快照用的：硬币票据只在本进程有效，落库要存原始地址，
   读回来再重新开票据，否则服务重启后整页封面都是 404。 */
const novelWorkRow = (id, title, author, summary, cover, sourceId) => {
  const raw = /^https?:\/\//i.test(String(cover || '')) ? String(cover) : '';
  return {
    id, ord: 0, title, originalTitle: title, year: null, channel: 'novel', type: 'novel',
    genres: [], countries: [], language: '', director: author || '', runtime: 0,
    summary: summary || '', source: '', sourceId: sourceId || '', sourceUrl: '',
    poster: raw || 'assets/reading-cover.svg',
    posterRaw: raw,
    backdrop: '', logo: '', py: '', pyAb: '',
    extra: {}, source_count: 0, state: null,
  };
};

/* 非源驱动作品只有影视在 movies 表；小说可按阅读条目还原，兼容此前收藏的链接。 */
async function catalogWork(id) {
  const row = await db.prepare('SELECT * FROM movies WHERE id=?').get(id);
  if (row) return row;
  const entry = await db.prepare('SELECT title,author,summary,cover,source_id FROM reading_entries WHERE work_id=? ORDER BY created_at LIMIT 1').get(id);
  return entry ? novelWorkRow(id, entry.title, entry.author, entry.summary, entry.cover, entry.source_id) : null;
}

async function sourceRows(workId) {
  return db.prepare(`SELECT e.*, s.name source_name, s.kind source_kind, s.engine, s.enabled
    FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id
    WHERE e.work_id = ? ORDER BY s.enabled DESC, s.name, e.created_at`).all(workId);
}

const entryView = row => ({
  id: row.id, sourceId: row.source_id, sourceName: row.source_name, engine: row.engine,
  enabled: !!row.enabled, title: row.title, author: row.author, summary: row.summary,
  cover: row.cover ? String(row.cover) : '',
  externalUrl: row.external_url, updatedAt: Number(row.updated_at),
});

async function stateOf(userId, workId) {
  if (!userId) return null;
  const row = await db.prepare('SELECT * FROM reading_states WHERE user_id=? AND work_id=?').get(userId, workId);
  if (!row) return null;
  return {
    favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
    chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index), chapterTotal: Number(row.chapter_total || 0),
    position: Number(row.position), page: Number(row.page),
    revision: Number(row.revision), updatedAt: Number(row.updated_at), historyAt: Number(row.last_visited_at || 0),
  };
}

async function statesFor(userId, workIds) {
  if (!userId || !workIds.length) return new Map();
  const rows = await db.prepare(`SELECT * FROM reading_states WHERE user_id=? AND work_id = ANY(?)`).all(userId, workIds);
  return new Map(rows.map(row => [row.work_id, {
    favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
    chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index), chapterTotal: Number(row.chapter_total || 0),
    position: Number(row.position), page: Number(row.page),
    revision: Number(row.revision), updatedAt: Number(row.updated_at), historyAt: Number(row.last_visited_at || 0),
  }]));
}

/* ---------- 小说题材货架 ----------
   Legado 书源大多只声明搜索规则（书源 JSON 里没有 exploreUrl 分类），
   所以首页货架按题材关键词向各源检索，结果按「源 × 题材」归档；
   随机推荐再从这些题材里抽几架混合。两条接口共用同一份检索入库逻辑。 */
const NOVEL_SHELF_GENRES = ['玄幻', '仙侠', '武侠', '都市', '历史', '军事', '悬疑', '科幻', '游戏', '灵异', '言情', '穿越'];
const NOVEL_SHELF_LIMIT = 12;
const NOVEL_SHELF_TTL = 30 * 60 * 1000;
const NOVEL_SHELF_CACHE_MAX = 200;
const novelShelfCache = new Map();

async function novelWorksFromSearch(sources, query, { limit = 24 } = {}) {
  const items = new Map(), errors = [], pending = [];
  await Promise.all(sources.map(async source => {
    try {
      const result = await searchSource(source, query);
      for (const item of result.items.slice(0, limit)) {
        const title = String(item.title || '').trim();
        if (!title) continue;
        const author = String(item.author || '').trim();
        /* 同一本书跨源合并成一个作品，详情页才能像漫画一样换源阅读。 */
        const id = 'novel-' + hash([title.toLowerCase(), author.toLowerCase()].join('|'));
        pending.push({ entryId: 'entry-' + hash(source.id + ':' + item.externalId), id, sourceId: source.id, externalId: item.externalId, title, author, summary: item.summary || '', cover: item.cover || '', url: item.url || '' });
        const known = items.get(id);
        if (known) { known.sourceCount = Number(known.sourceCount || 1) + 1; known.sourceNames.push(source.name); continue; }
        items.set(id, { ...workOf(novelWorkRow(id, title, author, item.summary, item.cover, source.id)), sourceCount: 1, sourceName: source.name, sourceNames: [source.name] });
      }
    } catch (error) { errors.push(source.name + '：' + (error?.message || '搜索暂不可用')); }
  }));
  /* 一条一条 INSERT 的话，一架 24 条、首页十几架就是几百次数据库往返，
     比抓页面还慢。攒起来按 100 条一次多值写入。 */
  try {
    const stamp = now();
    for (let offset = 0; offset < pending.length; offset += 100) {
      const chunk = pending.slice(offset, offset + 100);
      const values = [], params = [];
      for (const row of chunk) {
        const base = params.length;
        values.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11})`);
        params.push(row.entryId, row.id, row.sourceId, row.externalId, row.title, row.author, row.summary, row.cover, row.url, stamp, stamp);
      }
      await db.query(`INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at)
        VALUES ${values.join(',')} ON CONFLICT(source_id,external_id) DO UPDATE SET work_id=excluded.work_id,title=excluded.title,author=excluded.author,summary=excluded.summary,updated_at=excluded.updated_at`, params);
    }
  } catch (error) { errors.push('作品入库失败：' + (error?.message || '数据库暂时不可用')); }
  return { items: [...items.values()], errors };
}

/* 网络请求可以并行等，真正的瓶颈是解析线程池（2 个槽位，排队不会超时）。
   所以这里放 4 路并发：首屏十几架从「6 轮」压到「3 轮」。 */
let novelSearchActive = 0;
const novelSearchWaiters = [];
const NOVEL_SEARCH_CONCURRENCY = 4;
async function withNovelSearchSlot(task) {
  if (novelSearchActive >= NOVEL_SEARCH_CONCURRENCY) await new Promise(resolve => novelSearchWaiters.push(resolve));
  novelSearchActive++;
  try { return await task(); }
  finally { novelSearchActive--; novelSearchWaiters.shift()?.(); }
}

/* 货架快照：内存之外再落一层库，服务重启/换天打开首页都先读库（毫秒级），
   只有真的没有快照才去源站搜。库里的快照超过内存 TTL 就后台刷新，前台先用旧数据。 */
const NOVEL_SHELF_DB_TTL = 24 * 60 * 60 * 1000;
function reviveShelfItems(items) {
  return (Array.isArray(items) ? items : []).map(work => {
    if (!work || typeof work !== 'object') return work;
    const raw = String(work.posterRaw || '');
    /* 封面直接给源站地址，不再开本进程票据。 */
    return raw ? { ...work, poster: raw } : work;
  });
}
async function readShelfSnapshot(sourceId, genre) {
  try {
    const row = await db.prepare('SELECT items, errors, refreshed_at FROM novel_shelf_cache WHERE source_key=? AND genre=?').get(sourceId || '', genre);
    if (!row) return null;
    const at = Number(row.refreshed_at) || 0;
    if (!at || now() - at > NOVEL_SHELF_DB_TTL) return null;
    const raw = Array.isArray(row.items) ? row.items : [];
    /* 老快照里存的是本进程票据，重启后必然 404：没有原始地址就整条作废，重新抓。 */
    if (raw.some(work => /^\/api\/reading\/images\//.test(String(work?.poster || '')) && !work?.posterRaw)) return null;
    return { at, items: reviveShelfItems(raw), errors: Array.isArray(row.errors) ? row.errors : [] };
  } catch { return null; }
}
async function writeShelfSnapshot(sourceId, genre, record) {
  try {
    await db.prepare(`INSERT INTO novel_shelf_cache(source_key,genre,items,errors,refreshed_at) VALUES(?,?,?,?,?)
      ON CONFLICT(source_key,genre) DO UPDATE SET items=excluded.items,errors=excluded.errors,refreshed_at=excluded.refreshed_at`)
      .run(sourceId || '', genre, JSON.stringify(record.items), JSON.stringify(record.errors), record.at);
  } catch { /* 快照写失败不影响本次返回 */ }
}

/* 单个题材货架：内存 → 数据库快照 → 源站检索，同级并发只打一次源站。 */
async function novelShelfRecord(sourceId, genre, sources) {
  const key = (sourceId || '*') + '|' + genre;
  const hit = novelShelfCache.get(key);
  if (hit?.at && now() - hit.at < NOVEL_SHELF_TTL) { novelShelfCache.delete(key); novelShelfCache.set(key, hit); return hit; }
  if (hit?.promise) return hit.promise;
  const stored = hit?.at ? null : await readShelfSnapshot(sourceId, genre);
  if (stored) {
    const record = { at: stored.at, items: stored.items, errors: stored.errors, promise: null };
    novelShelfCache.set(key, record);
    while (novelShelfCache.size > NOVEL_SHELF_CACHE_MAX) novelShelfCache.delete(novelShelfCache.keys().next().value);
    /* 库里的快照已经超出新鲜期：先用着，后台补一次新的。 */
    if (now() - stored.at >= NOVEL_SHELF_TTL) void refreshShelfRecord(key, sourceId, genre, sources);
    return record;
  }
  return refreshShelfRecord(key, sourceId, genre, sources);
}

function refreshShelfRecord(key, sourceId, genre, sources) {
  const record = { at: 0, items: [], errors: [], promise: null };
  record.promise = withNovelSearchSlot(() => novelWorksFromSearch(sources, genre, { limit: 24 })).then(result => {
    record.items = result.items.slice(0, NOVEL_SHELF_LIMIT);
    record.errors = result.errors;
    record.at = now();
    record.promise = null;
    novelShelfCache.delete(key); novelShelfCache.set(key, record);
    while (novelShelfCache.size > NOVEL_SHELF_CACHE_MAX) novelShelfCache.delete(novelShelfCache.keys().next().value);
    void writeShelfSnapshot(sourceId, genre, record);
    return record;
  }).catch(error => {
    record.promise = null;
    novelShelfCache.delete(key);
    throw error;
  });
  novelShelfCache.set(key, record);
  return record.promise;
}

/* 启动预热：按顺序把前几个题材的货架快照补齐。已有新鲜快照时走库，几乎不发请求。 */
export async function warmNovelShelves({ limit = 6 } = {}) {
  let sources;
  try { sources = await db.prepare("SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at").all(); }
  catch { return { warmed: 0, skipped: 0 }; }
  if (!sources.length) return { warmed: 0, skipped: 0 };
  let warmed = 0, skipped = 0;
  for (const genre of NOVEL_SHELF_GENRES.slice(0, limit)) {
    try {
      const before = novelShelfCache.get('*|' + genre);
      const fresh = before?.at && now() - before.at < NOVEL_SHELF_TTL;
      const record = await novelShelfRecord('', genre, sources);
      if (fresh) skipped++;
      else if (record?.items?.length) warmed++;
    } catch { /* 单个题材失败不影响其余 */ }
  }
  return { warmed, skipped };
}

/* 图片排队与进程内缓存：源站对同一 IP 的并发很敏感，一股脑发二三十张会大面积超时。 */
const IMAGE_CONCURRENCY = 4;
const IMAGE_QUEUE_MAX = 60;
const imageQueues = new Map();
function withImageSlot(key, task) {
  const state = imageQueues.get(key) || { active: 0, queue: [] };
  imageQueues.set(key, state);
  const run = () => {
    state.active++;
    return Promise.resolve().then(task).finally(() => {
      state.active--;
      const next = state.queue.shift();
      if (next) next();
      else if (!state.active) imageQueues.delete(key);
    });
  };
  if (state.active < IMAGE_CONCURRENCY) return run();
  if (state.queue.length >= IMAGE_QUEUE_MAX) return Promise.reject(new Error('图片队列已满'));
  return new Promise((resolve, reject) => { state.queue.push(() => run().then(resolve, reject)); });
}

const imageBytes = new Map();
const IMAGE_BYTES_MAX = 200;
const IMAGE_BYTES_TOTAL = 8 * 1024 * 1024;
let imageBytesUsed = 0;
function rememberImage(token, data, mime) {
  if (!data?.length || data.length > 2 * 1024 * 1024) return;
  const existing = imageBytes.get(token);
  if (existing) { imageBytesUsed -= existing.data.length; imageBytes.delete(token); }
  imageBytes.set(token, { data, mime });
  imageBytesUsed += data.length;
  while (imageBytes.size > IMAGE_BYTES_MAX || imageBytesUsed > IMAGE_BYTES_TOTAL) {
    const oldest = imageBytes.keys().next().value;
    if (oldest === undefined) break;
    imageBytesUsed -= imageBytes.get(oldest).data.length;
    imageBytes.delete(oldest);
  }
}

/* 源站长时间不可达时，避免每张图都等满超时再重试：同一源连续失败后熔断 5 分钟，
   同一张图失败后 10 分钟内直接返回 502，不再占用队列和内存。 */
const IMAGE_FAIL_THRESHOLD = 3;
const IMAGE_SOURCE_COOLDOWN = 5 * 60 * 1000;
const IMAGE_TOKEN_COOLDOWN = 10 * 60 * 1000;
const imageSourceFails = new Map();
const imageTokenFails = new Map();
function imageSourceBlocked(id) {
  const state = imageSourceFails.get(id);
  if (!state) return false;
  if (state.until > now()) return true;
  imageSourceFails.delete(id);
  return false;
}
function noteImageSuccess(id) { imageSourceFails.delete(id); }
function noteImageFailure(id) {
  const state = imageSourceFails.get(id) || { count: 0, until: 0 };
  state.count++;
  if (state.count >= IMAGE_FAIL_THRESHOLD) { state.count = 0; state.until = now() + IMAGE_SOURCE_COOLDOWN; }
  imageSourceFails.set(id, state);
}
function imageTokenFailed(token) {
  const until = imageTokenFails.get(token);
  if (!until) return false;
  if (until > now()) return true;
  imageTokenFails.delete(token);
  return false;
}
function rememberImageFailure(token) {
  imageTokenFails.set(token, now() + IMAGE_TOKEN_COOLDOWN);
  if (imageTokenFails.size > 2000) {
    const deadline = now();
    for (const [key, until] of imageTokenFails) if (until < deadline || imageTokenFails.size > 1500) imageTokenFails.delete(key);
  }
}

export async function handleReadingRoutes(req, res, pathname, { json, readBody }) {
  const done = (status, data, headers) => { json(res, status, data, headers); return true; };
  const url = new URL(req.url, 'http://localhost');
  const user = await currentUser(req);

  /* ---- 源驱动漫画：不读数据库 ---- */
  /* 源清单变化极少：给浏览器 1 分钟私有缓存，切页面不再每次回源；
     前端还有 localStorage 兜底，实际只在首访或缓存过期时打一次。 */
  if (req.method === 'GET' && pathname === '/api/comic/sources') {
    return done(200, { items: await listComicSources({ enabledOnly: true }) }, { 'Cache-Control': 'private, max-age=60' });
  }
  if (req.method === 'GET' && pathname === '/api/comic/categories') {
    return done(200, await listComicCategories(), { 'Cache-Control': 'private, max-age=120' });
  }
  /* 首页题材货架：只读每周一 04:00 入库、06:00 兜底的快照，一周内内容不变。 */
  if (req.method === 'GET' && pathname === '/api/comic/shelves') {
    const genre = String(url.searchParams.get('genre') || '').trim().slice(0, 100);
    try {
      if (!genre) {
        const index = await readComicShelfIndex({ source: String(url.searchParams.get('source') || '').trim().slice(0, 80) });
        /* 没有批次时短缓存，别让「刚建好批次」被浏览器压 5 分钟。 */
        return done(200, index, { 'Cache-Control': index.batch ? 'private, max-age=300' : 'private, max-age=30' });
      }
      const shelf = await readComicShelfItems(genre, { source: String(url.searchParams.get('source') || '').trim().slice(0, 80) });
      if (!shelf) return done(404, { error: '题材货架不存在，请刷新页面重试' });
      return done(200, withCoverTickets(shelf));
    } catch (error) {
      return done(503, { error: error?.message || '题材货架暂不可用' });
    }
  }
  /* 首页随机推荐：直接从本周货架快照抽样，一次请求毫秒级返回，不再轮询源站。
     快照里没有该源内容时回 404，前端自动退回实时浏览。 */
  if (req.method === 'GET' && pathname === '/api/comic/random') {
    try {
      const items = await readComicShelfRandom({ source: String(url.searchParams.get('source') || '').trim().slice(0, 80) });
      if (!items) return done(404, { error: '货架快照还没有内容' });
      return done(200, withCoverTickets({ items }), { 'Cache-Control': 'private, max-age=30' });
    } catch (error) {
      return done(503, { error: error?.message || '随机推荐暂不可用' });
    }
  }
  if (req.method === 'GET' && pathname === '/api/comic/search') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return done(400, { error: '请输入搜索词' });
    try {
      return done(200, withCoverTickets(await searchComicSources(q, String(url.searchParams.get('source') || ''), {
        progressive: url.searchParams.get('progressive') === '1',
        genre: String(url.searchParams.get('genre') || '').trim().slice(0, 200),
      })));
    } catch (error) {
      return done(503, { error: error?.message || '搜索暂不可用' });
    }
  }
  if (req.method === 'GET' && pathname === '/api/comic/browse') {
    try {
      const sourceId = String(url.searchParams.get('source') || '');
      const wantedGenre = String(url.searchParams.get('genre') || '').trim();
      const wantsAll = url.searchParams.get('all') === '1';
      /* 选源后要看「全部作品」：优先换成该源的「全部」分类。
         分类接口慢或挂掉时直接按源推荐展示，不插提示——用户要的是内容本身。 */
      let allScope = false;
      if (wantsAll && !wantedGenre) {
        const scope = sourceId ? await resolveSourceAllCategory(sourceId) : ALL_CATEGORY_SCOPE;
        if (scope) { url.searchParams.set('genre', scope); allScope = true; }
      }
      const browseOptions = () => ({
        cursor: url.searchParams.get('cursor'),
        pageSize: url.searchParams.get('pageSize') ?? 24,
        progressive: url.searchParams.get('progressive') === '1',
        genre: String(url.searchParams.get('genre') || '').trim().slice(0, 200),
        fresh: url.searchParams.get('fresh') === '1',
      });
      let result;
      if (allScope) {
        try {
          result = await browseComicSources(sourceId, browseOptions());
        } catch {
          /* 分类接口挂了也别让整页报错：退回推荐首页。 */
          url.searchParams.delete('genre');
          result = await browseComicSources(sourceId, browseOptions());
        }
      } else {
        /* 题材浏览带上数据库货架的「题材→源内分类名」映射：
           首页货架「查看全部」和筛选面板选题材打开同一份跨源内容，而不是只命中同名分类的个别源。 */
        const genreMap = wantedGenre ? await readComicShelfGenreMap(wantedGenre).catch(() => null) : null;
        result = await browseComicSources(sourceId, { ...browseOptions(), genreMap });
      }
      /* 「全部」分类存在但返回空（部分源如此）时，自动退回推荐的首页，不让用户面对空白。 */
      if (allScope && url.searchParams.get('genre') && !url.searchParams.get('cursor')
        && !(result.items || []).length && result.hasMore !== true) {
        url.searchParams.delete('genre');
        result = await browseComicSources(sourceId, browseOptions());
      }
      const resolved = String(url.searchParams.get('genre') || '').trim();
      const mode = resolved === ALL_CATEGORY_SCOPE || (wantsAll && resolved) ? 'all' : (resolved ? 'genre' : 'explore');
      return done(200, { ...withCoverTickets(result), mode });
    } catch (error) {
      return done([400, 410, 503].includes(error?.status) ? error.status : 503, {
        error: error?.message || '推荐暂不可用', errors: error?.errors || [],
      });
    }
  }

  if (req.method === 'GET' && pathname === '/api/novel/sources') {
    const rows = await db.prepare("SELECT id,name,engine FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at").all();
    return done(200, { items: rows.map(({id,name,engine}) => ({id,name,engine})) }, { 'Cache-Control': 'private, max-age=60' });
  }
  /* 小说检索入库、题材货架与随机推荐共用模块级的 novelWorksFromSearch / novelShelfRecord。 */
  if (req.method === 'GET' && pathname === '/api/novel/search') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 100);
    if (!q) return done(400, { error: '请输入搜索词' });
    const sourceId = String(url.searchParams.get('source') || '');
    const sources = await db.prepare("SELECT * FROM reading_sources WHERE enabled AND kind='novel'").all();
    const selected = sources.filter(source => !sourceId || source.id === sourceId);
    if (sourceId && !selected.length) return done(404, { error: '来源不存在或已停用' });
    const { items, errors } = await novelWorksFromSearch(selected, q);
    return done(200, { items, errors, hasMore:false, warnings:selected.length ? ['当前来源仅返回首批搜索结果，不支持翻页。'] : ['尚未配置可用的小说来源'] });
  }

  /* 小说首页题材货架：Legado 书源多数只声明搜索规则（没有 exploreUrl 分类），
     所以按题材关键词向各源检索，结果归档成「源 × 题材」货架，前端结构与漫画首页一致。 */
  if (req.method === 'GET' && pathname === '/api/novel/shelves') {
    const sourceId = String(url.searchParams.get('source') || '');
    const genre = String(url.searchParams.get('genre') || '').trim().slice(0, 40);
    const sources = await db.prepare("SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at").all();
    const selected = sources.filter(source => !sourceId || source.id === sourceId);
    if (sourceId && !selected.length) return done(404, { error: '来源不存在或已停用' });
    if (!genre) {
      return done(200, {
        shelves: selected.length ? NOVEL_SHELF_GENRES.map((name, ord) => ({ genre: name, name, count: 0, ord })) : [],
        refreshedAt: now(),
        errors: selected.length ? [] : ['尚未配置可用的小说来源'],
      });
    }
    if (!NOVEL_SHELF_GENRES.includes(genre)) return done(400, { error: '未知的题材' });
    if (!selected.length) return done(200, { items: [], genre, errors: ['尚未配置可用的小说来源'] });
    try {
      const record = await novelShelfRecord(sourceId, genre, selected);
      return done(200, { items: record.items, genre, errors: record.errors });
    } catch (error) {
      return done(503, { error: error?.message || '题材货架暂不可用', errors: [] });
    }
  }

  /* 小说随机推荐：每次抽几个题材混合，和漫画「随机推荐」同一套卡片与跑马灯。 */
  if (req.method === 'GET' && pathname === '/api/novel/browse') {
    const sourceId = String(url.searchParams.get('source') || '');
    const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') || 24), 1), 30);
    const sources = await db.prepare("SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at").all();
    const selected = sources.filter(source => !sourceId || source.id === sourceId);
    if (sourceId && !selected.length) return done(404, { error: '来源不存在或已停用' });
    if (!selected.length) return done(200, { items: [], errors: ['尚未配置可用的小说来源'] });
    /* 先吃已经抓过的题材货架：首页先加载货架时随机推荐就几乎不用再发请求；
       缓存里不够一屏才补 1–2 个新题材。 */
    const prefix = (sourceId || '*') + '|';
    const cached = [];
    for (const [key, record] of novelShelfCache) {
      if (!key.startsWith(prefix) || !record.at || now() - record.at >= NOVEL_SHELF_TTL) continue;
      cached.push([key.slice(prefix.length), record]);
    }
    const pool = new Map(), errors = [];
    for (const [, record] of cached) for (const work of record.items) if (!pool.has(work.id)) pool.set(work.id, work);
    if (pool.size < pageSize) {
      const missing = NOVEL_SHELF_GENRES.filter(genre => !cached.some(([name]) => name === genre));
      const picks = missing.sort(() => Math.random() - .5).slice(0, pool.size ? 1 : 2);
      const records = await Promise.allSettled(picks.map(genre => novelShelfRecord(sourceId, genre, selected)));
      for (const record of records) {
        if (record.status !== 'fulfilled') continue;
        errors.push(...record.value.errors);
        for (const work of record.value.items) if (!pool.has(work.id)) pool.set(work.id, work);
      }
    }
    return done(200, { items: [...pool.values()].sort(() => Math.random() - .5).slice(0, pageSize), errors });
  }

  /* ---- 目录 ---- */
  if (req.method === 'GET' && pathname === '/api/reading/catalog') {
    const kind = url.searchParams.get('kind') || 'comic';
    if (!KINDS.has(kind)) return done(400, { error: '阅读类型无效' });
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    const sort = url.searchParams.get('sort') || 'curated';
    const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') || 60), 1), 60);
    const cursor = decodeCursor(url.searchParams.get('cursor'));
    /* 漫画与小说都不再入库（迁移 010 已删除 comics/novels）：库内目录恒为空，
       作品全部来自源搜索的实时结果与用户阅读历史，这里不再查任何作品表。 */
    const rows = [];
    const hasMore = false;
    const page = rows;
    const items = [];
    const sourceCount = Number((await db.prepare('SELECT count(*) c FROM reading_sources WHERE enabled AND kind=?').get(kind)).c);
    return done(200, {
      items, hasMore, nextCursor: hasMore ? encodeCursor(page.at(-1)) : null,
      pageSize, sourceCount, warnings: sourceCount ? [] : ['尚未配置阅读来源，当前只显示本机作品库'],
    });
  }

  /* ---- 我的收藏 / 阅读记录 ---- */
  if (req.method === 'GET' && pathname === '/api/reading/library') {
    if (!user) return done(401, { error: '请先登录' });
    const kind = url.searchParams.get('kind') || 'comic';
    if (!KINDS.has(kind)) return done(400, { error: '阅读类型无效' });
    const favorite = url.searchParams.get('favorite') === 'true';
    const where = favorite ? 'st.favorite' : 'st.last_visited_at>0';
    const items = [];
    if (kind === 'comic') {
      /* 漫画全部是源驱动作品：作品信息优先取快照，快照丢失时退回 reading_states 里存的标题。
         LEFT JOIN 是刻意的——源被停用/删除后记录不能整条消失。 */
      const virtual = await db.prepare(`SELECT v.snapshot,st.* FROM reading_states st LEFT JOIN reading_virtual_works v ON v.work_id=st.work_id
        WHERE st.user_id=? AND ${where} AND (st.work_channel='comic' OR (st.work_channel='' AND v.snapshot IS NOT NULL))
        ORDER BY ${favorite ? 'st.updated_at' : 'st.last_visited_at'} DESC LIMIT 500`).all(user.id);
      for (const row of virtual) {
        const work = row.snapshot?.work
          ? { ...row.snapshot.work, poster: row.snapshot.work.posterRaw || row.snapshot.work.poster,
              recovery: { sourceId: row.snapshot.sourceId, comicId: row.snapshot.comicId } }
          : staleWork(row, 'comic');
        items.push({
          ...work,
          readingState: { favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id, chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index), chapterTotal: Number(row.chapter_total || 0), position: Number(row.position), page: Number(row.page), revision: Number(row.revision), updatedAt: Number(row.updated_at), historyAt: Number(row.last_visited_at || 0) },
        });
      }
      items.sort((a,b) => Number(b.readingState[favorite ? 'updatedAt' : 'historyAt'])-Number(a.readingState[favorite ? 'updatedAt' : 'historyAt']));
    } else {
      /* 小说没有作品表：按阅读条目聚合；条目被删时仍用 reading_states 的标题兜底。 */
      const rows = await db.prepare(`SELECT e.work_id, e.title, e.author, e.summary, e.cover, e.source_id,
          st.work_title, st.work_author, st.work_poster, st.work_channel, st.work_id state_work_id,
          st.favorite, st.entry_id, st.chapter_id, st.chapter_title, st.chapter_index, st.chapter_total,
          st.position, st.page, st.revision, st.last_visited_at, st.updated_at state_updated
        FROM reading_states st LEFT JOIN reading_entries e ON e.work_id = st.work_id
        WHERE st.user_id = ? AND ${where} AND (st.work_channel='novel' OR (st.work_channel='' AND e.work_id IS NOT NULL))
        ORDER BY ${favorite ? 'st.updated_at' : 'st.last_visited_at'} DESC, e.created_at LIMIT 500`).all(user.id);
      const seen = new Set();
      for (const row of rows) {
        const workId = row.state_work_id;
        if (seen.has(workId)) continue;
        seen.add(workId);
        const work = row.title
          ? workOf(novelWorkRow(workId, row.title, row.author, row.summary, row.cover, row.source_id))
          : staleWork({ ...row, work_id: workId }, 'novel');
        items.push({
          ...work,
          readingState: {
            favorite: !!row.favorite, entryId: row.entry_id, chapterId: row.chapter_id,
            chapterTitle: row.chapter_title, chapterIndex: Number(row.chapter_index), chapterTotal: Number(row.chapter_total || 0),
            position: Number(row.position), page: Number(row.page),
            revision: Number(row.revision), updatedAt: Number(row.state_updated), historyAt: Number(row.last_visited_at || 0),
          },
        });
      }
    }
    return done(200, { items: withCoverTickets(items.slice(0,500)) });
  }

  if (req.method === 'DELETE' && pathname === '/api/reading/history') {
    if (!user) return done(401, { error: '请先登录' });
    const kind = url.searchParams.get('kind');
    if (!KINDS.has(kind)) return done(400, { error: '阅读类型无效' });
    await db.transaction(async () => {
      await db.lock('reading:'+user.id);
      /* 清空历史：漫画按快照表圈定作品，小说按阅读条目圈定，都不再引用已删除的作品表。 */
      const scope = kind === 'comic' ? 'SELECT work_id FROM reading_virtual_works' : 'SELECT work_id FROM reading_entries';
      await db.prepare(`UPDATE reading_states SET last_visited_at=0,entry_id=NULL,chapter_id=NULL,chapter_title='',chapter_index=0,chapter_total=0,position=0,page=0,revision=revision+1,updated_at=? WHERE user_id=? AND work_id IN (${scope})`).run(now(),user.id);
    })();
    return done(200, { ok:true });
  }

  /* ---- 作品详情与状态 ---- */
  const workMatch = pathname.match(/^\/api\/reading\/works\/([^/]+)(\/.*)?$/);
  if (workMatch) {
    const workId = decodeURIComponent(workMatch[1]);
    const rest = workMatch[2] || '';

    if (isVirtualWork(workId) && req.method === 'POST' && rest === '/restore') {
      const body = await readBody(req);
      const work = await restoreVirtualIdentity(workId, body);
      if (!work) return done(404, { error: '无法恢复原来的来源，来源可能已停用或记录不完整' });
      return done(200, { work: withCoverTickets(work), state: await stateOf(user?.id, workId) });
    }

    if (rest === '/history' && ['PUT','DELETE'].includes(req.method)) {
      if (!user) return done(401, { error:'请先登录' });
      const work = isVirtualWork(workId) ? await getVirtualWork(workId) : await catalogWork(workId);
      if (!work) return done(404, { error:'作品不存在' });
      if (isVirtualWork(workId)) await persistVirtualWork(workId);
      await db.transaction(async () => {
        await db.lock('reading:'+user.id);
        if (req.method === 'PUT') {
          const meta = workSnapshotOf(work, isVirtualWork(workId) ? 'comic' : 'novel');
          await db.prepare(`INSERT INTO reading_states(user_id,work_id,last_visited_at,updated_at,revision,work_title,work_author,work_poster,work_source,work_source_id,work_channel)
            VALUES(?,?,?,?,0,?,?,?,?,?,?)
            ON CONFLICT(user_id,work_id) DO UPDATE SET last_visited_at=excluded.last_visited_at,
              work_title=COALESCE(NULLIF(excluded.work_title,''),reading_states.work_title),
              work_author=COALESCE(NULLIF(excluded.work_author,''),reading_states.work_author),
              work_poster=COALESCE(NULLIF(excluded.work_poster,''),reading_states.work_poster),
              work_source=COALESCE(NULLIF(excluded.work_source,''),reading_states.work_source),
              work_source_id=COALESCE(NULLIF(excluded.work_source_id,''),reading_states.work_source_id),
              work_channel=COALESCE(NULLIF(excluded.work_channel,''),reading_states.work_channel)`)
            .run(user.id,workId,now(),now(),meta.title,meta.author,meta.poster,meta.source,meta.sourceId,meta.channel);
        }
        else await db.prepare(`UPDATE reading_states SET last_visited_at=0,entry_id=NULL,chapter_id=NULL,chapter_title='',chapter_index=0,chapter_total=0,position=0,page=0,revision=revision+1,updated_at=? WHERE user_id=? AND work_id=?`).run(now(),user.id,workId);
      })();
      return done(200, { state:await stateOf(user.id,workId),ok:true });
    }

    /* 源驱动作品的账号状态和恢复快照保存在数据库。 */
    if (isVirtualWork(workId) && !(req.method === 'PUT' && rest === '/state')) {
      const virtual = await getVirtualWork(workId);
      if (!virtual) return done(404, { error: '作品缓存已过期，请重新搜索' });
      if (req.method === 'GET' && rest === '') {
        return done(200, { work: withCoverTickets(virtual), state: await stateOf(user?.id, workId) });
      }
      if (req.method === 'GET' && rest === '/sources') {
        return done(200, { items: await getVirtualSources(workId) });
      }
      if (req.method === 'POST' && rest === '/sources/search') {
        return done(200, { items: await getVirtualSources(workId), errors: [] });
      }
      return done(404, { error: '接口不存在' });
    }

    const work = isVirtualWork(workId) ? await getVirtualWork(workId) : await catalogWork(workId);
    if (!work) return done(404, { error: '作品不存在' });

    if (req.method === 'GET' && rest === '') {
      const state = await stateOf(user?.id, workId);
      return done(200, { work: withCoverTickets(workOf(work)), state });
    }

    if (req.method === 'PUT' && rest === '/state') {
      if (!user) return done(401, { error: '请先登录' });
      const body = await readBody(req);
      const result = await db.transaction(async () => {
      const done = (status, data) => ({status, data});
      await db.lock('reading:'+user.id);
      const current = await stateOf(user.id, workId);
      if (body.expectedRevision === undefined || body.expectedRevision === null) {
        return done(428, { error: '缺少版本号，请刷新后重试', state: current });
      }
      if (Number(body.expectedRevision) !== Number(current?.revision || 0)) {
        return done(409, { error: '阅读记录已在别处更新', state: current });
      }
      if (['page','chapterIndex','chapterTotal'].some(key => body[key] !== undefined && (!Number.isSafeInteger(body[key]) || body[key] < 0 || body[key] > 2147483647)) || (body.position !== undefined && (!Number.isFinite(body.position) || body.position < 0 || body.position > 1))) return done(400, { error:'阅读进度无效' });
      const patch = {
        favorite: body.favorite !== undefined ? !!body.favorite : !!current?.favorite,
        entryId: body.entryId !== undefined ? String(body.entryId) : current?.entryId || null,
        chapterId: body.chapterId !== undefined ? String(body.chapterId) : current?.chapterId || null,
        chapterTitle: body.chapterTitle !== undefined ? String(body.chapterTitle).slice(0, 200) : current?.chapterTitle || '',
        chapterIndex: body.chapterIndex !== undefined ? Math.max(0, Number(body.chapterIndex) || 0) : current?.chapterIndex || 0,
        chapterTotal: body.chapterTotal !== undefined ? Math.max(0, Number(body.chapterTotal) || 0) : current?.chapterTotal || 0,
        position: body.position !== undefined ? Math.min(Math.max(Number(body.position) || 0, 0), 1) : current?.position || 0,
        page: body.page !== undefined ? Math.max(0, Number(body.page) || 0) : current?.page || 0,
      };
      if (patch.entryId) {
        const entry = isVirtualWork(workId) ? await getVirtualEntrySource(patch.entryId) : await db.prepare('SELECT work_id FROM reading_entries WHERE id=?').get(patch.entryId);
        if (!entry || (entry.work_id || entry.workId) !== workId) return done(400, { error: '来源条目不属于该作品' });
      }
      const revision = Number(current?.revision || 0) + 1;
      if (isVirtualWork(workId)) await persistVirtualWork(workId);
      const meta = workSnapshotOf(work, isVirtualWork(workId) ? 'comic' : 'novel');
      const saved = await db.prepare(`INSERT INTO reading_states(user_id,work_id,favorite,entry_id,chapter_id,chapter_title,chapter_index,chapter_total,position,page,revision,updated_at,last_visited_at,work_title,work_author,work_poster,work_source,work_source_id,work_channel)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(user_id,work_id) DO UPDATE SET favorite=excluded.favorite,entry_id=excluded.entry_id,chapter_id=excluded.chapter_id,
          chapter_title=excluded.chapter_title,chapter_index=excluded.chapter_index,chapter_total=excluded.chapter_total,position=excluded.position,page=excluded.page,
          revision=excluded.revision,updated_at=excluded.updated_at,last_visited_at=excluded.last_visited_at,
          work_title=COALESCE(NULLIF(excluded.work_title,''),reading_states.work_title),
          work_author=COALESCE(NULLIF(excluded.work_author,''),reading_states.work_author),
          work_poster=COALESCE(NULLIF(excluded.work_poster,''),reading_states.work_poster),
          work_source=COALESCE(NULLIF(excluded.work_source,''),reading_states.work_source),
          work_source_id=COALESCE(NULLIF(excluded.work_source_id,''),reading_states.work_source_id),
          work_channel=COALESCE(NULLIF(excluded.work_channel,''),reading_states.work_channel) WHERE reading_states.revision=excluded.revision-1`)
        .run(user.id, workId, patch.favorite, patch.entryId, patch.chapterId, patch.chapterTitle, patch.chapterIndex, patch.chapterTotal, patch.position, patch.page, revision, now(), body.chapterId !== undefined ? now() : current?.historyAt || 0, meta.title, meta.author, meta.poster, meta.source, meta.sourceId, meta.channel);
      if (!saved.changes) return done(409, { error:'阅读记录已在别处更新',state:await stateOf(user.id,workId) });
      return done(200, { state: await stateOf(user.id, workId) });
      })();
      return done(result.status, result.data);
    }

    if (req.method === 'GET' && rest === '/sources') {
      const rows = await sourceRows(workId);
      return done(200, { items: rows.filter(row => row.enabled).map(entryView) });
    }

    if (req.method === 'POST' && rest === '/sources/search') {
      const body = await readBody(req);
      const sources = await db.prepare('SELECT * FROM reading_sources WHERE enabled AND kind=?').all(work.channel);
      if (!sources.length) return done(200, { items: [], errors: ['尚未配置可用的阅读来源'] });
      const items = [], errors = [];
      const query = String(body.q || work.title).slice(0, 100);
      for (const source of sources) {
        try {
          const result = await searchSource({ id: source.id, engine: source.engine, config: source.config, kind: source.kind }, query);
          for (const item of result.items) {
            /* 只有作者一致（或来源与作品已建立映射）才允许挂到当前作品，避免同名误并。 */
            const existing = await db.prepare('SELECT * FROM reading_entries WHERE source_id=? AND external_id=?').get(source.id, item.externalId);
            if (existing && existing.work_id !== workId) continue;
            const authorMatches = !work.director || !item.author || item.author === work.director;
            if (!existing && !authorMatches) continue;
            if (!existing) {
              const id = 'entry-' + crypto.randomUUID();
              await db.prepare(`INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id,external_id) DO NOTHING`)
                .run(id, workId, source.id, item.externalId, item.title, item.author, item.summary, item.cover, item.url, now(), now());
            } else {
              await db.prepare('UPDATE reading_entries SET title=?,author=?,summary=?,cover=?,external_url=?,updated_at=? WHERE id=?')
                .run(item.title, item.author, item.summary, item.cover, item.url, now(), existing.id);
            }
          }
        } catch (error) {
          errors.push(source.name + '：' + (error instanceof SourceError ? error.message : '请求失败'));
        }
      }
      const rows = await sourceRows(workId);
      return done(200, { items: rows.filter(row => row.enabled).map(entryView), errors });
    }
    return done(404, { error: '接口不存在' });
  }

  /* ---- 章节 ---- */
  const entryMatch = pathname.match(/^\/api\/reading\/entries\/([^/]+)\/chapters(?:\/([^/]+))?$/);
  if (entryMatch) {
    const entryId = decodeURIComponent(entryMatch[1]);
    const chapterKey = entryMatch[2] ? decodeURIComponent(entryMatch[2]) : null;

    /* 源驱动的虚拟条目：目录与图片按需向源请求，不查数据库。 */
    if (isVirtualEntry(entryId)) {
      const context = await getVirtualEntrySource(entryId);
      if (!context) return done(404, { error: '来源已停用或已过期' });
      const source = { id: context.source.id, engine: 'venera', config: { script: context.source.script }, kind: 'comic' };
      if (!chapterKey) {
        try {
          const chapters = await getVirtualChapters(entryId);
          if (!chapters) return done(404, { error: '来源已停用或已过期' });
          const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
          const state = await stateOf(user?.id, context.workId);
          const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
          return done(200, { items, resume: { entryId, ...resume } });
        } catch (error) {
          return done(502, { error: error?.message || '读取目录失败' });
        }
      }
      const rawChapterId = await resolveRawChapterId(chapterKey, entryId,
        () => getVirtualChapters(entryId), row => row.id);
      if (!rawChapterId) return done(404, { error: '章节已过期，请重新打开目录' });
      try {
        const content = await getVirtualPages(entryId, rawChapterId);
        if (!content) return done(404, { error: '章节已过期，请重新打开目录' });
        const pages = await chapterImageView(source, content.pages);
        return done(200, { id: chapterKey, content: { ...content, pages }, source: { name: context.source.name, engine: 'venera' } });
      } catch (error) {
        return done(502, { error: error?.message || '读取正文失败' });
      }
    }

    const entry = await db.prepare(`SELECT e.*, s.engine, s.config, s.enabled, s.name source_name
      FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id WHERE e.id=?`).get(entryId);
    if (!entry || !entry.enabled) return done(404, { error: '来源已停用或不存在' });
    const source = { id: entry.source_id, engine: entry.engine, config: entry.config, kind: entry.source_kind };
    const entryRow = { externalId: entry.external_id, title: entry.title, author: entry.author };

    if (!chapterKey) {
      /* 目录先读缓存：源站目录一次 5–20 秒，同一本书第二次打开应该秒开。 */
      const cachedList = await readCachedChapterList(entryId);
      if (cachedList) {
        const state = await stateOf(user?.id, entry.work_id);
        const resume = state ? alignChapter(state, cachedList) : { chapterId: null, requiresChoice: false };
        return done(200, { items: cachedList, resume: { entryId, ...resume }, cached: true });
      }
      try {
        const chapters = await getSourceChapters(source, entryRow);
        const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
        void writeCachedChapterList(entryId, items);
        const state = await stateOf(user?.id, entry.work_id);
        const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
        return done(200, { items, resume: { entryId, ...resume } });
      } catch (error) {
        return done(502, { error: error instanceof SourceError ? error.message : '读取目录失败' });
      }
    }

    const rawChapterId = await resolveRawChapterId(chapterKey, entryId,
      () => getSourceChapters(source, entryRow), chapter => chapter.id);
    if (!rawChapterId) return done(404, { error: '章节已过期，请重新打开目录' });
    /* 正文是静态文本，命中缓存就直接回，源站都不用碰。 */
    const cachedChapter = await readCachedChapter(entryId, chapterKey);
    if (cachedChapter) {
      return done(200, { id: chapterKey, content: directChapterContent(cachedChapter), source: { name: entry.source_name, engine: entry.engine }, cached: true });
    }
    try {
      const content = await getSourceContent(source, entryRow, { id: rawChapterId });
      const pages = await chapterImageView(source, content.pages);
      const payload = { ...content, pages };
      if (content.type === 'text') void writeCachedChapter(entryId, chapterKey, { type: 'text', paragraphs: content.paragraphs });
      return done(200, {
        id: chapterKey,
        content: payload,
        source: { name: entry.source_name, engine: entry.engine },
      });
    } catch (error) {
      return done(502, { error: error instanceof SourceError ? error.message : '读取正文失败' });
    }
  }

  /* ---- 图片代理 ---- */
  const imageMatch = pathname.match(/^\/api\/reading\/images\/([a-f0-9]{48})$/);
  if (imageMatch) {
    const token = imageMatch[1];
    const ticket = imageTickets.get(token);
    if (!ticket || ticket.expires < now()) return done(404, { error: '图片地址已过期' });
    /* 票据是对「源 + 图片地址 + 请求头」的确定性哈希，同一张图的地址永远一致，
       所以可以放心让浏览器长期缓存：命中后连源站都不请求。 */
    const etag = '"' + token + '"';
    const cacheControl = 'private, max-age=31536000, immutable';
    if ((req.headers['if-none-match'] || '').split(',').map(tag => tag.trim()).includes(etag)) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': cacheControl }).end();
      return true;
    }
    /* 进程内再留一层：滚动回看、换筛选、重开详情都不必再找源站要同一张图。 */
    const cached = imageBytes.get(token);
    if (cached) {
      imageBytes.delete(token); imageBytes.set(token, cached);
      res.writeHead(200, { 'Content-Type': cached.mime, 'Cache-Control': cacheControl, 'ETag': etag, 'Content-Length': cached.data.length });
      res.end(cached.data);
      return true;
    }
    let source = await db.prepare('SELECT id, engine, config FROM reading_sources WHERE id=?').get(ticket.sourceId);
    if (!source) {
      const local = await getComicSource(ticket.sourceId);
      if (local) source = { id: local.id, engine: 'venera', config: { script: local.script } };
    }
    if (!source) return done(404, { error: '来源不存在' });
    if (imageTokenFailed(token)) return done(502, { error: '图片暂时不可用' });
    if (imageSourceBlocked(source.id)) { rememberImageFailure(token); return done(502, { error: '图片源暂时不可用' }); }
    try {
      /* 首页一屏就要二三十张封面，全放出去源站会大面积超时，
         按源排队（4 路）比一口气打过去更快拿到图；失败再给一次机会。 */
      const loadCover = async () => {
        try { return await fetchSourceImage({ id: source.id, engine: source.engine, config: source.config }, ticket.url, ticket.headers); }
        catch (error) {
          await new Promise(resolve => setTimeout(resolve, 400));
          return fetchSourceImage({ id: source.id, engine: source.engine, config: source.config }, ticket.url, ticket.headers);
        }
      };
      const { data, mime } = await withImageSlot(source.id, loadCover);
      noteImageSuccess(source.id);
      const type = mime || 'application/octet-stream';
      rememberImage(token, data, type);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cacheControl, 'ETag': etag, 'Content-Length': data.length });
      res.end(data);
      return true;
    } catch (error) {
      noteImageFailure(source.id);
      rememberImageFailure(token);
      json(res, 502, { error: error.message || '图片读取失败' });
      return true;
    }
  }

  return false;
}

/* 管理端：阅读来源的增删改查。调用前已完成管理员校验。 */
export async function handleReadingAdminRoutes(req, res, pathname, { json, readBody }) {
  const done = (status, data, headers) => { json(res, status, data, headers); return true; };

  /* 源驱动漫画：配置存本地 JSON，不写数据库。 */
  if (pathname === '/api/admin/comic/sources' && req.method === 'GET') {
    return done(200, { items: await listComicSources() });
  }
  if (pathname === '/api/admin/comic/sources' && req.method === 'POST') {
    const body = await readBody(req);
    const input = body.source || {};
    if (input.trusted !== true) return done(400, { error: '请确认该脚本来自可信来源' });
    try {
      const source = await importComicSource({ name: input.name, script: input.script, scriptUrl: input.scriptUrl, enabled: input.enabled !== false });
      return done(200, { source });
    } catch (error) {
      return done(400, { error: error.message || '导入失败' });
    }
  }
  if (pathname === '/api/admin/comic/repo' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.trusted !== true) return done(400, { error: '请确认该仓库来源可信' });
    const url = String(body.url || '').trim();
    if (!url) return done(400, { error: '请填写仓库 index.json 地址' });
    try {
      const result = await importComicRepo(url);
      return done(200, result);
    } catch (error) {
      return done(400, { error: error.message || '仓库导入失败' });
    }
  }
  if (pathname === '/api/admin/comic/sources/enabled' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      return done(200, await setComicSourcesEnabled(body.ids, body.enabled));
    } catch (error) {
      return done([400, 404, 409].includes(error?.status) ? error.status : 503, { error: error?.message || '批量设置来源失败' });
    }
  }
  if (pathname === '/api/admin/comic/sources/check' && req.method === 'POST') {
    try { return done(200, await startComicSourceCheck()); }
    catch (error) { return done([400, 404, 409, 410].includes(error?.status) ? error.status : 503, { error: error?.message || '无法启动漫画源检测' }); }
  }
  const comicCheck = pathname.match(/^\/api\/admin\/comic\/sources\/check\/([^/]+)(\/apply)?$/);
  if (comicCheck && ((req.method === 'GET' && !comicCheck[2]) || (req.method === 'POST' && comicCheck[2]))) {
    try {
      const id = decodeURIComponent(comicCheck[1]);
      if (!comicCheck[2]) return done(200, await getComicSourceCheck(id));
      const body = await readBody(req);
      return done(200, await (Object.hasOwn(body, 'ids') ? applyComicSourceCheck(id, body.action, body.ids) : applyComicSourceCheck(id, body.action)));
    } catch (error) {
      return done([400, 404, 409, 410].includes(error?.status) ? error.status : 503, { error: error?.message || '漫画源检测操作失败' });
    }
  }
  const comicTest = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)\/test$/);
  if (comicTest && req.method === 'POST') {
    try {
      return done(200, { ok: true, ...(await testComicSource(decodeURIComponent(comicTest[1]))) });
    } catch (error) {
      return done(502, { ok: false, error: error.message || '连接失败' });
    }
  }
  const comicOne = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)$/);
  if (comicOne && req.method === 'DELETE') {
    await deleteComicSource(decodeURIComponent(comicOne[1]));
    return done(200, { ok: true });
  }
  const comicToggle = pathname.match(/^\/api\/admin\/comic\/sources\/([^/]+)\/enabled$/);
  if (comicToggle && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const source = await setComicSourceEnabled(decodeURIComponent(comicToggle[1]), body.enabled);
      return source ? done(200, { source }) : done(404, { error: '来源不存在' });
    } catch (error) {
      return done([400, 404, 409].includes(error?.status) ? error.status : 503, { error: error?.message || '设置来源失败' });
    }
  }

  /* ---- 首页题材货架：查看状态、手动抓取、手动发布 ---- */
  if (pathname === '/api/admin/comic/shelves' && req.method === 'GET') {
    return done(200, await comicShelfStatus());
  }
  if (pathname === '/api/admin/comic/shelves/build' && req.method === 'POST') {
    buildComicShelfSnapshot({ reason: 'manual' }).catch(error => console.error('[comic-shelves] 手动抓取失败:', error?.message || error));
    return done(202, { started: true, status: await comicShelfStatus() });
  }
  if (pathname === '/api/admin/comic/shelves/publish' && req.method === 'POST') {
    const result = await publishComicShelfSnapshot();
    return done(result.ok ? 200 : 409, result);
  }

  if (pathname === '/api/admin/reading/sources' && req.method === 'GET') {
    const rows = await db.prepare('SELECT * FROM reading_sources ORDER BY kind, created_at').all();
    return done(200, {
      items: rows.map(row => ({
        id: row.id, name: row.name, kind: row.kind, engine: row.engine,
        enabled: !!row.enabled, config: row.config, updatedAt: Number(row.updated_at),
      })),
    });
  }

  if (pathname === '/api/admin/reading/sources' && req.method === 'POST') {
    const body = await readBody(req, 4 * 1024 * 1024 + 65536);
    let prepared;
    try {
      if (body.legadoUrl !== undefined && (body.legado !== undefined || body.source !== undefined)) throw new Error('JSON 地址与书源内容请二选一');
      if (body.legadoUrl !== undefined) {
        const target = checkedUrl(body.legadoUrl);
        const result = await fetchLegadoText(target, { maxBytes: 2 * 1024 * 1024, timeoutMs: 20000 });
        prepared = prepareLegadoImport(result.text);
      } else if (body.legado !== undefined) prepared = prepareLegadoImport(body.legado);
      else prepared = { batch: false, total: 1, sources: [validateSource(body.source || {})], errors: [], disabled: 0 };
    } catch (error) { return done(400, { error: error.message }); }
    if (!prepared.sources.length) return done(400, { error: prepared.errors[0]?.error || '没有可导入的书源', ...prepared, sources: [] });
    /* 同一个书源地址重复导入时更新原记录，不在后台堆出副本。 */
    const result = await saveLegadoImport(db, prepared, { requestedId: String(body.source?.id || '').trim() });
    return done(200, prepared.batch ? result : { ...result, source: result.sources[0] });
  }

  const one = pathname.match(/^\/api\/admin\/reading\/sources\/([^/]+)$/);
  if (one && req.method === 'DELETE') {
    const id = decodeURIComponent(one[1]);
    await db.transaction(async () => {
      await db.prepare('DELETE FROM reading_entries WHERE source_id=?').run(id);
      await db.prepare('DELETE FROM reading_sources WHERE id=?').run(id);
    });
    return done(200, { ok: true });
  }

  const enabledMatch = pathname.match(/^\/api\/admin\/reading\/sources\/([^/]+)\/enabled$/);
  if (enabledMatch && req.method === 'POST') {
    const body = await readBody(req);
    if (typeof body.enabled !== 'boolean') return done(400, {error:'enabled 必须为布尔值'});
    const id = decodeURIComponent(enabledMatch[1]);
    const row = await db.prepare("SELECT id,config FROM reading_sources WHERE id=? AND kind='novel'").get(id);
    if (!row) return done(404, {error:'小说来源不存在'});
    if (body.enabled && row.config.importError) return done(409, { error: '该书源规则尚不兼容，请修正后重新导入：' + row.config.importError });
    await db.prepare('UPDATE reading_sources SET enabled=?,updated_at=? WHERE id=?').run(body.enabled, now(), id);
    return done(200, {ok:true});
  }
  if (req.method === 'POST' && /^\/api\/admin\/reading\/sources\/[^/]+\/test$/.test(pathname)) {
    const id = pathname.match(/^\/api\/admin\/reading\/sources\/([^/]+)\/test$/)?.[1];
    if (!id) return done(404, { error: '接口不存在' });
    const row = await db.prepare('SELECT * FROM reading_sources WHERE id=?').get(decodeURIComponent(id));
    if (!row) return done(404, { error: '来源不存在' });
    try {
      const result = await probeSource({ id: row.id, engine: row.engine, kind: row.kind, config: row.config });
      return done(200, { ok: true, ...result });
    } catch (error) {
      return done(502, { ok: false, error: error.message || '连接失败' });
    }
  }

  return false;
}
