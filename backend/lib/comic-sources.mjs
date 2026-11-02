/* 源驱动的漫画目录：源配置存本地 JSON，不写数据库。
   搜索/详情/目录/图片全部按需向 Venera 兼容源请求，
   作品与来源条目使用有界缓存，账号历史中的作品可由数据库快照恢复。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createVeneraRuntime, fetchVeneraScript } from './venera-runtime.mjs';
import { createComicSearchJobs } from './comic-search-jobs.mjs';
import { createComicBrowsePages } from './comic-browse-pages.mjs';
import { createComicCategories, comicGenres } from './comic-categories.mjs';
import { comicGenreMatchKey } from './comic-shelf-genres.mjs';
import { createComicSourceChecks } from './comic-source-checks.mjs';
import { createComicSourceProbePool } from './comic-source-probe-pool.mjs';

/* 搜索缓存依赖数据库，按需加载：纯逻辑测试与脚本不连库也能跑。 */
let searchCachePromise = null;
function searchCache() {
  if (!searchCachePromise) searchCachePromise = import('./comic-search-cache.mjs').catch(() => null);
  return searchCachePromise;
}

const DATA_DIR = path.join(import.meta.dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'comic-sources.json');
const MAX_SCRIPT = 512 * 1024;
const WORK_TTL = 6 * 60 * 60 * 1000;
const MAX_WORKS = 800;
/* 仓库里混有成人内容源，导入时跳过，避免默认出现在全年龄漫画频道。 */
const BLOCKED_KEYS = new Set(['nhentai', 'ehentai', 'wnacg', 'jm', 'hitomi', 'picacg', 'mh18', 'hcomic', 'hot_manga', 'mycomic']);
/* 需要自建服务或当前网络下封面不可用的源，导入后默认停用，可在后台手动启用。 */
const DEFAULT_DISABLED = new Set(['manga_dex', 'lanraragi', 'komga', 'kavita']);

const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const now = () => Date.now();
const withTimeout = async (promise, ms, message) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
    ]);
  } finally { clearTimeout(timer); }
};

let cache = null;
let writeQueue = Promise.resolve();

async function readFile() {
  if (cache) return cache;
  try {
    const data = JSON.parse(await fs.readFile(FILE, 'utf8'));
    cache = Array.isArray(data.sources) ? data.sources : [];
  } catch { cache = []; }
  return cache;
}

function persist(list, { expected } = {}) {
  const operation = writeQueue.then(async () => {
    if (expected !== undefined && hash(JSON.stringify(await readFile())) !== expected) {
      throw Object.assign(new Error('源配置已变化，请重新检测后确认'), { status: 409, statusCode: 409 });
    }
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ version: 1, sources: list }, null, 2), 'utf8');
    await fs.rename(tmp, FILE);
    /* 先算「被移除或停用」的源：它们的作品不能继续留在首页货架上。 */
    const previous = Array.isArray(cache) ? cache : [];
    const removed = previous.filter(source => {
      const next = list.find(item => item.id === source.id);
      return !next || (next.enabled === false && source.enabled !== false);
    }).map(source => source.id);
    cache = list;
    browsePages.clear();
    searchJobs.clear();
    categories.clear();
    try { sourceCooldowns.clear(); } catch {}
    /* 源集合变了，按旧源搜出来的结果缓存一起作废；清缓存失败不影响源配置保存。 */
    try {
      const searchCacheModule = await searchCache();
      if (searchCacheModule) await searchCacheModule.clearComicSearchCache();
    } catch (error) { console.error('[comic-search] 清缓存失败:', error?.code || error?.message); }
    if (removed.length) {
      try { await shelfInvalidation?.(removed); }
      catch (error) { console.error('[comic-shelf] 移除停用源作品失败:', error?.code || error?.message); }
    }
  });
  writeQueue = operation.catch(error => { console.error('[comic-sources] 保存失败:', error.message); });
  return operation;
}

const publicSource = source => ({ id: source.id, name: source.name, key: source.key, version: source.version, enabled: source.enabled !== false });

export async function listComicSources({ enabledOnly = false } = {}) {
  const list = await readFile();
  return list.filter(source => !enabledOnly || source.enabled !== false).map(publicSource);
}

export async function getComicSource(id) {
  const list = await readFile();
  return list.find(source => source.id === id) || null;
}

export async function importComicSource({ name, script, scriptUrl, enabled = true }) {
  let code = String(script || '').trim();
  if (!code && scriptUrl) code = await fetchVeneraScript(String(scriptUrl));
  if (!code) throw new Error('请粘贴源脚本或填写脚本地址');
  if (/^\s*\[/.test(code)) throw new Error('这是源仓库列表，请使用「导入仓库」');
  if (code.length > MAX_SCRIPT) throw new Error('源脚本不能超过 512KB');
  const preview = await createVeneraRuntime({ id: 'import-' + crypto.randomUUID(), name: '', config: { script: code } });
  const key = preview.key || hash(code).slice(0, 12);
  if (BLOCKED_KEYS.has(String(key).toLowerCase())) throw new Error('该源属于成人内容，已拒绝导入');
  const id = 'src-' + hash(key).slice(0, 12);
  const list = await readFile();
  const existing = list.find(source => source.id === id);
  const record = {
    id,
    name: String(name || preview.name || key).trim().slice(0, 60),
    key,
    version: preview.version || '',
    script: code,
    enabled: enabled !== false,
    createdAt: existing?.createdAt || now(),
    updatedAt: now(),
  };
  await persist(existing ? list.map(source => source.id === id ? record : source) : [...list, record]);
  return publicSource(record);
}

export async function importComicRepo(indexUrl) {
  const text = await fetchVeneraScript(indexUrl);
  let list;
  try { list = JSON.parse(text); } catch { throw new Error('源仓库不是有效的 JSON 列表'); }
  if (!Array.isArray(list) || !list.length) throw new Error('源仓库为空或格式不正确');
  const base = new URL(indexUrl);
  const current = await readFile();
  const map = new Map(current.map(source => [source.id, source]));
  const imported = [], errors = [], skipped = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < Math.min(list.length, 60)) {
      const entry = list[cursor++];
      if (!entry || typeof entry !== 'object') continue;
      try {
        const key = String(entry.key || '').trim();
        if (!key) throw new Error('缺少 key');
        if (BLOCKED_KEYS.has(key.toLowerCase())) { skipped.push({ key, name: String(entry.name || key) }); continue; }
        const sourceUrl = entry.url ? String(entry.url) : new URL(String(entry.fileName || ''), base).toString();
        const script = await fetchVeneraScript(sourceUrl);
        const id = 'src-' + hash(key).slice(0, 12);
        const existing = map.get(id);
        const record = {
          id,
          name: String(entry.name || key).trim().slice(0, 60),
          key,
          version: String(entry.version || ''),
          script,
          enabled: DEFAULT_DISABLED.has(key) ? false : existing ? existing.enabled !== false : true,
          createdAt: existing?.createdAt || now(),
          updatedAt: now(),
        };
        map.set(id, record);
        imported.push(publicSource(record));
      } catch (error) {
        errors.push((entry.name || entry.key || '条目') + '：' + (error?.message || '下载失败'));
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  for (const [id, source] of map) if (BLOCKED_KEYS.has(String(source.key || '').toLowerCase())) map.delete(id);
  await persist([...map.values()]);
  return { sources: imported, errors, skipped };
}

export async function setComicSourcesEnabled(ids, enabled) {
  const invalid = message => Object.assign(new Error(message), { status: 400, statusCode: 400 });
  if (typeof enabled !== 'boolean') throw invalid('enabled 必须为布尔值');
  if (!Array.isArray(ids) || !ids.length || Array.from(ids).some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) throw invalid('请选择非空且不重复的来源 ID 数组');
  const selected = new Set(ids);
  const list = await readFile();
  if ([...selected].some(id => !list.some(source => source.id === id))) throw invalid('所选来源不存在');
  const expected = hash(JSON.stringify(list));
  const changed = [];
  const next = list.map(source => {
    if (!selected.has(source.id) || (source.enabled !== false) === enabled) return source;
    changed.push(source.id);
    return { ...source, enabled, updatedAt: now() };
  });
  if (changed.length) await persist(next, { expected });
  return { items: next.map(publicSource), changed };
}

export async function setComicSourceEnabled(id, enabled) {
  if (!await getComicSource(id)) return null;
  const result = await setComicSourcesEnabled([id], enabled);
  return result.items.find(source => source.id === id);
}

export async function deleteComicSource(id) {
  const list = await readFile();
  await persist(list.filter(source => source.id !== id));
  for (const [workId, work] of works) if (work.sourceId === id) works.delete(workId);
  for (const [entryId, entry] of entries) if (entry.sourceId === id) entries.delete(entryId);
  return true;
}

const probePool = createComicSourceProbePool();
const probeSource = source => probePool.run(source);
const sourceChecks = createComicSourceChecks({
  listSources: async () => (await readFile()).map(source => ({ ...source })),
  runSource: probeSource,
  concurrency: probePool.concurrency,
  managedTimeout: true,
  saveSources: persist,
});

export function startComicSourceCheck() { return sourceChecks.start(); }
export function getComicSourceCheck(id) { return sourceChecks.get(id); }
export function applyComicSourceCheck(id, action, ids) { return ids === undefined ? sourceChecks.apply(id, action) : sourceChecks.apply(id, action, ids); }

export async function testComicSource(id) {
  const source = await getComicSource(id);
  if (!source) throw new Error('来源不存在');
  const result = await probeSource(source);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

/* ---------- 进程内虚拟作品与来源条目 ---------- */

const works = new Map();
const entries = new Map();
let persistence = null;
let shelfRestore = null;
let searchRestore = null;
let shelfInvalidation = null;
export function configureVirtualPersistence(database) { persistence = database; }
/* 首页货架快照在数据库里另存一份，进程重启后由 comic-shelves 提供兜底恢复。 */
export function configureShelfRestore(loader) { shelfRestore = typeof loader === 'function' ? loader : null; }
/* 搜索结果缓存同样存了作品快照，排序靠后但覆盖「搜过但没进首页货架」的作品。 */
export function configureSearchRestore(loader) { searchRestore = typeof loader === 'function' ? loader : null; }
/* 源被停用/删除时，通知货架把该源的作品从当前批次里移除，不必等下一次抓取。 */
export function configureShelfInvalidation(handler) { shelfInvalidation = typeof handler === 'function' ? handler : null; }
async function restoreVirtualWork(workId) {
  let snapshot = null;
  if (persistence) {
    const row = await persistence.prepare('SELECT snapshot FROM reading_virtual_works WHERE work_id=?').get(workId);
    if (row) snapshot = row.snapshot;
  }
  if (!snapshot && shelfRestore) {
    try { snapshot = await shelfRestore(workId); } catch { snapshot = null; }
  }
  if (!snapshot && searchRestore) {
    try { snapshot = await searchRestore(workId); } catch { snapshot = null; }
  }
  if (!snapshot?.work) return null;
  const record = { ...snapshot, expires: now() + WORK_TTL };
  works.set(workId, record);
  entries.set(record.entryId, { ...record, title: record.work.title, author: record.work.author || '' });
  return record;
}
/* 货架快照写入前取一份可序列化的作品记录（去掉进程内过期时间）。 */
export function exportVirtualRecord(workId) {
  const record = works.get(workId);
  if (!record?.work) return null;
  const { expires, ...rest } = record;
  return structuredClone(rest);
}

export async function persistVirtualWork(workId) {
  const record = works.get(workId);
  if (persistence && record) await persistence.prepare('INSERT INTO reading_virtual_works(work_id,snapshot) VALUES(?,?::jsonb) ON CONFLICT(work_id) DO UPDATE SET snapshot=excluded.snapshot').run(workId, JSON.stringify(record));
}
const categories = createComicCategories({
  listSources: readFile,
  loadCategories: record => withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
    return runtime.categories();
  })(), 5000, '读取分类超时'),
});
/* 「全部作品」用的分类名：不同源写法不同，按优先级挑一个。 */
const ALL_CATEGORY_RE = /^(?:全部|所有|全部漫画|全部漫畫|所有漫画|所有漫畫|全部作品|所有作品|all|all comics)$/i;
export const ALL_CATEGORY_SCOPE = '__all__';
const pickAllCategory = list => (Array.isArray(list) ? list : [])
  .find(category => ALL_CATEGORY_RE.test(String(category?.name || '').trim())) || null;
/* 解析成功的「全部」分类名缓存一段时间：分类接口偶发超时不该让「全部作品」退化成推荐。 */
const allCategoryCache = new Map();
const ALL_CATEGORY_CACHE_TTL = 10 * 60 * 1000;
export async function resolveSourceAllCategory(sourceId) {
  const hit = allCategoryCache.get(sourceId);
  if (hit && Date.now() - hit.at < ALL_CATEGORY_CACHE_TTL) return hit.name;
  const { rawBySource } = await categories.getFor([sourceId], { wait: 5000 });
  const name = pickAllCategory(rawBySource?.[sourceId] || [])?.name || '';
  if (name) allCategoryCache.set(sourceId, { at: Date.now(), name });
  return name;
}
export async function listComicCategories() {
  /* 下拉不必等满全部源：先给已读到的，剩下的在后台继续读。 */
  const { items, errors } = await categories.get({ wait: 4000 });
  return { items, errors };
}
/* 首页货架按「源 × 题材」抓取，需要每个源自己的分类原名：合并后的题材并集拿不到，
   同一个题材在不同源里可能写作「爱情 / 愛情」。 */
export async function listComicCategoryGroups() {
  const { items, bySource, rawBySource, errors } = await categories.get();
  return { items, bySource, rawBySource, errors };
}
/* 失败源冷却，避免每个题材页都重复等同一个源的超时。 */
const sourceCooldowns = new Map();
const browsePages = createComicBrowsePages({
  /* 浏览会话保留 30 分钟：期间刷新页面直接复用已加载的页，不再重抓源。 */
  ttl: 30 * 60 * 1000,
  listSources: async ({ genre = '', sourceId = '', genreMap = null } = {}) => {
    const list = (await readFile()).filter(source => source.enabled !== false);
    if (!genre) return list;
    /* 只等目标源自己的分类：原来无论看谁都先把全部源的分类抓一遍，首屏被拖到好几秒。 */
    const ids = sourceId ? [sourceId] : list.map(source => source.id);
    const { rawBySource, ready } = await categories.getFor(ids, { wait: sourceId ? 1500 : 500 });
    /* 选源看「全部作品」时用该源的「全部」分类；没有这类分类的源不参与。 */
    if (genre === ALL_CATEGORY_SCOPE) {
      const loaded = new Set(ready);
      const picked = list.map(source => {
        const category = pickAllCategory(rawBySource?.[source.id] || []);
        if (category) return { ...source, category: [category] };
        /* 分类还没读到的源先按推荐参与，别为了等它把首屏卡住；确认没有「全部」分类的才排除。 */
        return loaded.has(source.id) ? null : { ...source };
      }).filter(Boolean);
      /* 单个源确实没有「全部」分类时退回它的推荐页，别给一页空白。 */
      if (picked.length || !sourceId) return picked;
      const source = list.find(item => item.id === sourceId);
      return source ? [{ ...source }] : [];
    }
    /* 题材匹配：优先用数据库货架的「题材→源内分类名」映射（每周构建已归并繁简变体），
       再按归一键兜底，覆盖「#爱情」这类写法和入库后新增的源分类。
       首页货架「查看全部」与筛选面板选题材由此打开同一份跨源内容。 */
    const wanted = comicGenreMatchKey(genre);
    if (!wanted) return [];
    const mappedNames = new Map();
    for (const [id, names] of Object.entries(genreMap?.sources || {})) {
      if (sourceId && id !== sourceId) continue;
      if (Array.isArray(names)) mappedNames.set(id, new Set(names));
    }
    return list.map(source => {
      const raw = rawBySource[source.id] || [];
      const names = mappedNames.get(source.id);
      const category = raw.filter(item =>
        (names?.has(item.name)) || comicGenreMatchKey(item.name) === wanted);
      return category.length ? { ...source, category } : null;
    }).filter(Boolean);
  },
  runSource: async (record, options) => {
    /* 刚失败过的源直接跳过几分钟：否则每个题材页都要陪它等满超时。 */
    const cooldown = sourceCooldowns.get(record.id) || 0;
    if (cooldown > Date.now()) throw new Error('源暂时不可用，稍后重试');
    try {
      return await withTimeout((async () => {
        const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
        return options.genre ? runtime.category(record.category, options) : runtime.explore(options);
      })(), 5000, '读取推荐超时');
    } catch (error) {
      sourceCooldowns.set(record.id, Date.now() + 3 * 60 * 1000);
      throw error;
    }
  },
  makeWork: makeVirtualWork,
});

function prune() {
  const deadline = now();
  for (const [id, value] of works) if (value.expires < deadline || works.size > MAX_WORKS) works.delete(id);
  for (const [id, value] of entries) if (value.expires < deadline || entries.size > MAX_WORKS) entries.delete(id);
}

function makeVirtualWork(source, comic) {
  const comicId = String(comic.id || '');
  if (!comicId) return null;
  const suffix = hash(source.id + '\n' + comicId).slice(0, 20);
  const workId = 'vw-' + suffix;
  const entryId = 've-' + suffix;
  const previous = works.get(workId);
  const author = String(comic.subtitle || comic.subTitle || comic.author || '').trim();
  const title = String(comic.title || '').trim() || comicId;
  const work = {
    id: workId,
    title,
    originalTitle: title,
    channel: 'comic',
    type: 'comic',
    year: 0,
    poster: String(comic.cover || '') || 'assets/reading-cover.svg',
    backdrop: '',
    director: author,
    author,
    genres: comicGenres(comic),
    countries: [],
    language: '',
    runtime: 0,
    summary: String(comic.description || ''),
    source: 'Venera / ' + source.name,
    sourceId: source.id,
    sourceName: source.name,
    sourceUrl: '',
    order: 0,
  };
  const expires = now() + WORK_TTL;
  if (previous?.enriched) Object.assign(work, previous.work);
  work.genres = [...new Set([...(previous?.work.genres || []), ...comicGenres(comic)])];
  work.recovery = { sourceId: source.id, comicId };
  works.set(workId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, work, enriched: previous?.enriched || false, expires });
  entries.set(entryId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, title, author, expires });
  prune();
  return work;
}

/* 搜索超时记忆：超时过的源在 10 分钟内用短超时快速失败，
   否则每搜一个新词都要陪它等满整段超时（实测漫画柜、拷贝漫画(多账号) 会一直卡到超时）。 */
const searchTimeouts = new Map();
const SEARCH_TIMEOUT = 5000;
const SEARCH_SLOW_TIMEOUT = 2000;
const SEARCH_TIMEOUT_COOLDOWN = 10 * 60 * 1000;

const searchJobs = createComicSearchJobs({
  /* 进程内结果保留 15 分钟；跨重启的长期缓存由 comic-search-cache 落库负责。 */
  ttl: 15 * 60 * 1000,
  runSource: async ({ record, query, genre = '' }) => {
    const slowUntil = searchTimeouts.get(record.id) || 0;
    const limit = slowUntil > Date.now() ? SEARCH_SLOW_TIMEOUT : SEARCH_TIMEOUT;
    let result;
    try {
      result = await withTimeout((async () => {
        const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
        return runtime.search(query, { genre });
      })(), limit, '搜索超时');
    } catch (error) {
      if (/超时/.test(error?.message || '')) searchTimeouts.set(record.id, Date.now() + SEARCH_TIMEOUT_COOLDOWN);
      throw error;
    }
    searchTimeouts.delete(record.id);
    return result.comics.slice(0, 20).map(comic => makeVirtualWork(record, comic)).filter(Boolean);
  },
  /* 全部源结束后把结果落到数据库，跨重启/跨浏览器同词直接命中。 */
  onSettled: (snapshot, key) => {
    if (!snapshot.items.length) return;
    const records = snapshot.items.map(work => exportVirtualRecord(work.id)).filter(Boolean);
    if (!records.length) return;
    let query = '', source = '', genre = '';
    try { [query, source, genre] = JSON.parse(key); } catch { return; }
    void (async () => {
      const cache = await searchCache();
      if (!cache) return;
      await cache.writeComicSearchCache(cache.searchCacheKey(query, source, genre), {
        query, source, genre, items: snapshot.items, records,
        errors: snapshot.errors, total: snapshot.total,
      });
    })().catch(error => console.error('[comic-search] 写缓存失败:', error?.code || error?.message));
  },
});

export async function searchComicSources(query, sourceId = '', { progressive = false, genre = '' } = {}) {
  const text = String(query || '').trim().slice(0, 100);
  if (!text) return { items: [], errors: [], pending: false, completed: 0, total: 0 };
  const warnings = genre ? ['分类搜索优先使用源原生题材选项；否则仅保留搜索列表明确标有该题材的作品，未预取详情，结果可能不完整。'] : [];
  /* 24 小时内的同词结果直接读库：不碰任何源，也不占搜索任务名额。 */
  const cacheModule = await searchCache();
  const cacheKey = cacheModule?.searchCacheKey(text, sourceId, genre);
  try {
    const cached = cacheKey ? await cacheModule.readComicSearchCache(cacheKey) : null;
    if (cached) {
      const total = cached.total || cached.items.length;
      /* 缓存命中的结果已经完整，不再回放当时的源故障提示。 */
      return { ...cached, errors: [], cached: true, pending: false, completed: total, total, warnings };
    }
  } catch (error) {
    console.error('[comic-search] 读取缓存失败:', error?.code || error?.message);
  }
  await readFile();
  const sources = cache.filter(source => source.enabled !== false && (!sourceId || source.id === sourceId))
    .map(source => ({ name: source.name, record: { ...source }, query: text, genre }));
  const result = await searchJobs.search(JSON.stringify([text, sourceId, genre]), sources, { progressive });
  return { ...result, warnings };
}

export async function browseComicSources(sourceId = '', { cursor = null, pageSize = 24, progressive = false, genre = '', fresh = false, genreMap = null } = {}) {
  const result = await browsePages.browse(sourceId, { cursor, pageSize, progressive, genre, fresh, genreMap });
  /* 分类错误只是提示信息，不能为了凑齐它再等一轮全站分类（首包会被拖慢好几秒）。 */
  return genre ? { ...result, errors: [...result.errors, ...(await categories.get({ wait: 150 })).errors] } : result;
}

/* 货架构建专用：直接向「一个源的单个分类」取一页，不走浏览会话，也不受失败冷却影响。
   构建时按源计失败次数，偶发超时只丢这一页，不会把一个源的全部题材一起判死。 */
export async function fetchSourceGenreWorks(sourceId, categoryName, { limit = 12, timeout = 20000 } = {}) {
  const source = (await readFile()).find(record => record.id === sourceId && record.enabled !== false);
  if (!source) throw new Error('漫画源已停用或不存在');
  const { rawBySource } = await categories.get();
  const category = (rawBySource?.[sourceId] || []).find(item => String(item?.name || '').trim() === categoryName);
  if (!category) throw new Error('该源没有这个分类');
  const comics = await withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
    const result = await runtime.category(category, { cursor: null, genre: categoryName });
    return Array.isArray(result?.comics) ? result.comics : [];
  })(), timeout, '读取分类超时');
  return comics.slice(0, limit).map(comic => makeVirtualWork(source, comic)).filter(Boolean);
}

export function isVirtualWork(id) { return String(id || '').startsWith('vw-'); }
export function isVirtualEntry(id) { return String(id || '').startsWith('ve-'); }

export async function getVirtualWork(id) {
  const cached = works.get(id);
  const record = cached?.expires >= now() ? cached : await restoreVirtualWork(id);
  if (!record) return null;
  if (!record.enriched) {
    record.enriched = true;
    try {
      const source = await getComicSource(record.sourceId);
      if (source) {
        const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
        const info = await runtime.loadInfo(record.comicId);
        if (info) {
          /* 这一次详情已经带回了完整目录，顺手存进目录缓存：打开详情时读取目录不必再打一遍源站。 */
          runtime.primeChapters?.(record.comicId, info);
          if (info.title) record.work.title = String(info.title);
          if (info.cover) record.work.poster = String(info.cover);
          if (info.description) record.work.summary = String(info.description);
          record.work.genres = [...new Set([...record.work.genres, ...comicGenres(info)])];
          const author = info.tags?.author?.[0] || info.tags?.artists?.[0] || '';
          if (author) { record.work.director = String(author); record.work.author = String(author); }
        }
      }
    } catch {}
  }
  return { ...record.work, recovery: { sourceId: record.sourceId, comicId: record.comicId } };
}

/* Restore only the exact source/work pair represented by the original ID. */
export async function restoreVirtualIdentity(workId, identity) {
  const sourceId = typeof identity?.sourceId === 'string' ? identity.sourceId : '';
  const comicId = typeof identity?.comicId === 'string' ? identity.comicId : '';
  if (!sourceId || !comicId || sourceId.length > 200 || comicId.length > 2000 ||
      'vw-' + hash(sourceId + '\n' + comicId).slice(0, 20) !== workId) return null;
  const source = await getComicSource(sourceId);
  if (!source || source.enabled === false) return null;
  const existing = works.get(workId);
  if (!existing || existing.expires < now()) makeVirtualWork(source, { id: comicId });
  return getVirtualWork(workId);
}

export async function getVirtualSources(workId) {
  const cached = works.get(workId);
  const record = cached?.expires >= now() ? cached : await restoreVirtualWork(workId);
  if (!record) return [];
  return [{
    id: record.entryId,
    sourceId: record.sourceId,
    sourceName: record.sourceName,
    engine: 'venera',
    enabled: true,
    title: record.work.title,
    author: record.work.author,
    summary: record.work.summary,
    cover: record.work.poster,
    externalUrl: '',
    updatedAt: record.expires - WORK_TTL,
  }];
}

async function entryContext(entryId) {
  let record = entries.get(entryId);
  if (!record || record.expires < now()) {
    const restored = await restoreVirtualWork('vw-' + entryId.slice(3));
    record = restored ? entries.get(entryId) : null;
  }
  if (!record) return null;
  const source = await getComicSource(record.sourceId);
  if (!source || source.enabled === false) return null;
  return { record, source };
}

export async function getVirtualChapters(entryId) {
  const context = await entryContext(entryId);
  if (!context) return null;
  const { record, source } = context;
  const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
  const chapters = await runtime.loadChapters(record.comicId);
  const rows = chapters.map((chapter, index) => ({
    id: chapter.id,
    title: chapter.title,
    number: Number(String(chapter.title).match(/\d+(?:\.\d+)?/)?.[0] || 0),
    order: index,
  }));
  /* 少数源按「最新话在前」返回目录：统一成第 1 话在前，
     详情预览默认打开第一话、阅读器「下一话」也才会往后续走。 */
  const numbered = rows.filter(row => row.number > 0);
  if (numbered.length > 3) {
    let down = 0, up = 0;
    for (let i = 1; i < numbered.length; i++) {
      if (numbered[i].number < numbered[i - 1].number) down++;
      else if (numbered[i].number > numbered[i - 1].number) up++;
    }
    if (down > up) { rows.reverse(); rows.forEach((row, index) => { row.order = index; }); }
  }
  return rows;
}

export async function getVirtualPages(entryId, chapterId) {
  const context = await entryContext(entryId);
  if (!context) return null;
  const { record, source } = context;
  const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
  const pages = await runtime.loadImages(record.comicId, chapterId);
  return { type: 'images', pages };
}

export async function getVirtualEntrySource(entryId) {
  const context = await entryContext(entryId);
  if (!context) return null;
  return {
    source: context.source,
    workId: context.record.workId,
    entry: { externalId: context.record.comicId, title: context.record.title, author: context.record.author },
  };
}
