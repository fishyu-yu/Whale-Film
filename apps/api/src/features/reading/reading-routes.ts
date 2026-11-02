/** Reading routes: comic/novel discovery, works, entries, chapters, library, progress. */

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../../db/index.js';
import { imagePath } from '../../lib/assets.js';
import { InputError } from '../../lib/input.js';
import { currentUser, type UserRow } from '../../auth/session.js';
import {
  browseComicSources, getVirtualChapters, getVirtualEntrySource, getVirtualPages, getVirtualSources,
  getVirtualWork, isVirtualEntry, isVirtualWork, listComicCategories, listComicSources,
  persistVirtualWork, restoreVirtualIdentity, searchComicSources, ALL_CATEGORY_SCOPE, resolveSourceAllCategory,
  configureShelfInvalidation, configureSearchRestore,
} from './comic-sources.js';
import {
  readComicShelfGenreMap, readComicShelfIndex, readComicShelfItems, readComicShelfRandom, removeComicShelfSources,
} from './comic-shelves.js';
import { readComicSearchWork } from './comic-search-cache.js';
import { readCachedChapter, readCachedChapterList, writeCachedChapter, writeCachedChapterList } from './reading-cache.js';
import { getSourceChapters, getSourceContent, searchSource, SourceError, type ReadingSourceRecord } from './providers.js';
import { readNovelBrowse, readNovelSearch, readNovelShelves } from './novel-shelves.js';
import { alignChapter } from './reading-identity.mjs';

configureSearchRestore(readComicSearchWork);
configureShelfInvalidation(removeComicShelfSources);

const KINDS = new Set(['comic', 'novel']);
const TICKET_TTL = 6 * 60 * 60 * 1000;

/* ---------- chapter / image tickets (in-process) ---------- */

const chapterIndex = new Map<string, { entryId: string; rawId: string; expires: number }>();
const imageTickets = new Map<string, { sourceId: string; url: string; headers: Record<string, string> | null; expires: number }>();

const hash = (value: string, size = 32): string => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, size);
const now = (): number => Date.now();

const VOLATILE_IMAGE_PARAMS = new Set([
  'key', 'sign', 'signature', 'sig', 'token', 'expires', 'expire', 'exp', 'ts', 't', 'auth', 'auth_key', 'authkey', 'nonce', 'timestamp',
]);

function stableImageURL(value: string): string {
  try {
    const parsed = new URL(String(value));
    for (const name of [...parsed.searchParams.keys()]) {
      if (VOLATILE_IMAGE_PARAMS.has(name.toLowerCase())) parsed.searchParams.delete(name);
    }
    return parsed.toString();
  } catch { return String(value); }
}

export function ticketFor(sourceId: string, url: string, headers?: Record<string, string> | null): string {
  const clean = headers && typeof headers === 'object'
    ? Object.fromEntries(Object.entries(headers).filter(([, v]) => typeof v === 'string').slice(0, 12))
    : null;
  const token = hash(sourceId + '\n' + stableImageURL(url) + '\n' + (clean ? JSON.stringify(clean) : ''), 48);
  imageTickets.set(token, { sourceId, url, headers: clean, expires: now() + TICKET_TTL });
  if (imageTickets.size > 4000) {
    const deadline = now();
    for (const [key, value] of imageTickets) if (value.expires < deadline || imageTickets.size > 3000) imageTickets.delete(key);
  }
  return '/api/reading/images/' + token;
}

export function getImageTicket(token: string): { sourceId: string; url: string; headers: Record<string, string> | null; expires: number } | undefined {
  return imageTickets.get(token);
}

const coverView = (_sourceId: string, raw: string): { poster: string; posterFallback: string } => ({
  poster: String(raw ?? '') || 'assets/reading-cover.svg',
  posterFallback: '',
});

const imageViewFor = (_source: unknown, url: string): { url: string; fallback: string } =>
  /^https:\/\//i.test(String(url ?? '')) ? { url: String(url), fallback: '' } : { url: '', fallback: '' };

function withCoverTickets<T>(value: T, depth = 0): T {
  if (Array.isArray(value)) return value.map(item => withCoverTickets(item, depth + 1)) as unknown as T;
  if (!value || typeof value !== 'object' || depth > 4) return value;
  const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  if (typeof copy.poster === 'string' && /^https?:\/\//i.test(copy.poster) && copy.sourceId) {
    Object.assign(copy, coverView(String(copy.sourceId), copy.poster));
  }
  for (const key of Object.keys(copy)) {
    const child = copy[key];
    if (child && typeof child === 'object' && key !== 'poster') copy[key] = withCoverTickets(child, depth + 1);
  }
  return copy as unknown as T;
}

const chapterIdOf = (entryId: string, rawId: string): string => {
  const legacy = 'chapter-' + hash(entryId + ':' + rawId, 32);
  chapterIndex.set(legacy, { entryId, rawId, expires: now() + 30 * 60 * 1000 });
  if (chapterIndex.size > 2000) {
    const deadline = now();
    for (const [key, value] of chapterIndex) if (value.expires < deadline) chapterIndex.delete(key);
  }
  return 'c-' + Buffer.from(String(entryId) + '\n' + String(rawId), 'utf8').toString('base64url');
};

function decodeChapterId(value: string): { entryId: string; rawId: string } | null {
  const text = String(value ?? '');
  if (!text.startsWith('c-')) return null;
  try {
    const raw = Buffer.from(text.slice(2), 'base64url').toString('utf8');
    const split = raw.indexOf('\n');
    if (split <= 0) return null;
    const entryId = raw.slice(0, split);
    const rawId = raw.slice(split + 1);
    if (!entryId || !rawId || rawId.length > 240) return null;
    return { entryId, rawId };
  } catch { return null; }
}

async function resolveRawChapterId(
  chapterKey: string,
  entryId: string,
  reload: () => Promise<{ id: string }[] | null>,
  idOf: (row: { id: string }) => string,
): Promise<string | null> {
  const decoded = decodeChapterId(chapterKey);
  if (decoded && decoded.entryId === entryId) return decoded.rawId;
  let known = chapterIndex.get(chapterKey);
  if (!known || known.entryId !== entryId) {
    try { (await reload())?.forEach(row => chapterIdOf(entryId, idOf(row))); } catch { /* best effort */ }
    known = chapterIndex.get(chapterKey);
  }
  return known && known.entryId === entryId ? known.rawId : null;
}

/* ---------- work / state views ---------- */

const workSnapshotOf = (work: Record<string, unknown> | null | undefined, fallbackChannel = '') => ({
  title: String(work?.title ?? '').slice(0, 300),
  author: String(work?.author ?? work?.director ?? '').slice(0, 200),
  poster: String(work?.poster ?? '').slice(0, 800),
  source: String(work?.sourceName ?? work?.source ?? '').slice(0, 120),
  sourceId: String(work?.sourceId ?? '').slice(0, 80),
  channel: ['comic', 'novel'].includes(String(work?.channel)) ? String(work?.channel) : fallbackChannel,
});

function staleWork(row: Record<string, unknown>, channel: string): Record<string, unknown> {
  const title = String(row.work_title ?? '') || '未知作品';
  return {
    id: row.work_id, ord: 0, title, originalTitle: title,
    year: 0, channel, type: channel,
    genres: [], countries: [], language: '',
    director: String(row.work_author ?? ''), author: String(row.work_author ?? ''),
    runtime: 0, summary: '', source: String(row.work_source ?? ''), sourceName: String(row.work_source ?? ''),
    sourceId: String(row.work_source_id ?? ''), sourceUrl: '',
    poster: String(row.work_poster ?? '') || 'assets/reading-cover.svg', backdrop: '', logo: '', py: '', pyAb: '',
    extra: {}, sourceCount: 0, state: null, unavailable: true,
  };
}

interface StateView {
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

const stateView = (row: Record<string, unknown>): StateView => ({
  favorite: !!row.favorite,
  entryId: (row.entry_id as string | null) ?? null,
  chapterId: (row.chapter_id as string | null) ?? null,
  chapterTitle: String(row.chapter_title ?? ''),
  chapterIndex: Number(row.chapter_index ?? 0),
  chapterTotal: Number(row.chapter_total ?? 0),
  position: Number(row.position ?? 0),
  page: Number(row.page ?? 0),
  revision: Number(row.revision ?? 0),
  updatedAt: Number(row.updated_at ?? 0),
  historyAt: Number(row.last_visited_at ?? 0),
});

async function stateOf(userId: string | undefined, workId: string): Promise<StateView | null> {
  if (!userId) return null;
  const { rows } = await db().query<Record<string, unknown>>(
    'SELECT * FROM reading_states WHERE user_id=$1 AND work_id=$2', [userId, workId],
  );
  return rows[0] ? stateView(rows[0]) : null;
}

async function catalogWork(id: string): Promise<Record<string, unknown> | null> {
  const { rows } = await db().query<Record<string, unknown>>('SELECT * FROM movies WHERE id=$1', [id]);
  if (rows[0]) return rows[0];
  const { rows: entries } = await db().query<{ title: string; author: string; summary: string; cover: string; source_id: string }>(
    'SELECT title,author,summary,cover,source_id FROM reading_entries WHERE work_id=$1 ORDER BY created_at LIMIT 1', [id],
  );
  const entry = entries[0];
  if (!entry) return null;
  const raw = /^https?:\/\//i.test(String(entry.cover ?? '')) ? String(entry.cover) : '';
  return {
    id, ord: 0, title: entry.title, originalTitle: entry.title, year: null, channel: 'novel', type: 'novel',
    genres: [], countries: [], language: '', director: entry.author || '', runtime: 0,
    summary: entry.summary || '', source: '', sourceId: entry.source_id || '', sourceUrl: '',
    poster: raw || 'assets/reading-cover.svg', posterRaw: raw, backdrop: '', logo: '', py: '', pyAb: '',
    extra: {}, source_count: 0, state: null,
  };
}

const entryView = (row: Record<string, unknown>) => ({
  id: row.id,
  sourceId: row.source_id,
  sourceName: row.source_name,
  engine: row.engine,
  enabled: !!row.enabled,
  title: row.title,
  author: row.author,
  summary: row.summary,
  cover: row.cover ? String(row.cover) : '',
  externalUrl: row.external_url,
  updatedAt: Number(row.updated_at),
});

async function sourceRows(workId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await db().query<Record<string, unknown>>(
    `SELECT e.*, s.name AS source_name, s.kind AS source_kind, s.engine, s.enabled
     FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id
     WHERE e.work_id = $1 ORDER BY s.enabled DESC, s.name, e.created_at`, [workId],
  );
  return rows;
}

async function loadSource(id: string): Promise<(ReadingSourceRecord & { rule: Record<string, unknown> }) | null> {
  const { rows } = await db().query<ReadingSourceRecord>('SELECT * FROM reading_sources WHERE id=$1', [id]);
  const row = rows[0];
  if (!row) return null;
  return { ...row, rule: (row.config?.rule ?? {}) as Record<string, unknown> };
}

function requireUser(user: UserRow | null): UserRow {
  if (!user) throw new InputError('请先登录', 401);
  return user;
}

/* ---------- routes ---------- */

export function registerReadingRoutes(app: FastifyInstance): void {
  /* ---- comic ---- */
  app.get('/api/comic/sources', async (_req, reply) => {
    reply.header('Cache-Control', 'private, max-age=60');
    return { items: await listComicSources({ enabledOnly: true }) };
  });

  app.get('/api/comic/categories', async (_req, reply) => {
    reply.header('Cache-Control', 'private, max-age=120');
    return listComicCategories();
  });

  app.get('/api/comic/shelves', async (req, reply) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const genre = String(sp.get('genre') ?? '').trim().slice(0, 100);
    const source = String(sp.get('source') ?? '').trim().slice(0, 80);
    try {
      if (!genre) {
        const index = await readComicShelfIndex({ source });
        reply.header('Cache-Control', index.batch ? 'private, max-age=300' : 'private, max-age=30');
        return index;
      }
      const shelf = await readComicShelfItems(genre, { source });
      if (!shelf) throw new InputError('题材货架不存在，请刷新页面重试', 404);
      reply.header('Cache-Control', 'private, max-age=300');
      return withCoverTickets(shelf);
    } catch (error) {
      const status = (error as { status?: number }).status ?? 503;
      if (status === 404) throw error;
      throw new InputError((error as Error)?.message || '题材货架暂不可用', 503);
    }
  });

  app.get('/api/comic/random', async (req, reply) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const source = String(sp.get('source') ?? '').trim().slice(0, 80);
    try {
      const items = await readComicShelfRandom({ source });
      if (!items) throw new InputError('货架快照还没有内容', 404);
      reply.header('Cache-Control', 'private, max-age=30');
      return withCoverTickets({ items });
    } catch (error) {
      if ((error as { status?: number }).status === 404) throw error;
      throw new InputError((error as Error)?.message || '随机推荐暂不可用', 503);
    }
  });

  app.get('/api/comic/search', async (req) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const q = String(sp.get('q') ?? '').trim().slice(0, 100);
    if (!q) throw new InputError('请输入搜索词');
    try {
      return withCoverTickets(await searchComicSources(q, String(sp.get('source') ?? ''), {
        progressive: sp.get('progressive') === '1',
        genre: String(sp.get('genre') ?? '').trim().slice(0, 200),
      }));
    } catch (error) {
      throw new InputError((error as Error)?.message || '搜索暂不可用', 503);
    }
  });

  app.get('/api/comic/browse', async (req) => {
    const url = new URL(req.url, 'http://localhost');
    const sp = url.searchParams;
    try {
      const sourceId = String(sp.get('source') ?? '');
      const wantedGenre = String(sp.get('genre') ?? '').trim();
      const wantsAll = sp.get('all') === '1';
      let allScope = false;
      if (wantsAll && !wantedGenre) {
        const scope = sourceId ? await resolveSourceAllCategory(sourceId) : ALL_CATEGORY_SCOPE;
        if (scope) { sp.set('genre', scope); allScope = true; }
      }
      const browseOptions = () => ({
        cursor: sp.get('cursor'),
        pageSize: Number(sp.get('pageSize') ?? 24),
        progressive: sp.get('progressive') === '1',
        genre: String(sp.get('genre') ?? '').trim().slice(0, 200),
        fresh: sp.get('fresh') === '1',
      });
      let result: Record<string, unknown>;
      if (allScope) {
        try {
          result = await browseComicSources(sourceId, browseOptions()) as Record<string, unknown>;
        } catch {
          sp.delete('genre');
          result = await browseComicSources(sourceId, browseOptions()) as Record<string, unknown>;
        }
      } else {
        const genreMap = wantedGenre ? await readComicShelfGenreMap(wantedGenre).catch(() => null) : null;
        result = await browseComicSources(sourceId, { ...browseOptions(), genreMap }) as Record<string, unknown>;
      }
      if (allScope && sp.get('genre') && !sp.get('cursor')
        && !((result.items as unknown[]) ?? []).length && result.hasMore !== true) {
        sp.delete('genre');
        result = await browseComicSources(sourceId, browseOptions()) as Record<string, unknown>;
      }
      const resolved = String(sp.get('genre') ?? '').trim();
      const mode = resolved === ALL_CATEGORY_SCOPE || (wantsAll && resolved) ? 'all' : (resolved ? 'genre' : 'explore');
      return { ...withCoverTickets(result), mode };
    } catch (error) {
      const status = (error as { status?: number }).status;
      const code = status && [400, 410, 503].includes(status) ? status : 503;
      return new InputError((error as Error)?.message || '推荐暂不可用', code) as never;
    }
  });

  /* ---- novel ---- */
  app.get('/api/novel/sources', async (_req, reply) => {
    const { rows } = await db().query<{ id: string; name: string; engine: string }>(
      "SELECT id,name,engine FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at",
    );
    reply.header('Cache-Control', 'private, max-age=60');
    return { items: rows };
  });

  app.get('/api/novel/search', async (req) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const result = await readNovelSearch({ query: String(sp.get('q') ?? ''), sourceId: String(sp.get('source') ?? '') }) as { status: number; body: unknown };
    if (result.status !== 200) throw new InputError((result.body as { error: string }).error, result.status);
    return result.body;
  });

  app.get('/api/novel/shelves', async (req) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const result = await readNovelShelves({
      sourceId: String(sp.get('source') ?? ''),
      genre: String(sp.get('genre') ?? '').trim().slice(0, 40),
    }) as { status: number; body: unknown };
    if (result.status !== 200) throw new InputError((result.body as { error: string }).error, result.status);
    return result.body;
  });

  app.get('/api/novel/browse', async (req) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const result = await readNovelBrowse({ sourceId: String(sp.get('source') ?? ''), pageSize: Number(sp.get('pageSize') ?? 24) }) as { status: number; body: unknown };
    if (result.status !== 200) throw new InputError((result.body as { error: string }).error, result.status);
    return result.body;
  });

  /* ---- catalog ---- */
  app.get('/api/reading/catalog', async (req) => {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const kind = sp.get('kind') ?? 'comic';
    if (!KINDS.has(kind)) throw new InputError('阅读类型无效');
    const pageSize = Math.min(Math.max(Number(sp.get('pageSize') ?? 60), 1), 60);
    const { rows } = await db().query<{ c: number }>('SELECT count(*)::int AS c FROM reading_sources WHERE enabled AND kind=$1', [kind]);
    const sourceCount = Number(rows[0]?.c ?? 0);
    return {
      items: [], hasMore: false, nextCursor: null, pageSize, sourceCount,
      warnings: sourceCount ? [] : ['尚未配置阅读来源，当前只显示本机作品库'],
    };
  });

  /* ---- library ---- */
  app.get('/api/reading/library', async (req) => {
    const user = requireUser(await currentUser(req));
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const kind = sp.get('kind') ?? 'comic';
    if (!KINDS.has(kind)) throw new InputError('阅读类型无效');
    const favorite = sp.get('favorite') === 'true';
    const where = favorite ? 'st.favorite' : 'st.last_visited_at>0';
    const items: Record<string, unknown>[] = [];
    if (kind === 'comic') {
      const { rows } = await db().query<Record<string, unknown>>(
        `SELECT v.snapshot,st.* FROM reading_states st LEFT JOIN reading_virtual_works v ON v.work_id=st.work_id
         WHERE st.user_id=$1 AND ${where} AND (st.work_channel='comic' OR (st.work_channel='' AND v.snapshot IS NOT NULL))
         ORDER BY ${favorite ? 'st.updated_at' : 'st.last_visited_at'} DESC LIMIT 500`, [user.id],
      );
      for (const row of rows) {
        const snapshot = row.snapshot as { work?: Record<string, unknown>; sourceId?: string; comicId?: string } | null;
        const work = snapshot?.work
          ? { ...snapshot.work, poster: (snapshot.work.posterRaw as string) ?? snapshot.work.poster, recovery: { sourceId: snapshot.sourceId, comicId: snapshot.comicId } }
          : staleWork(row, 'comic');
        items.push({ ...work, readingState: stateView(row) });
      }
      items.sort((a, b) => Number((b.readingState as StateView)[favorite ? 'updatedAt' : 'historyAt']) - Number((a.readingState as StateView)[favorite ? 'updatedAt' : 'historyAt']));
    } else {
      const { rows } = await db().query<Record<string, unknown>>(
        `SELECT e.work_id, e.title, e.author, e.summary, e.cover, e.source_id,
           st.work_title, st.work_author, st.work_poster, st.work_channel, st.work_id AS state_work_id,
           st.favorite, st.entry_id, st.chapter_id, st.chapter_title, st.chapter_index, st.chapter_total,
           st.position, st.page, st.revision, st.last_visited_at, st.updated_at AS state_updated
         FROM reading_states st LEFT JOIN reading_entries e ON e.work_id = st.work_id
         WHERE st.user_id = $1 AND ${where} AND (st.work_channel='novel' OR (st.work_channel='' AND e.work_id IS NOT NULL))
         ORDER BY ${favorite ? 'st.updated_at' : 'st.last_visited_at'} DESC, e.created_at LIMIT 500`, [user.id],
      );
      const seen = new Set<string>();
      for (const row of rows) {
        const workId = String(row.state_work_id);
        if (seen.has(workId)) continue;
        seen.add(workId);
        const work = row.title
          ? { ...(await catalogWork(workId)) }
          : staleWork({ ...row, work_id: workId }, 'novel');
        items.push({
          ...work,
          readingState: {
            favorite: !!row.favorite,
            entryId: row.entry_id,
            chapterId: row.chapter_id,
            chapterTitle: row.chapter_title,
            chapterIndex: Number(row.chapter_index ?? 0),
            chapterTotal: Number(row.chapter_total ?? 0),
            position: Number(row.position ?? 0),
            page: Number(row.page ?? 0),
            revision: Number(row.revision ?? 0),
            updatedAt: Number(row.state_updated ?? 0),
            historyAt: Number(row.last_visited_at ?? 0),
          },
        });
      }
    }
    return withCoverTickets({ items: items.slice(0, 500) });
  });

  app.delete('/api/reading/history', async (req) => {
    const user = requireUser(await currentUser(req));
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const kind = sp.get('kind');
    if (!kind || !KINDS.has(kind)) throw new InputError('阅读类型无效');
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['reading:' + user.id]);
      const scope = kind === 'comic' ? 'SELECT work_id FROM reading_virtual_works' : 'SELECT work_id FROM reading_entries';
      await client.query(
        `UPDATE reading_states SET last_visited_at=0,entry_id=NULL,chapter_id=NULL,chapter_title='',chapter_index=0,
         chapter_total=0,position=0,page=0,revision=revision+1,updated_at=$1 WHERE user_id=$2 AND work_id IN (${scope})`,
        [now(), user.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    return { ok: true };
  });

  registerWorkRoutes(app);
  registerEntryRoutes(app);
  registerImageRoute(app);
}

/* ---------- work routes ---------- */

function registerWorkRoutes(app: FastifyInstance): void {
  app.all('/api/reading/works/:id', async (req) => handleWork(app, req, ''));
  app.all('/api/reading/works/:id/*', async (req) => {
    const rest = '/' + (req.params as Record<string, string>)['*'];
    return handleWork(app, req, rest);
  });
}

async function handleWork(app: FastifyInstance, req: FastifyRequest, rest: string): Promise<unknown> {
  const workId = decodeURIComponent((req.params as { id: string }).id);
  const method = req.method;
  const user = await currentUser(req);

  if (isVirtualWork(workId) && method === 'POST' && rest === '/restore') {
    const body = (req.body ?? {}) as { sourceId?: unknown; comicId?: unknown };
    const work = await restoreVirtualIdentity(workId, body);
    if (!work) throw new InputError('无法恢复原来的来源，来源可能已停用或记录不完整', 404);
    return { work: withCoverTickets(work), state: await stateOf(user?.id, workId) };
  }

  if (rest === '/history' && (method === 'PUT' || method === 'DELETE')) {
    const u = requireUser(user);
    const work = isVirtualWork(workId) ? await getVirtualWork(workId) : await catalogWork(workId);
    if (!work) throw new InputError('作品不存在', 404);
    if (isVirtualWork(workId)) await persistVirtualWork(workId);
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['reading:' + u.id]);
      if (method === 'PUT') {
        const meta = workSnapshotOf(work as Record<string, unknown>, isVirtualWork(workId) ? 'comic' : 'novel');
        await client.query(
          `INSERT INTO reading_states(user_id,work_id,last_visited_at,updated_at,revision,work_title,work_author,work_poster,work_source,work_source_id,work_channel)
           VALUES($1,$2,$3,$4,0,$5,$6,$7,$8,$9,$10)
           ON CONFLICT(user_id,work_id) DO UPDATE SET last_visited_at=excluded.last_visited_at,
             work_title=COALESCE(NULLIF(excluded.work_title,''),reading_states.work_title),
             work_author=COALESCE(NULLIF(excluded.work_author,''),reading_states.work_author),
             work_poster=COALESCE(NULLIF(excluded.work_poster,''),reading_states.work_poster),
             work_source=COALESCE(NULLIF(excluded.work_source,''),reading_states.work_source),
             work_source_id=COALESCE(NULLIF(excluded.work_source_id,''),reading_states.work_source_id),
             work_channel=COALESCE(NULLIF(excluded.work_channel,''),reading_states.work_channel)`,
          [u.id, workId, now(), now(), meta.title, meta.author, meta.poster, meta.source, meta.sourceId, meta.channel],
        );
      } else {
        await client.query(
          `UPDATE reading_states SET last_visited_at=0,entry_id=NULL,chapter_id=NULL,chapter_title='',chapter_index=0,
           chapter_total=0,position=0,page=0,revision=revision+1,updated_at=$1 WHERE user_id=$2 AND work_id=$3`,
          [now(), u.id, workId],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    return { state: await stateOf(u.id, workId), ok: true };
  }

  if (isVirtualWork(workId) && !(method === 'PUT' && rest === '/state')) {
    const virtual = await getVirtualWork(workId);
    if (!virtual) throw new InputError('作品缓存已过期，请重新搜索', 404);
    if (method === 'GET' && rest === '') {
      return { work: withCoverTickets(virtual), state: await stateOf(user?.id, workId) };
    }
    if (method === 'GET' && rest === '/sources') return { items: await getVirtualSources(workId) };
    if (method === 'POST' && rest === '/sources/search') return { items: await getVirtualSources(workId), errors: [] };
    throw new InputError('接口不存在', 404);
  }

  const work = isVirtualWork(workId) ? await getVirtualWork(workId) : await catalogWork(workId);
  if (!work) throw new InputError('作品不存在', 404);

  if (method === 'GET' && rest === '') {
    return { work: withCoverTickets(work), state: await stateOf(user?.id, workId) };
  }

  if (method === 'PUT' && rest === '/state') {
    const u = requireUser(user);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['reading:' + u.id]);
      const current = await stateOf(u.id, workId);
      if (body.expectedRevision === undefined || body.expectedRevision === null) {
        await client.query('ROLLBACK');
        throw Object.assign(new InputError('缺少版本号，请刷新后重试', 428), { state: current });
      }
      if (Number(body.expectedRevision) !== Number(current?.revision ?? 0)) {
        await client.query('ROLLBACK');
        throw Object.assign(new InputError('阅读记录已在别处更新', 409), { state: current });
      }
      const intKeys = ['page', 'chapterIndex', 'chapterTotal'] as const;
      if (intKeys.some(key => body[key] !== undefined && (!Number.isSafeInteger(body[key]) || Number(body[key]) < 0 || Number(body[key]) > 2_147_483_647))
        || (body.position !== undefined && (!Number.isFinite(body.position) || Number(body.position) < 0 || Number(body.position) > 1))) {
        await client.query('ROLLBACK');
        throw new InputError('阅读进度无效');
      }
      const patch = {
        favorite: body.favorite !== undefined ? !!body.favorite : !!current?.favorite,
        entryId: body.entryId !== undefined ? String(body.entryId) : current?.entryId ?? null,
        chapterId: body.chapterId !== undefined ? String(body.chapterId) : current?.chapterId ?? null,
        chapterTitle: body.chapterTitle !== undefined ? String(body.chapterTitle).slice(0, 200) : current?.chapterTitle ?? '',
        chapterIndex: body.chapterIndex !== undefined ? Math.max(0, Number(body.chapterIndex) || 0) : current?.chapterIndex ?? 0,
        chapterTotal: body.chapterTotal !== undefined ? Math.max(0, Number(body.chapterTotal) || 0) : current?.chapterTotal ?? 0,
        position: body.position !== undefined ? Math.min(Math.max(Number(body.position) || 0, 0), 1) : current?.position ?? 0,
        page: body.page !== undefined ? Math.max(0, Number(body.page) || 0) : current?.page ?? 0,
      };
      if (patch.entryId) {
        const entry = isVirtualWork(workId)
          ? await getVirtualEntrySource(patch.entryId)
          : (await db().query<{ work_id: string }>('SELECT work_id FROM reading_entries WHERE id=$1', [patch.entryId])).rows[0];
        const owner = entry && ('work_id' in entry ? entry.work_id : (entry as { workId?: string }).workId);
        if (!entry || owner !== workId) {
          await client.query('ROLLBACK');
          throw new InputError('来源条目不属于该作品');
        }
      }
      const revision = Number(current?.revision ?? 0) + 1;
      if (isVirtualWork(workId)) await persistVirtualWork(workId);
      const meta = workSnapshotOf(work as Record<string, unknown>, isVirtualWork(workId) ? 'comic' : 'novel');
      const saved = await client.query(
        `INSERT INTO reading_states(user_id,work_id,favorite,entry_id,chapter_id,chapter_title,chapter_index,chapter_total,position,page,revision,updated_at,last_visited_at,work_title,work_author,work_poster,work_source,work_source_id,work_channel)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT(user_id,work_id) DO UPDATE SET favorite=excluded.favorite,entry_id=excluded.entry_id,chapter_id=excluded.chapter_id,
           chapter_title=excluded.chapter_title,chapter_index=excluded.chapter_index,chapter_total=excluded.chapter_total,position=excluded.position,page=excluded.page,
           revision=excluded.revision,updated_at=excluded.updated_at,last_visited_at=excluded.last_visited_at,
           work_title=COALESCE(NULLIF(excluded.work_title,''),reading_states.work_title),
           work_author=COALESCE(NULLIF(excluded.work_author,''),reading_states.work_author),
           work_poster=COALESCE(NULLIF(excluded.work_poster,''),reading_states.work_poster),
           work_source=COALESCE(NULLIF(excluded.work_source,''),reading_states.work_source),
           work_source_id=COALESCE(NULLIF(excluded.work_source_id,''),reading_states.work_source_id),
           work_channel=COALESCE(NULLIF(excluded.work_channel,''),reading_states.work_channel) WHERE reading_states.revision=excluded.revision-1`,
        [u.id, workId, patch.favorite, patch.entryId, patch.chapterId, patch.chapterTitle, patch.chapterIndex, patch.chapterTotal,
          patch.position, patch.page, revision, now(), body.chapterId !== undefined ? now() : current?.historyAt ?? 0,
          meta.title, meta.author, meta.poster, meta.source, meta.sourceId, meta.channel],
      );
      if (!saved.rowCount) {
        await client.query('ROLLBACK');
        throw Object.assign(new InputError('阅读记录已在别处更新', 409), { state: await stateOf(u.id, workId) });
      }
      await client.query('COMMIT');
      return { state: await stateOf(u.id, workId) };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  if (method === 'GET' && rest === '/sources') {
    const rows = await sourceRows(workId);
    return { items: rows.filter(row => row.enabled).map(entryView) };
  }

  if (method === 'POST' && rest === '/sources/search') {
    const body = (req.body ?? {}) as { q?: unknown };
    const channel = String((work as Record<string, unknown>).channel ?? '');
    const sources = (await db().query<ReadingSourceRecord>('SELECT * FROM reading_sources WHERE enabled AND kind=$1', [channel])).rows;
    if (!sources.length) return { items: [], errors: ['尚未配置可用的阅读来源'] };
    const errors: string[] = [];
    const query = String(body.q ?? (work as Record<string, unknown>).title ?? '').slice(0, 100);
    const workDirector = String((work as Record<string, unknown>).director ?? '');
    for (const source of sources) {
      try {
        const result = await searchSource(source, query);
        for (const item of result.items) {
          const existing = (await db().query<Record<string, unknown>>(
            'SELECT * FROM reading_entries WHERE source_id=$1 AND external_id=$2', [source.id, item.externalId],
          )).rows[0];
          if (existing && existing.work_id !== workId) continue;
          const authorMatches = !workDirector || !item.author || item.author === workDirector;
          if (!existing && !authorMatches) continue;
          if (!existing) {
            const id = 'entry-' + crypto.randomUUID();
            await db().query(
              `INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(source_id,external_id) DO NOTHING`,
              [id, workId, source.id, item.externalId, item.title, item.author, item.summary, item.cover, item.url, now(), now()],
            );
          } else {
            await db().query(
              'UPDATE reading_entries SET title=$1,author=$2,summary=$3,cover=$4,external_url=$5,updated_at=$6 WHERE id=$7',
              [item.title, item.author, item.summary, item.cover, item.url, now(), existing.id],
            );
          }
        }
      } catch (error) {
        errors.push(source.name + '：' + (error instanceof SourceError ? (error as Error).message : '请求失败'));
      }
    }
    const rows = await sourceRows(workId);
    return { items: rows.filter(row => row.enabled).map(entryView), errors };
  }

  void app;
  throw new InputError('接口不存在', 404);
}

/* ---------- entry routes ---------- */

function registerEntryRoutes(app: FastifyInstance): void {
  app.get('/api/reading/entries/:entryId/chapters', async (req) => handleChapters(req, null));
  app.get('/api/reading/entries/:entryId/chapters/:chapterKey', async (req) => {
    return handleChapters(req, decodeURIComponent((req.params as { chapterKey: string }).chapterKey));
  });
}

async function handleChapters(req: FastifyRequest, chapterKey: string | null): Promise<unknown> {
  const entryId = decodeURIComponent((req.params as { entryId: string }).entryId);
  const user = await currentUser(req);

  if (isVirtualEntry(entryId)) {
    const context = await getVirtualEntrySource(entryId);
    if (!context) throw new InputError('来源已停用或已过期', 404);
    if (!chapterKey) {
      try {
        const chapters = await getVirtualChapters(entryId);
        if (!chapters) throw new InputError('来源已停用或已过期', 404);
        const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
        const state = await stateOf(user?.id, context.workId);
        const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
        return { items, resume: { entryId, ...resume } };
      } catch (error) {
        if ((error as { status?: number }).status === 404) throw error;
        throw new InputError((error as Error)?.message || '读取目录失败', 502);
      }
    }
    const rawChapterId = await resolveRawChapterId(chapterKey, entryId, () => getVirtualChapters(entryId), row => row.id);
    if (!rawChapterId) throw new InputError('章节已过期，请重新打开目录', 404);
    try {
      const content = await getVirtualPages(entryId, rawChapterId);
      if (!content) throw new InputError('章节已过期，请重新打开目录', 404);
      const pages = content.pages.map(page => imageViewFor(context.source, page.url));
      return { id: chapterKey, content: { ...content, pages }, source: { name: context.source.name, engine: 'venera' } };
    } catch (error) {
      if ((error as { status?: number }).status === 404) throw error;
      throw new InputError((error as Error)?.message || '读取正文失败', 502);
    }
  }

  const { rows } = await db().query<Record<string, unknown>>(
    `SELECT e.*, s.engine, s.config, s.enabled, s.name AS source_name
     FROM reading_entries e JOIN reading_sources s ON s.id = e.source_id WHERE e.id=$1`, [entryId],
  );
  const entry = rows[0];
  if (!entry || !entry.enabled) throw new InputError('来源已停用或不存在', 404);
  const source = { ...entry, kind: entry.source_kind } as unknown as ReadingSourceRecord;
  const entryRow = { externalId: String(entry.external_id), title: String(entry.title), author: String(entry.author) };

  if (!chapterKey) {
    const cachedList = await readCachedChapterList(entryId);
    if (cachedList) {
      const state = await stateOf(user?.id, String(entry.work_id));
      const resume = state ? alignChapter(state, cachedList) : { chapterId: null, requiresChoice: false };
      return { items: cachedList, resume: { entryId, ...resume }, cached: true };
    }
    try {
      const chapters = await getSourceChapters(source, entryRow);
      const items = chapters.map(chapter => ({ id: chapterIdOf(entryId, chapter.id), title: chapter.title, number: chapter.number }));
      void writeCachedChapterList(entryId, items);
      const state = await stateOf(user?.id, String(entry.work_id));
      const resume = state ? alignChapter(state, items) : { chapterId: null, requiresChoice: false };
      return { items, resume: { entryId, ...resume } };
    } catch (error) {
      throw new InputError(error instanceof SourceError ? (error as Error).message : '读取目录失败', 502);
    }
  }

  const rawChapterId = await resolveRawChapterId(chapterKey, entryId, () => getSourceChapters(source, entryRow), chapter => chapter.id);
  if (!rawChapterId) throw new InputError('章节已过期，请重新打开目录', 404);
  const cachedChapter = await readCachedChapter(entryId, chapterKey);
  if (cachedChapter) {
    return { id: chapterKey, content: directChapterContent(cachedChapter), source: { name: entry.source_name, engine: entry.engine }, cached: true };
  }
  try {
    const content = await getSourceContent(source, entryRow, { id: rawChapterId });
    const pages = (content.pages ?? []).map(page => imageViewFor(source, page.url));
    const payload = { ...content, pages };
    if (content.type === 'text') void writeCachedChapter(entryId, chapterKey, { type: 'text', paragraphs: content.paragraphs ?? [] });
    return { id: chapterKey, content: payload, source: { name: entry.source_name, engine: entry.engine } };
  } catch (error) {
    throw new InputError(error instanceof SourceError ? (error as Error).message : '读取正文失败', 502);
  }
}

function directChapterContent(content: Record<string, unknown>): Record<string, unknown> {
  if (!content || content.type !== 'images' || !Array.isArray(content.pages)) return content;
  return {
    ...content,
    pages: (content.pages as (string | { url?: string; fallback?: string })[]).map(page => {
      if (typeof page === 'string') return page;
      const url = String(page?.url ?? '');
      const fallback = String(page?.fallback ?? '');
      if (url.startsWith('/api/reading/images/') && /^https?:\/\//i.test(fallback)) return { ...page, url: fallback, fallback: '' };
      return { ...page, fallback: '' };
    }),
  };
}

/* ---------- image proxy ---------- */

function registerImageRoute(app: FastifyInstance): void {
  app.get('/api/reading/images/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    if (!/^[a-f0-9]{48}$/.test(token)) throw new InputError('图片地址无效', 404);
    const ticket = imageTickets.get(token);
    if (!ticket || ticket.expires < now()) throw new InputError('图片地址已过期', 404);
    const etag = '"' + token + '"';
    const cacheControl = 'private, max-age=31536000, immutable';
    if ((req.headers['if-none-match'] ?? '').split(',').map(tag => tag.trim()).includes(etag)) {
      reply.code(304).header('ETag', etag).header('Cache-Control', cacheControl);
      return reply.send();
    }
    const source = await loadSource(ticket.sourceId);
    if (!source) throw new InputError('来源不存在', 404);
    const { fetchSourceImage } = await import('./providers.js');
    try {
      const { data, mime } = await fetchSourceImage(source, ticket.url, ticket.headers ?? undefined);
      reply.header('Content-Type', mime || 'application/octet-stream')
        .header('Cache-Control', cacheControl)
        .header('ETag', etag);
      return reply.send(data);
    } catch (error) {
      throw new InputError((error as Error).message || '图片读取失败', 502);
    }
  });
}

/* Re-exported for admin routes. */
export { imagePath, KINDS };
export type { FastifyReply };
