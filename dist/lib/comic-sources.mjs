/* 源驱动的漫画目录：源配置存本地 JSON，不写数据库。
   搜索/详情/目录/图片全部按需向 Venera 兼容源请求，
   作品与来源条目只存在于进程内缓存，重启后重新搜索即可。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createVeneraRuntime, fetchVeneraScript } from './venera-runtime.mjs';
import { createComicSearchJobs } from './comic-search-jobs.mjs';
import { createComicBrowsePages } from './comic-browse-pages.mjs';
import { createComicCategories, comicGenres } from './comic-categories.mjs';
import { createComicSourceChecks, probeComicSource } from './comic-source-checks.mjs';

const DATA_DIR = path.join(import.meta.dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'comic-sources.json');
const MAX_SCRIPT = 512 * 1024;
const WORK_TTL = 6 * 60 * 60 * 1000;
const MAX_WORKS = 3000;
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
    cache = list;
    browsePages.clear();
    searchJobs.clear();
    categories.clear();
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

export async function setComicSourceEnabled(id, enabled) {
  const list = await readFile();
  const source = list.find(item => item.id === id);
  if (!source) return null;
  const updated = { ...source, enabled: !!enabled, updatedAt: now() };
  await persist(list.map(item => item.id === id ? updated : item));
  return publicSource(updated);
}

export async function deleteComicSource(id) {
  const list = await readFile();
  await persist(list.filter(source => source.id !== id));
  for (const [workId, work] of works) if (work.sourceId === id) works.delete(workId);
  for (const [entryId, entry] of entries) if (entry.sourceId === id) entries.delete(entryId);
  return true;
}

const probeSource = source => probeComicSource(source, {
  createRuntime: record => createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } }),
});
const sourceChecks = createComicSourceChecks({
  listSources: async () => (await readFile()).map(source => ({ ...source })),
  runSource: probeSource,
  saveSources: persist,
});

export function startComicSourceCheck() { return sourceChecks.start(); }
export function getComicSourceCheck(id) { return sourceChecks.get(id); }
export function applyComicSourceCheck(id, action) { return sourceChecks.apply(id, action); }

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
const states = new Map();
const categories = createComicCategories({
  listSources: readFile,
  loadCategories: record => withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
    return runtime.categories();
  })(), 9000, '读取分类超时'),
});
export async function listComicCategories() {
  const { items, errors } = await categories.get();
  return { items, errors };
}
const browsePages = createComicBrowsePages({
  listSources: async ({ genre = '' } = {}) => {
    const bySource = genre ? (await categories.get()).bySource : null;
    return (await readFile()).filter(source => !genre || bySource[source.id]?.some(category => category.name === genre))
      .map(source => ({ ...source, ...(genre ? { category: bySource[source.id].filter(category => category.name === genre) } : {}) }));
  },
  runSource: (record, options) => withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
    return options.genre ? runtime.category(record.category, options) : runtime.explore(options);
  })(), 9000, '读取推荐超时'),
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
    sourceName: source.name,
    sourceUrl: '',
    order: 0,
  };
  const expires = now() + WORK_TTL;
  if (previous?.enriched) Object.assign(work, previous.work);
  work.genres = [...new Set([...(previous?.work.genres || []), ...comicGenres(comic)])];
  works.set(workId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, work, enriched: previous?.enriched || false, expires });
  entries.set(entryId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, title, author, expires });
  prune();
  return work;
}

const searchJobs = createComicSearchJobs({
  runSource: async ({ record, query, genre = '' }) => {
    const result = await withTimeout((async () => {
      const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
      return runtime.search(query, { genre });
    })(), 15000, '搜索超时');
    return result.comics.slice(0, 20).map(comic => makeVirtualWork(record, comic)).filter(Boolean);
  },
});

export async function searchComicSources(query, sourceId = '', { progressive = false, genre = '' } = {}) {
  const text = String(query || '').trim().slice(0, 100);
  if (!text) return { items: [], errors: [], pending: false, completed: 0, total: 0 };
  await readFile();
  const sources = cache.filter(source => source.enabled !== false && (!sourceId || source.id === sourceId))
    .map(source => ({ name: source.name, record: { ...source }, query: text, genre }));
  const result = await searchJobs.search(JSON.stringify([text, sourceId, genre]), sources, { progressive });
  return { ...result, warnings: genre ? ['分类搜索优先使用源原生题材选项；否则仅保留搜索列表明确标有该题材的作品，未预取详情，结果可能不完整。'] : [] };
}

export async function browseComicSources(sourceId = '', { cursor = null, pageSize = 24, progressive = false, genre = '' } = {}) {
  const result = await browsePages.browse(sourceId, { cursor, pageSize, progressive, genre });
  return genre ? { ...result, errors: [...result.errors, ...(await categories.get()).errors] } : result;
}

export function isVirtualWork(id) { return String(id || '').startsWith('vw-'); }
export function isVirtualEntry(id) { return String(id || '').startsWith('ve-'); }

export async function getVirtualWork(id) {
  const record = works.get(id);
  if (!record || record.expires < now()) return null;
  if (!record.enriched) {
    record.enriched = true;
    try {
      const source = await getComicSource(record.sourceId);
      if (source) {
        const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
        const info = await runtime.loadInfo(record.comicId);
        if (info) {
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
  return record.work;
}

export async function getVirtualSources(workId) {
  const record = works.get(workId);
  if (!record || record.expires < now()) return [];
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
  const record = entries.get(entryId);
  if (!record || record.expires < now()) return null;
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
  return chapters.map((chapter, index) => ({
    id: chapter.id,
    title: chapter.title,
    number: Number(String(chapter.title).match(/\d+(?:\.\d+)?/)?.[0] || 0),
    order: index,
  }));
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

export function getVirtualState(userId, workId) {
  return states.get((userId || 'guest') + ':' + workId) || null;
}

export function saveVirtualState(userId, workId, patch) {
  const key = (userId || 'guest') + ':' + workId;
  const current = states.get(key) || { favorite: false, entryId: null, chapterId: null, chapterTitle: '', chapterIndex: 0, position: 0, page: 0, revision: 0, updatedAt: 0 };
  const next = {
    ...current,
    ...patch,
    favorite: patch.favorite !== undefined ? !!patch.favorite : !!current.favorite,
    revision: Number(current.revision || 0) + 1,
    updatedAt: now(),
  };
  states.set(key, next);
  if (states.size > 5000) states.delete(states.keys().next().value);
  return next;
}
