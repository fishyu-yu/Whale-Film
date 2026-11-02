/** Source-driven comic catalog. Source configs live in a local JSON file; works and entries are
 *  bounded in-process caches backed by `reading_virtual_works` snapshots. */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { env } from '../../config.js';
import { db } from '../../db/index.js';
import { createVeneraRuntime, fetchVeneraScript } from './venera-runtime.mjs';
import { createComicSearchJobs } from './comic-search-jobs.mjs';
import { createComicBrowsePages } from './comic-browse-pages.mjs';
import { createComicCategories, comicGenres } from './comic-categories.mjs';
import { comicGenreMatchKey } from './comic-shelf-genres.mjs';
import { createComicSourceChecks } from './comic-source-checks.mjs';
import { createComicSourceProbePool } from './comic-source-probe-pool.mjs';

export interface ComicSourceRecord {
  id: string;
  name: string;
  key: string;
  version: string;
  script: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PublicComicSource {
  id: string;
  name: string;
  key: string;
  version: string;
  enabled: boolean;
}

export interface VirtualWork {
  id: string;
  title: string;
  originalTitle: string;
  channel: 'comic';
  type: 'comic';
  year: number;
  poster: string;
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
  recovery?: { sourceId: string; comicId: string };
  sourceCount?: number;
  [extra: string]: unknown;
}

interface WorkRecord {
  workId: string;
  entryId: string;
  sourceId: string;
  sourceName: string;
  comicId: string;
  work: VirtualWork;
  enriched: boolean;
  expires: number;
}

interface EntryRecord {
  workId: string;
  entryId: string;
  sourceId: string;
  sourceName: string;
  comicId: string;
  title: string;
  author: string;
  expires: number;
}

const DATA_DIR = env().YINGJI_DATA_DIR ?? fileURLToPath(new URL('../../../../../backend/data', import.meta.url));
const FILE = path.join(DATA_DIR, 'comic-sources.json');
const MAX_SCRIPT = 512 * 1024;
const WORK_TTL = 6 * 60 * 60 * 1000;
const MAX_WORKS = 800;
const BLOCKED_KEYS = new Set(['nhentai', 'ehentai', 'wnacg', 'jm', 'hitomi', 'picacg', 'mh18', 'hcomic', 'hot_manga', 'mycomic']);
const DEFAULT_DISABLED = new Set(['manga_dex', 'lanraragi', 'komga', 'kavita']);

const hash = (value: string): string => crypto.createHash('sha256').update(String(value)).digest('hex');
const now = (): number => Date.now();

const withTimeout = async <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
};

let cache: ComicSourceRecord[] | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();

async function readFile(): Promise<ComicSourceRecord[]> {
  if (cache) return cache;
  try {
    const data = JSON.parse(await fs.readFile(FILE, 'utf8')) as { sources?: ComicSourceRecord[] } | ComicSourceRecord[];
    cache = Array.isArray(data) ? data : Array.isArray(data.sources) ? data.sources : [];
  } catch { cache = []; }
  return cache;
}

type ShelfInvalidation = (ids: string[]) => Promise<void> | void;
let shelfInvalidation: ShelfInvalidation | null = null;
let shelfRestore: ((workId: string) => Promise<Record<string, unknown> | null>) | null = null;
let searchRestore: ((workId: string) => Promise<Record<string, unknown> | null>) | null = null;

export function configureShelfRestore(loader: typeof shelfRestore): void { shelfRestore = loader; }
export function configureSearchRestore(loader: typeof searchRestore): void { searchRestore = loader; }
export function configureShelfInvalidation(handler: (ids: string[]) => Promise<unknown> | unknown): void {
  shelfInvalidation = handler as ShelfInvalidation;
}

function persist(list: ComicSourceRecord[], { expected }: { expected?: string } = {}): Promise<unknown> {
  const operation = writeQueue.then(async () => {
    if (expected !== undefined && hash(JSON.stringify(await readFile())) !== expected) {
      throw Object.assign(new Error('源配置已变化，请重新检测后确认'), { status: 409 });
    }
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify({ version: 1, sources: list }, null, 2), 'utf8');
    await fs.rename(tmp, FILE);
    const previous = Array.isArray(cache) ? cache : [];
    const removed = previous
      .filter(source => {
        const next = list.find(item => item.id === source.id);
        return !next || (next.enabled === false && source.enabled !== false);
      })
      .map(source => source.id);
    cache = list;
    browsePages.clear();
    searchJobs.clear();
    categories.clear();
    sourceCooldowns.clear();
    await clearComicSearchCache().catch(() => {});
    if (removed.length) {
      try { await shelfInvalidation?.(removed); }
      catch (error) { console.error('[comic-shelf] 移除停用源作品失败:', (error as Error).message); }
    }
  });
  writeQueue = operation.catch(error => { console.error('[comic-sources] 保存失败:', (error as Error).message); });
  return operation;
}

const publicSource = (source: ComicSourceRecord): PublicComicSource => ({
  id: source.id, name: source.name, key: source.key, version: source.version, enabled: source.enabled !== false,
});

export async function listComicSources({ enabledOnly = false } = {}): Promise<PublicComicSource[]> {
  const list = await readFile();
  return list.filter(source => !enabledOnly || source.enabled !== false).map(publicSource);
}

export async function getComicSource(id: string): Promise<ComicSourceRecord | null> {
  const list = await readFile();
  return list.find(source => source.id === id) ?? null;
}

export async function importComicSource({ name, script, scriptUrl, enabled = true }: { name?: string; script?: string; scriptUrl?: string; enabled?: boolean }): Promise<PublicComicSource> {
  let code = String(script ?? '').trim();
  if (!code && scriptUrl) code = await fetchVeneraScript(String(scriptUrl));
  if (!code) throw new Error('请粘贴源脚本或填写脚本地址');
  if (/^\s*\[/.test(code)) throw new Error('这是源仓库列表，请使用「导入仓库」');
  if (code.length > MAX_SCRIPT) throw new Error('源脚本不能超过 512KB');
  const preview = await createVeneraRuntime({ id: 'import-' + crypto.randomUUID(), name: '', config: { script: code } });
  const key = String(preview.key || hash(code).slice(0, 12));
  if (BLOCKED_KEYS.has(key.toLowerCase())) throw new Error('该源属于成人内容，已拒绝导入');
  const id = 'src-' + hash(key).slice(0, 12);
  const list = await readFile();
  const existing = list.find(source => source.id === id);
  const record: ComicSourceRecord = {
    id,
    name: String(name || preview.name || key).trim().slice(0, 60),
    key,
    version: String(preview.version || ''),
    script: code,
    enabled: enabled !== false,
    createdAt: existing?.createdAt ?? now(),
    updatedAt: now(),
  };
  await persist(existing ? list.map(source => (source.id === id ? record : source)) : [...list, record]);
  return publicSource(record);
}

export async function importComicRepo(indexUrl: string): Promise<{ sources: PublicComicSource[]; errors: string[]; skipped: { key: string; name: string }[] }> {
  const text = await fetchVeneraScript(indexUrl);
  let list: unknown;
  try { list = JSON.parse(text); } catch { throw new Error('源仓库不是有效的 JSON 列表'); }
  if (!Array.isArray(list) || !list.length) throw new Error('源仓库为空或格式不正确');
  const base = new URL(indexUrl);
  const current = await readFile();
  const map = new Map(current.map(source => [source.id, source]));
  const imported: PublicComicSource[] = [];
  const errors: string[] = [];
  const skipped: { key: string; name: string }[] = [];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < Math.min(list.length, 60)) {
      const entry = list[cursor++] as { key?: string; name?: string; version?: string; url?: string; fileName?: string };
      if (!entry || typeof entry !== 'object') continue;
      try {
        const key = String(entry.key ?? '').trim();
        if (!key) throw new Error('缺少 key');
        if (BLOCKED_KEYS.has(key.toLowerCase())) { skipped.push({ key, name: String(entry.name ?? key) }); continue; }
        const sourceUrl = entry.url ? String(entry.url) : new URL(String(entry.fileName ?? ''), base).toString();
        const script = await fetchVeneraScript(sourceUrl);
        const id = 'src-' + hash(key).slice(0, 12);
        const existing = map.get(id);
        const record: ComicSourceRecord = {
          id,
          name: String(entry.name ?? key).trim().slice(0, 60),
          key,
          version: String(entry.version ?? ''),
          script,
          enabled: DEFAULT_DISABLED.has(key) ? false : existing ? existing.enabled !== false : true,
          createdAt: existing?.createdAt ?? now(),
          updatedAt: now(),
        };
        map.set(id, record);
        imported.push(publicSource(record));
      } catch (error) {
        errors.push((entry.name ?? entry.key ?? '条目') + '：' + ((error as Error).message || '下载失败'));
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  for (const [id, source] of map) if (BLOCKED_KEYS.has(String(source.key ?? '').toLowerCase())) map.delete(id);
  await persist([...map.values()]);
  return { sources: imported, errors, skipped };
}

export async function setComicSourcesEnabled(ids: unknown, enabled: unknown): Promise<{ items: PublicComicSource[]; changed: string[] }> {
  const invalid = (message: string) => Object.assign(new Error(message), { status: 400 });
  if (typeof enabled !== 'boolean') throw invalid('enabled 必须为布尔值');
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) {
    throw invalid('请选择非空且不重复的来源 ID 数组');
  }
  const selected = new Set(ids as string[]);
  const list = await readFile();
  if ([...selected].some(id => !list.some(source => source.id === id))) throw invalid('所选来源不存在');
  const expected = hash(JSON.stringify(list));
  const changed: string[] = [];
  const next = list.map(source => {
    if (!selected.has(source.id) || (source.enabled !== false) === enabled) return source;
    changed.push(source.id);
    return { ...source, enabled: enabled as boolean, updatedAt: now() };
  });
  if (changed.length) await persist(next, { expected });
  return { items: next.map(publicSource), changed };
}

export async function setComicSourceEnabled(id: string, enabled: unknown): Promise<PublicComicSource | null> {
  if (!(await getComicSource(id))) return null;
  const result = await setComicSourcesEnabled([id], enabled);
  return result.items.find(source => source.id === id) ?? null;
}

export async function deleteComicSource(id: string): Promise<boolean> {
  const list = await readFile();
  await persist(list.filter(source => source.id !== id));
  for (const [workId, work] of works) if (work.sourceId === id) works.delete(workId);
  for (const [entryId, entry] of entries) if (entry.sourceId === id) entries.delete(entryId);
  return true;
}

/* ---------- probes / checks ---------- */

const probePool = createComicSourceProbePool();
const probeSource = (source: ComicSourceRecord) => probePool.run(source);
const sourceChecks = createComicSourceChecks({
  listSources: async () => (await readFile()).map(source => ({ ...source })),
  runSource: probeSource,
  concurrency: probePool.concurrency,
  managedTimeout: true,
  saveSources: persist,
});

export const startComicSourceCheck = () => sourceChecks.start();
export const getComicSourceCheck = (id: string) => sourceChecks.get(id);
export const applyComicSourceCheck = (id: string, action: string, ids?: string[]) =>
  ids === undefined ? sourceChecks.apply(id, action) : sourceChecks.apply(id, action, ids);

export async function testComicSource(id: string): Promise<unknown> {
  const source = await getComicSource(id);
  if (!source) throw new Error('来源不存在');
  const result = await probeSource(source);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

/* ---------- in-process virtual works ---------- */

const works = new Map<string, WorkRecord>();
const entries = new Map<string, EntryRecord>();

async function restoreVirtualWork(workId: string): Promise<WorkRecord | null> {
  let snapshot: Record<string, unknown> | null = null;
  try {
    const { rows } = await db().query<{ snapshot: Record<string, unknown> }>('SELECT snapshot FROM reading_virtual_works WHERE work_id=$1', [workId]);
    snapshot = rows[0]?.snapshot ?? null;
  } catch { snapshot = null; }
  if (!snapshot && shelfRestore) {
    try { snapshot = (await shelfRestore(workId)) ?? null; } catch { snapshot = null; }
  }
  if (!snapshot && searchRestore) {
    try { snapshot = (await searchRestore(workId)) ?? null; } catch { snapshot = null; }
  }
  const work = snapshot?.work as VirtualWork | undefined;
  if (!work) return null;
  const record: WorkRecord = { ...(snapshot as unknown as WorkRecord), work, expires: now() + WORK_TTL };
  works.set(workId, record);
  entries.set(record.entryId, { ...record, title: work.title, author: work.author || '' });
  return record;
}

export function exportVirtualRecord(workId: string): Record<string, unknown> | null {
  const record = works.get(workId);
  if (!record?.work) return null;
  const { expires: _expires, ...rest } = record;
  return structuredClone(rest) as Record<string, unknown>;
}

export async function persistVirtualWork(workId: string): Promise<void> {
  const record = works.get(workId);
  if (!record) return;
  await db().query(
    'INSERT INTO reading_virtual_works(work_id,snapshot) VALUES($1,$2::jsonb) ON CONFLICT(work_id) DO UPDATE SET snapshot=excluded.snapshot',
    [workId, JSON.stringify(record)],
  );
}

const categories = createComicCategories({
  listSources: readFile,
  loadCategories: (record: ComicSourceRecord) => withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
    return runtime.categories();
  })(), 5000, '读取分类超时'),
});

const ALL_CATEGORY_RE = /^(?:全部|所有|全部漫画|全部漫畫|所有漫画|所有漫畫|全部作品|所有作品|all|all comics)$/i;
export const ALL_CATEGORY_SCOPE = '__all__';
const pickAllCategory = (list: unknown[] | undefined) =>
  (Array.isArray(list) ? (list as { name?: string }[]) : []).find(category => ALL_CATEGORY_RE.test(String(category?.name ?? '').trim())) ?? null;

const allCategoryCache = new Map<string, { at: number; name: string }>();
const ALL_CATEGORY_CACHE_TTL = 10 * 60 * 1000;

export async function resolveSourceAllCategory(sourceId: string): Promise<string> {
  const hit = allCategoryCache.get(sourceId);
  if (hit && Date.now() - hit.at < ALL_CATEGORY_CACHE_TTL) return hit.name;
  const { rawBySource } = await categories.getFor([sourceId], { wait: 5000 });
  const name = pickAllCategory(rawBySource?.[sourceId])?.name ?? '';
  if (name) allCategoryCache.set(sourceId, { at: Date.now(), name });
  return name;
}

export async function listComicCategories(): Promise<{ items: unknown[]; errors: string[] }> {
  const { items, errors } = await categories.get({ wait: 4000 });
  return { items, errors };
}

export async function listComicCategoryGroups(): Promise<unknown> {
  return categories.get();
}

/* ---------- browse ---------- */

const sourceCooldowns = new Map<string, number>();
const browsePages = createComicBrowsePages({
  ttl: 30 * 60 * 1000,
  listSources: async ({ genre = '', sourceId = '', genreMap = null }: { genre?: string; sourceId?: string; genreMap?: { sources?: Record<string, string[]> } | null } = {}) => {
    const list = (await readFile()).filter(source => source.enabled !== false);
    if (!genre) return list;
    const ids = sourceId ? [sourceId] : list.map(source => source.id);
    const { rawBySource, ready } = await categories.getFor(ids, { wait: sourceId ? 1500 : 500 });
    if (genre === ALL_CATEGORY_SCOPE) {
      const loaded = new Set<string>(ready);
      const picked = list.map(source => {
        const category = pickAllCategory(rawBySource?.[source.id]);
        if (category) return { ...source, category: [category] };
        return loaded.has(source.id) ? null : { ...source };
      }).filter(Boolean) as (ComicSourceRecord & { category?: unknown[] })[];
      if (picked.length || !sourceId) return picked;
      const source = list.find(item => item.id === sourceId);
      return source ? [{ ...source }] : [];
    }
    const wanted = comicGenreMatchKey(genre);
    if (!wanted) return [];
    const mappedNames = new Map<string, Set<string>>();
    for (const [id, names] of Object.entries(genreMap?.sources ?? {})) {
      if (sourceId && id !== sourceId) continue;
      if (Array.isArray(names)) mappedNames.set(id, new Set(names));
    }
    return list.map(source => {
      const raw = rawBySource?.[source.id] ?? [];
      const names = mappedNames.get(source.id);
      const category = (raw as { name?: string }[]).filter(item => names?.has(String(item.name)) || comicGenreMatchKey(String(item.name)) === wanted);
      return category.length ? { ...source, category } : null;
    }).filter(Boolean);
  },
  runSource: async (record: ComicSourceRecord & { category?: unknown[] }, options: { genre?: string; cursor?: string | null }) => {
    const cooldown = sourceCooldowns.get(record.id) ?? 0;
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

function prune(): void {
  const deadline = now();
  for (const [id, value] of works) if (value.expires < deadline || works.size > MAX_WORKS) works.delete(id);
  for (const [id, value] of entries) if (value.expires < deadline || entries.size > MAX_WORKS) entries.delete(id);
}

function makeVirtualWork(source: ComicSourceRecord, comic: Record<string, unknown>): VirtualWork | null {
  const comicId = String(comic.id ?? '');
  if (!comicId) return null;
  const suffix = hash(source.id + '\n' + comicId).slice(0, 20);
  const workId = 'vw-' + suffix;
  const entryId = 've-' + suffix;
  const previous = works.get(workId);
  const author = String(comic.subtitle ?? comic.subTitle ?? comic.author ?? '').trim();
  const title = String(comic.title ?? '').trim() || comicId;
  const work: VirtualWork = {
    id: workId,
    title,
    originalTitle: title,
    channel: 'comic',
    type: 'comic',
    year: 0,
    poster: String(comic.cover ?? '') || 'assets/reading-cover.svg',
    backdrop: '',
    director: author,
    author,
    genres: comicGenres(comic),
    countries: [],
    language: '',
    runtime: 0,
    summary: String(comic.description ?? ''),
    source: 'Venera / ' + source.name,
    sourceId: source.id,
    sourceName: source.name,
    sourceUrl: '',
    order: 0,
  };
  const expires = now() + WORK_TTL;
  if (previous?.enriched) Object.assign(work, previous.work);
  work.genres = [...new Set([...(previous?.work.genres ?? []), ...comicGenres(comic)])];
  work.recovery = { sourceId: source.id, comicId };
  works.set(workId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, work, enriched: previous?.enriched ?? false, expires });
  entries.set(entryId, { workId, entryId, sourceId: source.id, sourceName: source.name, comicId, title, author, expires });
  prune();
  return work;
}

/* ---------- search ---------- */

const searchTimeouts = new Map<string, number>();
const SEARCH_TIMEOUT = 5000;
const SEARCH_SLOW_TIMEOUT = 2000;
const SEARCH_TIMEOUT_COOLDOWN = 10 * 60 * 1000;

const searchJobs = createComicSearchJobs({
  ttl: 15 * 60 * 1000,
  runSource: async ({ record, query, genre }: { record: ComicSourceRecord; query: string; genre?: string }) => {
    const slowUntil = searchTimeouts.get(record.id) ?? 0;
    const limit = slowUntil > Date.now() ? SEARCH_SLOW_TIMEOUT : SEARCH_TIMEOUT;
    let result;
    try {
      result = await withTimeout((async () => {
        const runtime = await createVeneraRuntime({ id: record.id, name: record.name, config: { script: record.script } });
        return runtime.search(query, { genre: genre ?? '' });
      })(), limit, '搜索超时');
    } catch (error) {
      if (/超时/.test((error as Error)?.message ?? '')) searchTimeouts.set(record.id, Date.now() + SEARCH_TIMEOUT_COOLDOWN);
      throw error;
    }
    searchTimeouts.delete(record.id);
    return result.comics.slice(0, 20).map((comic: Record<string, unknown>) => makeVirtualWork(record, comic)).filter(Boolean);
  },
  onSettled: (snapshot: { items: VirtualWork[]; errors: string[]; total: number }, key: string) => {
    if (!snapshot.items.length) return;
    const records = snapshot.items.map(work => exportVirtualRecord(work.id)).filter((r): r is Record<string, unknown> => !!r);
    if (!records.length) return;
    let query = '', source = '', genre = '';
    try { [query, source, genre] = JSON.parse(key) as [string, string, string]; } catch { return; }
    void (async () => {
      const cacheModule = await searchCache();
      if (!cacheModule) return;
      await cacheModule.writeComicSearchCache(cacheModule.searchCacheKey(query, source, genre), {
        query, source, genre, items: snapshot.items, records, errors: snapshot.errors, total: snapshot.total,
      });
    })().catch(error => console.error('[comic-search] 写缓存失败:', (error as Error).message));
  },
});

export interface ComicSearchResult {
  items: VirtualWork[];
  errors: string[];
  warnings: string[];
  pending: boolean;
  completed: number;
  total: number;
  cached?: boolean;
}

export async function searchComicSources(query: string, sourceId = '', { progressive = false, genre = '' } = {}): Promise<ComicSearchResult> {
  const text = String(query ?? '').trim().slice(0, 100);
  if (!text) return { items: [], errors: [], warnings: [], pending: false, completed: 0, total: 0 };
  const warnings = genre ? ['分类搜索优先使用源原生题材选项；否则仅保留搜索列表明确标有该题材的作品，未预取详情，结果可能不完整。'] : [];
  const cacheModule = await searchCache();
  const cacheKey = cacheModule?.searchCacheKey(text, sourceId, genre);
  try {
    const cached = cacheKey ? await cacheModule!.readComicSearchCache(cacheKey) : null;
    if (cached) {
      const total = cached.total || cached.items.length;
      return { ...(cached as unknown as ComicSearchResult), errors: [], warnings, cached: true, pending: false, completed: total, total };
    }
  } catch (error) {
    console.error('[comic-search] 读取缓存失败:', (error as Error).message);
  }
  const list = await readFile();
  const sources = list.filter(source => source.enabled !== false && (!sourceId || source.id === sourceId))
    .map(source => ({ name: source.name, record: { ...source }, query: text, genre }));
  const result = await searchJobs.search(JSON.stringify([text, sourceId, genre]), sources, { progressive });
  return { ...result, warnings };
}

export async function browseComicSources(sourceId = '', { cursor = null, pageSize = 24, progressive = false, genre = '', fresh = false, genreMap = null }: {
  cursor?: string | null; pageSize?: number; progressive?: boolean; genre?: string; fresh?: boolean; genreMap?: unknown;
} = {}): Promise<unknown> {
  const result = await browsePages.browse(sourceId, { cursor, pageSize, progressive, genre, fresh, genreMap });
  if (!genre) return result;
  const extra = await categories.get({ wait: 150 });
  return { ...(result as Record<string, unknown>), errors: [...((result as { errors?: string[] }).errors ?? []), ...extra.errors] };
}

export async function fetchSourceGenreWorks(sourceId: string, categoryName: string, { limit = 12, timeout = 20_000 } = {}): Promise<VirtualWork[]> {
  const source = (await readFile()).find(record => record.id === sourceId && record.enabled !== false);
  if (!source) throw new Error('漫画源已停用或不存在');
  const { rawBySource } = await categories.get();
  const category = (rawBySource?.[sourceId] ?? []).find(item => String((item as { name?: string })?.name ?? '').trim() === categoryName);
  if (!category) throw new Error('该源没有这个分类');
  const comics = await withTimeout((async () => {
    const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
    const result = await runtime.category(category, { cursor: null, genre: categoryName });
    return Array.isArray(result?.comics) ? result.comics : [];
  })(), timeout, '读取分类超时');
  return comics.slice(0, limit).map((comic: Record<string, unknown>) => makeVirtualWork(source, comic)).filter(Boolean) as VirtualWork[];
}

/* ---------- lookups ---------- */

export const isVirtualWork = (id: string): boolean => String(id ?? '').startsWith('vw-');
export const isVirtualEntry = (id: string): boolean => String(id ?? '').startsWith('ve-');

export async function getVirtualWork(id: string): Promise<VirtualWork | null> {
  const cached = works.get(id);
  const record = cached && cached.expires >= now() ? cached : await restoreVirtualWork(id);
  if (!record) return null;
  if (!record.enriched) {
    record.enriched = true;
    try {
      const source = await getComicSource(record.sourceId);
      if (source) {
        const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
        const info = await runtime.loadInfo(record.comicId);
        if (info) {
          runtime.primeChapters?.(record.comicId, info);
          if (info.title) record.work.title = String(info.title);
          if (info.cover) record.work.poster = String(info.cover);
          if (info.description) record.work.summary = String(info.description);
          record.work.genres = [...new Set([...record.work.genres, ...comicGenres(info)])];
          const tags = (info.tags ?? {}) as { author?: string[]; artists?: string[] };
          const author = tags.author?.[0] || tags.artists?.[0] || '';
          if (author) { record.work.director = String(author); record.work.author = String(author); }
        }
      }
    } catch { /* enrichment is best-effort */ }
  }
  return { ...record.work, recovery: { sourceId: record.sourceId, comicId: record.comicId } };
}

export async function restoreVirtualIdentity(workId: string, identity: { sourceId?: unknown; comicId?: unknown }): Promise<VirtualWork | null> {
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

export async function getVirtualSources(workId: string): Promise<unknown[]> {
  const cached = works.get(workId);
  const record = cached && cached.expires >= now() ? cached : await restoreVirtualWork(workId);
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

async function entryContext(entryId: string): Promise<{ record: EntryRecord; source: ComicSourceRecord } | null> {
  let record = entries.get(entryId);
  if (!record || record.expires < now()) {
    /* Restore from the work snapshot (DB / shelf / search cache) so a restart or a
       cold process can still open chapters for a known entry id. */
    await restoreVirtualWork('vw-' + entryId.slice(3));
    record = entries.get(entryId);
  }
  if (!record) return null;
  const source = await getComicSource(record.sourceId);
  if (!source || source.enabled === false) return null;
  return { record, source };
}

export interface VirtualChapter { id: string; title: string; number: number; order: number }

export async function getVirtualChapters(entryId: string): Promise<VirtualChapter[] | null> {
  const context = await entryContext(entryId);
  if (!context) return null;
  const { record, source } = context;
  const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
  const chapters = await runtime.loadChapters(record.comicId);
  const rows: VirtualChapter[] = chapters.map((chapter: { id: string; title: string }, index: number) => ({
    id: chapter.id,
    title: chapter.title,
    number: Number(String(chapter.title).match(/\d+(?:\.\d+)?/)?.[0] ?? 0),
    order: index,
  }));
  const numbered = rows.filter(row => row.number > 0);
  if (numbered.length > 3) {
    let down = 0, up = 0;
    for (let i = 1; i < numbered.length; i++) {
      if (numbered[i]!.number < numbered[i - 1]!.number) down++;
      else if (numbered[i]!.number > numbered[i - 1]!.number) up++;
    }
    if (down > up) { rows.reverse(); rows.forEach((row, index) => { row.order = index; }); }
  }
  return rows;
}

export async function getVirtualPages(entryId: string, chapterId: string): Promise<{ type: 'images'; pages: { url: string; fallback?: string }[] } | null> {
  const context = await entryContext(entryId);
  if (!context) return null;
  const { record, source } = context;
  const runtime = await createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } });
  const pages = await runtime.loadImages(record.comicId, chapterId);
  return { type: 'images', pages };
}

export async function getVirtualEntrySource(entryId: string): Promise<{ source: ComicSourceRecord; workId: string; entry: { externalId: string; title: string; author: string } } | null> {
  const context = await entryContext(entryId);
  if (!context) return null;
  return {
    source: context.source,
    workId: context.record.workId,
    entry: { externalId: context.record.comicId, title: context.record.title, author: context.record.author },
  };
}

/* ---------- search cache (DB) ---------- */

let searchCacheModule: Promise<typeof import('./comic-search-cache.js') | null> | null = null;
function searchCache(): Promise<typeof import('./comic-search-cache.js') | null> {
  searchCacheModule ??= import('./comic-search-cache.js').catch(() => null);
  return searchCacheModule;
}
async function clearComicSearchCache(): Promise<void> {
  const module = await searchCache();
  if (module) await module.clearComicSearchCache();
}
