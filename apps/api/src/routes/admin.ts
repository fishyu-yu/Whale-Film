/** Admin routes: users, shelves, hero, movies, upload, metadata, reading sources, comic sources. */

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { db } from '../db/index.js';
import { imagePath, saveImage, downloadPoster } from '../lib/assets.js';
import { clearFilterCache, clearHomeCache, findMedia, queryMovies, rowToMovie, touchCatalog, type MovieRow } from '../lib/catalog.js';
import { InputError, likeEscape, toStrArray } from '../lib/input.js';
import {
  currentUser, getUserById, getUserByName, insertUser, makePasswordRecord, publicUser, USERNAME_RE, type UserRow,
} from '../auth/session.js';
import {
  applyComicSourceCheck, deleteComicSource, getComicSourceCheck, importComicRepo, importComicSource,
  listComicSources, setComicSourceEnabled, setComicSourcesEnabled, startComicSourceCheck, testComicSource,
} from '../features/reading/comic-sources.js';
import { buildComicShelfSnapshot, comicShelfStatus, publishComicShelfSnapshot } from '../features/reading/comic-shelves.js';
import { prepareLegadoImport, saveLegadoImport } from '../features/reading/legado-import.js';
import { probeSource, validateSource, type ReadingSourceRecord } from '../features/reading/providers.js';
import { checkedUrl } from '../features/reading/legado-source.mjs';
import { fetchLegadoText } from '../features/reading/legado-net.mjs';

const CINEMETA = 'https://v3-cinemeta.strem.io';

async function fetchJson(url: string, timeoutMs = 12_000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('upstream ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

async function requireAdmin(req: FastifyRequest): Promise<UserRow> {
  const user = await currentUser(req);
  if (!user || user.role !== 'admin') throw new InputError('需要管理员权限', 403);
  if (user.mustChangePassword) throw new InputError('请先修改默认密码，再进行管理操作', 403);
  return user;
}

const assetPath = (v: unknown): string => {
  const s = String(v ?? '').trim();
  return s ? imagePath(s) : '';
};

interface MovieInput { [k: string]: unknown }

function sanitizeMovie(input: MovieInput, existing: Record<string, unknown> | null): { movie?: Record<string, unknown>; error?: string } {
  const m: Record<string, unknown> = existing ? { ...existing } : {};
  const str = (key: string, max: number, fallback = ''): void => {
    const v = input[key];
    if (v === undefined) { if (!(key in m)) m[key] = fallback; return; }
    m[key] = String(v).trim().slice(0, max);
  };
  str('title', 100);
  if (!m.title) return { error: '标题不能为空' };
  str('originalTitle', 150, '');
  str('director', 100, '');
  str('language', 50, '');
  str('summary', 2000, '');
  str('source', 100, '');
  str('sourceUrl', 300, '');
  if (input.year !== undefined || !('year' in m)) {
    const year = Math.trunc(Number(input.year));
    if (!Number.isFinite(year) || year < 1889 || year > 2100) return { error: '年份需在 1889-2100 之间' };
    m.year = year;
  }
  if (input.runtime !== undefined && input.runtime !== '' && input.runtime !== null) {
    const runtime = Math.trunc(Number(input.runtime));
    if (!Number.isFinite(runtime) || runtime < 0 || runtime > 6000) return { error: '片长需为 0-6000 的分钟数（0表示未收录）' };
    m.runtime = runtime;
  } else if (!existing && !('runtime' in m)) {
    m.runtime = 0;
  }
  const channel = (input.channel ?? m.channel) as string;
  if (!['movie', 'tv', 'anime'].includes(channel)) return { error: '频道只能是电影、电视剧或动漫' };
  m.channel = channel;
  m.type = channel === 'tv' ? 'tv' : channel === 'anime' ? 'anime' : 'movie';
  if (input.genres !== undefined || !('genres' in m)) m.genres = toStrArray(input.genres ?? m.genres);
  if (input.countries !== undefined || !('countries' in m)) m.countries = toStrArray(input.countries ?? m.countries);
  for (const key of ['poster', 'backdrop', 'logo']) {
    if (input[key] !== undefined || !(key in m)) m[key] = assetPath(input[key] ?? m[key]);
  }
  if (!m.poster) return { error: '请上传海报图片（无海报的影片不会展示）' };
  if (m.sourceUrl && !/^https:\/\//.test(String(m.sourceUrl))) m.sourceUrl = '';
  if (input.order !== undefined) {
    const order = Math.trunc(Number(input.order));
    if (Number.isFinite(order)) m.order = Math.max(0, order);
  }
  return { movie: m };
}

/** Writes a movie record through the legacy column mapping (see movie-codec.mjs). */
type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> };

async function writeMovieRecord(client: Queryable, movie: Record<string, unknown>): Promise<void> {
  const { pinyin } = await import('pinyin-pro');
  const normalize = (s: unknown): string => String(s ?? '').normalize('NFKC').toLowerCase();
  const clean = (arr: string[]): string => arr.join('').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const fixed = new Set(['id', 'order', 'title', 'originalTitle', 'year', 'channel', 'type', 'genres', 'countries', 'language',
    'director', 'runtime', 'summary', 'source', 'sourceUrl', 'poster', 'backdrop', 'logo', 'py', 'pyAb']);
  const src = [movie.title, movie.originalTitle].filter(Boolean).join(' ');
  const py = clean(pinyin(src as string, { toneType: 'none', type: 'array', nonZh: 'consecutive' }) as unknown as string[]);
  const pyAb = clean(pinyin(src as string, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' }) as unknown as string[]);
  const extra = Object.fromEntries(Object.entries(movie).filter(([k]) => !fixed.has(k)));
  const genres = [...new Set((movie.genres as string[]) ?? [])];
  const countries = [...new Set((movie.countries as string[]) ?? [])];
  const searchText = normalize([movie.title, movie.originalTitle, movie.director, movie.language, ...genres, ...countries, movie.year, py, pyAb]
    .filter(Boolean).join('\n'));
  const chars = Array.from(searchText);
  const grams = new Set<string>();
  for (let i = 0; i < chars.length; i++) {
    for (let n = 1; n <= 3 && i + n <= chars.length; n++) {
      const gram = chars.slice(i, i + n).join('');
      if (!/\s/u.test(gram)) grams.add(gram);
    }
  }
  const rating = Number(extra.rating ?? extra.imdbRating ?? 0);
  const record: Record<string, unknown> = {
    id: movie.id,
    ord: movie.order ?? 0,
    title: movie.title ?? '',
    originalTitle: movie.originalTitle ?? '',
    year: movie.year ?? null,
    channel: movie.channel ?? 'movie',
    type: movie.type ?? 'movie',
    genres,
    countries,
    language: movie.language ?? '',
    director: movie.director ?? '',
    runtime: movie.runtime ?? 0,
    summary: movie.summary ?? '',
    source: movie.source ?? '',
    sourceUrl: movie.sourceUrl ?? '',
    poster: movie.poster ?? '',
    backdrop: movie.backdrop ?? '',
    logo: movie.logo ?? '',
    py,
    pyAb,
    extra: JSON.stringify(extra),
    search_text: searchText,
    search_grams: [...grams],
    title_sort: normalize(pinyin(String(movie.title ?? ''), { toneType: 'none', nonZh: 'consecutive' })).replaceAll(' ', ''),
    year_sort: movie.year ?? 0,
    rating_sort: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : 0,
  };
  const keys = Object.keys(record);
  const placeholders = keys.map((_, i) => '$' + (i + 1)).join(',');
  const updates = keys.filter(k => k !== 'id').map(k => `${k}=excluded.${k}`).join(',');
  await client.query(
    `INSERT INTO movies(${keys.join(',')}) VALUES(${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`,
    Object.values(record),
  );
}

function sp(req: FastifyRequest): URLSearchParams {
  return new URL(req.url, 'http://localhost').searchParams;
}

export function registerAdminRoutes(app: FastifyInstance): void {
  /* ---- users ---- */
  app.get('/api/admin/users', async (req) => {
    const admin = await requireAdmin(req);
    const q = sp(req);
    const page = Number(q.get('page') ?? 1);
    const pageSize = Number(q.get('pageSize') ?? 50);
    if (!Number.isSafeInteger(page) || page < 1 || (page - 1) * pageSize > 1_000_000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 60) {
      throw new InputError('用户分页参数无效');
    }
    const search = String(q.get('q') ?? '').trim().slice(0, 24);
    const where = search ? "WHERE lower(username) LIKE $1 ESCAPE '\\'" : '';
    const args = search ? [likeEscape(search.toLowerCase()) + '%'] : [];
    const total = Number((await db().query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM users ${where}`, args)).rows[0]?.c ?? 0);
    const { rows } = await db().query<UserRow>(
      `SELECT id,username,role,builtin,mustchangepassword,createdat,tokenver FROM users ${where} ORDER BY createdat,id LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, pageSize, (page - 1) * pageSize],
    );
    return {
      users: rows.map(publicUser),
      me: publicUser(admin),
      total,
      page,
      pageSize,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    };
  });

  app.post('/api/admin/users', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown; role?: unknown };
    const username = String(body.username ?? '').trim();
    const password = String(body.password ?? '');
    const role = body.role === 'admin' ? 'admin' : 'user';
    if (!USERNAME_RE.test(username)) throw new InputError('用户名需为 2-24 位中文、字母、数字或下划线');
    if (password.length < 12 || password.length > 72) throw new InputError('密码长度需在 12-72 位之间');
    if (await getUserByName(username)) throw new InputError('该用户名已存在', 409);
    const rec = await makePasswordRecord(password);
    const user = { id: crypto.randomUUID(), username, role: role as 'user' | 'admin', builtin: 0, mustChangePassword: 0, createdAt: Date.now(), salt: rec.salt, hash: rec.hash, tokenVer: 0 };
    try { await insertUser(user); } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new InputError('该用户名已存在', 409);
      throw e;
    }
    return { user: publicUser(user) };
  });

  app.post('/api/admin/users/delete', async (req) => {
    const admin = await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string };
    const target = await getUserById(String(body.id ?? ''));
    if (!target) throw new InputError('用户不存在', 404);
    if (target.builtin) throw new InputError('内置管理员不可删除');
    if (target.id === admin.id) throw new InputError('不能删除自己的账号');
    await db().query('DELETE FROM users WHERE id=$1', [body.id]);
    return { ok: true };
  });

  app.post('/api/admin/users/reset-password', async (req) => {
    const admin = await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string; newPassword?: string };
    const newPassword = String(body.newPassword ?? '');
    if (newPassword.length < 12 || newPassword.length > 72) throw new InputError('新密码长度需在 12-72 位之间');
    const target = await getUserById(String(body.id ?? ''));
    if (!target) throw new InputError('用户不存在', 404);
    const rec = await makePasswordRecord(newPassword);
    await db().query(
      'UPDATE users SET salt=$1,hash=$2,mustchangepassword=$3,tokenver=tokenver+1 WHERE id=$4',
      [rec.salt, rec.hash, target.id === admin.id ? 0 : 1, body.id],
    );
    return { ok: true };
  });

  app.post('/api/admin/users/set-role', async (req) => {
    const admin = await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string; role?: string };
    const role = body.role === 'admin' ? 'admin' : 'user';
    const target = await getUserById(String(body.id ?? ''));
    if (!target) throw new InputError('用户不存在', 404);
    if (target.builtin) throw new InputError('内置管理员角色不可更改');
    if (target.id === admin.id && role !== 'admin') throw new InputError('不能降级自己的管理员角色');
    await db().query('UPDATE users SET role=$1 WHERE id=$2', [role, body.id]);
    return { user: publicUser({ ...target, role }) };
  });

  /* ---- shelves / hero ---- */
  const allShelves = async (): Promise<unknown[]> => {
    const { rows } = await db().query<Record<string, unknown>>('SELECT * FROM shelves ORDER BY idx');
    return rows.map(r => ({
      id: r.id, name: r.name, channel: r.channel, region: r.region, genre: r.genre,
      year: r.year, sort: r.sort, limit: r.lim, enabled: !!r.enabled,
    }));
  };

  app.get('/api/shelves', async () => ({ shelves: (await allShelves() as { enabled: boolean }[]).filter(s => s.enabled !== false) }));
  app.get('/api/hero', async () => {
    const { rows } = await db().query<{ movie_id: string }>('SELECT movie_id FROM hero ORDER BY idx');
    return { ids: rows.map(r => r.movie_id) };
  });

  app.get('/api/admin/shelves', async (req) => {
    await requireAdmin(req);
    return { shelves: await allShelves() };
  });

  app.post('/api/admin/shelves/save', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { shelves?: unknown };
    if (!Array.isArray(body.shelves)) throw new InputError('shelves 必须为数组');
    if (body.shelves.length > 30) throw new InputError('货架最多 30 个');
    const SORTS = ['curated', 'newest', 'rating', 'title'];
    const clean: Record<string, unknown>[] = [];
    for (const s of body.shelves as Record<string, unknown>[]) {
      const name = String(s.name ?? '').trim().slice(0, 30);
      if (!name) throw new InputError('货架名称不能为空');
      clean.push({
        id: String(s.id ?? '').trim().slice(0, 40) || crypto.randomUUID(),
        name,
        channel: ['movie', 'tv', 'anime'].includes(String(s.channel)) ? s.channel : '',
        region: String(s.region ?? '').trim().slice(0, 30),
        genre: String(s.genre ?? '').trim().slice(0, 30),
        year: /^\d{4}$/.test(String(s.year)) ? String(s.year) : '',
        sort: SORTS.includes(String(s.sort)) ? s.sort : 'curated',
        limit: Math.min(100, Math.max(1, Math.trunc(Number(s.limit)) || 20)),
        enabled: s.enabled !== false,
      });
    }
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['shelves']);
      await client.query('DELETE FROM shelves');
      for (const [i, s] of clean.entries()) {
        await client.query(
          'INSERT INTO shelves(id,idx,name,channel,region,genre,year,sort,lim,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [s.id, i, s.name, s.channel, s.region, s.genre, s.year, s.sort, s.limit, s.enabled ? 1 : 0],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    clearHomeCache();
    return { ok: true, shelves: clean };
  });

  app.post('/api/admin/hero/save', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { ids?: unknown };
    if (!Array.isArray(body.ids)) throw new InputError('ids 必须为数组');
    if (body.ids.length > 12) throw new InputError('轮播最多 12 部');
    const ids: string[] = [];
    for (const raw of body.ids) {
      const id = String(raw ?? '').trim();
      if (!id) throw new InputError('影片 ID 不能为空');
      if (!(await findMedia(id))) throw new InputError(`影片不存在: ${id}`);
      if (ids.includes(id)) throw new InputError('同一影片不能重复添加');
      ids.push(id);
    }
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['hero']);
      await client.query('DELETE FROM hero');
      for (const [i, id] of ids.entries()) await client.query('INSERT INTO hero(idx,movie_id) VALUES($1,$2)', [i, id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    clearHomeCache();
    return { ok: true, ids };
  });

  /* ---- movies ---- */
  app.get('/api/admin/movies', async (req) => {
    await requireAdmin(req);
    const params = sp(req);
    if (!params.has('pageSize')) params.set('pageSize', '50');
    const { items, ...paging } = await queryMovies(params, { includeHidden: true, map: rowToMovie });
    return { movies: items, ...paging };
  });

  app.post('/api/admin/movies/save', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { movie?: MovieInput };
    const input = body.movie ?? {};
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['movie-order']);
      const hit = input.id ? await findMedia(String(input.id)) : null;
      if (!hit && input.id && !/^[A-Za-z0-9:_-]{1,60}$/.test(String(input.id))) throw new InputError('影片 ID 格式无效');
      const result = sanitizeMovie(input, hit ? rowToMovie(hit) as unknown as Record<string, unknown> : null);
      if (result.error) throw new InputError(result.error);
      const movie = result.movie!;
      movie.id = hit?.id ?? String(input.id ?? 'admin:' + crypto.randomUUID());
      if (hit && hit.channel !== movie.channel) await client.query('DELETE FROM movies WHERE id=$1', [hit.id]);
      const max = Number((await client.query<{ m: number | null }>('SELECT max(ord) AS m FROM movies')).rows[0]?.m ?? -1);
      movie.order = hit?.ord ?? movie.order ?? max + 1;
      await writeMovieRecord(client, movie);
      const saved = (await client.query<MovieRow>('SELECT * FROM movies WHERE id=$1', [movie.id])).rows[0]!;
      await client.query('COMMIT');
      clearHomeCache();
      clearFilterCache();
      return { movie: rowToMovie(saved), created: !hit };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  });

  app.post('/api/admin/movies/delete', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string };
    const hit = await findMedia(String(body.id ?? ''));
    if (!hit) throw new InputError('影片不存在', 404);
    const result = await db().query('DELETE FROM movies WHERE id=$1', [body.id]);
    if (!result.rowCount) throw new InputError('影片不存在', 404);
    clearHomeCache();
    clearFilterCache();
    await touchCatalog();
    return { ok: true };
  });

  app.post('/api/admin/movies/set-image', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string; field?: string; path?: unknown };
    const field = ['poster', 'backdrop', 'logo'].includes(String(body.field)) ? String(body.field) : null;
    if (!field) throw new InputError('字段无效');
    const p = assetPath(body.path);
    if (!p) throw new InputError('图片路径无效');
    const hit = await findMedia(String(body.id ?? ''));
    if (!hit) throw new InputError('影片不存在', 404);
    const result = await db().query(`UPDATE movies SET ${field}=$1 WHERE id=$2`, [p, body.id]);
    if (!result.rowCount) throw new InputError('影片不存在', 404);
    clearHomeCache();
    clearFilterCache();
    await touchCatalog();
    return { ok: true, path: p, field };
  });

  app.post('/api/admin/movies/move', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { id?: string; direction?: string };
    const hit = await findMedia(String(body.id ?? ''));
    if (!hit) throw new InputError('影片不存在', 404);
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['movie-order']);
      let current = (await client.query<{ id: string; ord: number }>('SELECT id,ord FROM movies WHERE id=$1', [body.id])).rows[0];
      if (!current) throw new InputError('影片不存在', 404);
      const previous = body.direction === 'up';
      let neighbor = (await client.query<{ id: string; ord: number }>(
        `SELECT id,ord FROM movies WHERE (ord,id) ${previous ? '<' : '>'} ($1,$2) ORDER BY ord ${previous ? 'DESC' : 'ASC'},id ${previous ? 'DESC' : 'ASC'} LIMIT 1`,
        [current.ord, current.id],
      )).rows[0];
      if (!neighbor) { await client.query('COMMIT'); return { ok: true }; }
      if (neighbor.ord === current.ord) {
        await client.query('WITH ranks AS MATERIALIZED (SELECT id,ROW_NUMBER() OVER(ORDER BY ord,id)-1 n FROM movies) UPDATE movies SET ord=ranks.n FROM ranks WHERE ranks.id=movies.id');
        current = (await client.query<{ id: string; ord: number }>('SELECT id,ord FROM movies WHERE id=$1', [current.id])).rows[0]!;
        neighbor = (await client.query<{ id: string; ord: number }>('SELECT id,ord FROM movies WHERE id=$1', [neighbor.id])).rows[0]!;
      }
      await client.query('UPDATE movies SET ord=$1 WHERE id=$2', [neighbor.ord, current.id]);
      await client.query('UPDATE movies SET ord=$1 WHERE id=$2', [current.ord, neighbor.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    clearHomeCache();
    await touchCatalog();
    return { ok: true };
  });

  app.post('/api/admin/upload', async (req) => {
    await requireAdmin(req);
    const raw = req.body instanceof Buffer ? req.body : Buffer.alloc(0);
    if (!raw.length) throw new InputError('未收到文件内容');
    return { path: await saveImage(raw) };
  });

  /* ---- metadata ---- */
  app.get('/api/admin/meta/search', async (req) => {
    await requireAdmin(req);
    const q = sp(req);
    const query = String(q.get('q') ?? '').trim().slice(0, 80);
    const type = q.get('type') === 'series' ? 'series' : 'movie';
    if (!query) throw new InputError('请输入片名关键词');
    let data: { metas?: Record<string, unknown>[] };
    try {
      data = await fetchJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(query)}.json`) as typeof data;
    } catch {
      throw new InputError('资料源连接失败，请稍后重试', 502);
    }
    const results = (data?.metas ?? []).slice(0, 8).map(m => ({
      imdbId: m.id,
      name: String(m.name ?? '').slice(0, 150),
      year: String(m.releaseInfo ?? '').match(/\d{4}/)?.[0] ?? '',
      poster: typeof m.poster === 'string' && m.poster.startsWith('https://') ? m.poster : '',
      genres: Array.isArray(m.genres) ? (m.genres as string[]).slice(0, 4) : [],
      rating: m.imdbRating ? String(m.imdbRating).slice(0, 4) : '',
    }));
    return { results };
  });

  app.post('/api/admin/meta/apply', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { imdbId?: string; type?: string };
    const type = body.type === 'series' ? 'series' : 'movie';
    const imdbId = String(body.imdbId ?? '').trim();
    if (!/^(tt)?\d{5,12}$/.test(imdbId)) throw new InputError('IMDb ID 格式无效');
    const ttId = imdbId.startsWith('tt') ? imdbId : 'tt' + imdbId;
    let meta: Record<string, unknown> | undefined;
    try {
      const data = await fetchJson(`${CINEMETA}/meta/${type}/${ttId}.json`) as { meta?: Record<string, unknown> };
      meta = data?.meta;
    } catch {
      throw new InputError('资料源连接失败，请稍后重试', 502);
    }
    if (!meta) throw new InputError('未找到该影片资料', 404);
    let posterPath = '';
    if (typeof meta.poster === 'string') { try { posterPath = await downloadPoster(meta.poster); } catch { posterPath = ''; } }
    const year = String(meta.releaseInfo ?? '').match(/\d{4}/)?.[0] ?? '';
    const runtime = String(meta.runtime ?? '').match(/\d+/)?.[0] ?? '';
    const director = Array.isArray(meta.director) ? (meta.director as string[]).slice(0, 3).join('、') : String(meta.director ?? '').slice(0, 100);
    return {
      movie: {
        id: `imdb:${ttId}`,
        title: String(meta.name ?? '').slice(0, 100),
        year: year ? Number(year) : undefined,
        channel: type === 'series' ? 'tv' : 'movie',
        genres: Array.isArray(meta.genres) ? (meta.genres as string[]).slice(0, 8).join('、') : '',
        summary: String(meta.description ?? '').slice(0, 2000),
        director,
        runtime: runtime ? Number(runtime) : undefined,
        poster: posterPath,
        source: '资料 / Cinemeta',
        sourceUrl: `https://www.imdb.com/title/${ttId}`,
      },
    };
  });

  /* ---- comic sources ---- */
  app.get('/api/admin/comic/sources', async (req) => {
    await requireAdmin(req);
    return { items: await listComicSources() };
  });

  app.post('/api/admin/comic/sources', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { source?: Record<string, unknown> };
    const input = body.source ?? {};
    if (input.trusted !== true) throw new InputError('请确认该脚本来自可信来源');
    try {
      return { source: await importComicSource({ name: input.name as string, script: input.script as string, scriptUrl: input.scriptUrl as string, enabled: input.enabled !== false }) };
    } catch (error) {
      throw new InputError((error as Error).message || '导入失败');
    }
  });

  app.post('/api/admin/comic/repo', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { url?: string; trusted?: boolean };
    if (body.trusted !== true) throw new InputError('请确认该仓库来源可信');
    const url = String(body.url ?? '').trim();
    if (!url) throw new InputError('请填写仓库 index.json 地址');
    try { return await importComicRepo(url); } catch (error) { throw new InputError((error as Error).message || '仓库导入失败'); }
  });

  app.post('/api/admin/comic/sources/enabled', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { ids?: unknown; enabled?: unknown };
    try { return await setComicSourcesEnabled(body.ids, body.enabled); }
    catch (error) {
      const status = (error as { status?: number }).status;
      throw new InputError((error as Error).message || '批量设置来源失败', status && [400, 404, 409].includes(status) ? status : 503);
    }
  });

  app.post('/api/admin/comic/sources/check', async (req) => {
    await requireAdmin(req);
    try { return await startComicSourceCheck(); }
    catch (error) {
      const status = (error as { status?: number }).status;
      throw new InputError((error as Error).message || '无法启动漫画源检测', status && [400, 404, 409, 410].includes(status) ? status : 503);
    }
  });

  app.get('/api/admin/comic/sources/check/:id', async (req) => {
    await requireAdmin(req);
    try { return await getComicSourceCheck(decodeURIComponent((req.params as { id: string }).id)); }
    catch (error) {
      const status = (error as { status?: number }).status;
      throw new InputError((error as Error).message || '漫画源检测操作失败', status && [400, 404, 409, 410].includes(status) ? status : 503);
    }
  });

  app.post('/api/admin/comic/sources/check/:id/apply', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { action?: string; ids?: string[] };
    try {
      const id = decodeURIComponent((req.params as { id: string }).id);
      return await (Object.hasOwn(body, 'ids') ? applyComicSourceCheck(id, String(body.action), body.ids) : applyComicSourceCheck(id, String(body.action)));
    } catch (error) {
      const status = (error as { status?: number }).status;
      throw new InputError((error as Error).message || '漫画源检测操作失败', status && [400, 404, 409, 410].includes(status) ? status : 503);
    }
  });

  app.post('/api/admin/comic/sources/:id/test', async (req) => {
    await requireAdmin(req);
    try { return { ok: true, ...(await testComicSource(decodeURIComponent((req.params as { id: string }).id)) as object) }; }
    catch (error) { throw new InputError((error as Error).message || '连接失败', 502); }
  });

  app.delete('/api/admin/comic/sources/:id', async (req) => {
    await requireAdmin(req);
    await deleteComicSource(decodeURIComponent((req.params as { id: string }).id));
    return { ok: true };
  });

  app.post('/api/admin/comic/sources/:id/enabled', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { enabled?: boolean };
    try {
      const source = await setComicSourceEnabled(decodeURIComponent((req.params as { id: string }).id), body.enabled);
      if (!source) throw new InputError('来源不存在', 404);
      return { source };
    } catch (error) {
      const status = (error as { status?: number }).status;
      throw new InputError((error as Error).message || '设置来源失败', status && [400, 404, 409].includes(status) ? status : 503);
    }
  });

  app.get('/api/admin/comic/shelves', async (req) => {
    await requireAdmin(req);
    return comicShelfStatus();
  });

  app.post('/api/admin/comic/shelves/build', async (req, reply) => {
    await requireAdmin(req);
    buildComicShelfSnapshot({ reason: 'manual' }).catch(error => console.error('[comic-shelves] 手动抓取失败:', (error as Error)?.message ?? error));
    reply.code(202);
    return { started: true, status: await comicShelfStatus() };
  });

  app.post('/api/admin/comic/shelves/publish', async (req, reply) => {
    await requireAdmin(req);
    const result = await publishComicShelfSnapshot() as { ok: boolean };
    reply.code(result.ok ? 200 : 409);
    return result;
  });

  /* ---- reading (novel) sources ---- */
  app.get('/api/admin/reading/sources', async (req) => {
    await requireAdmin(req);
    const { rows } = await db().query<ReadingSourceRecord>('SELECT * FROM reading_sources ORDER BY kind, created_at');
    return {
      items: rows.map(row => ({
        id: row.id, name: row.name, kind: row.kind, engine: row.engine,
        enabled: !!row.enabled, config: row.config, updatedAt: Number(row.updated_at),
      })),
    };
  });

  app.post('/api/admin/reading/sources', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { legadoUrl?: string; legado?: unknown; source?: Record<string, unknown> };
    let prepared;
    try {
      if (body.legadoUrl !== undefined && (body.legado !== undefined || body.source !== undefined)) throw new Error('JSON 地址与书源内容请二选一');
      if (body.legadoUrl !== undefined) {
        const target = checkedUrl(body.legadoUrl);
        const result = await fetchLegadoText(target, { maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000 }) as { text: string };
        prepared = prepareLegadoImport(result.text);
      } else if (body.legado !== undefined) {
        prepared = prepareLegadoImport(body.legado);
      } else {
        prepared = { batch: false, total: 1, sources: [validateSource(body.source ?? {})], errors: [], disabled: 0 };
      }
    } catch (error) { throw new InputError((error as Error).message); }
    if (!prepared.sources.length) throw new InputError(prepared.errors[0]?.error ?? '没有可导入的书源');
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['reading-source-import']);
      const result = await saveLegadoImport(client, prepared, { requestedId: String(body.source?.id ?? '').trim() });
      await client.query('COMMIT');
      return prepared.batch ? result : { ...result, source: result.sources[0] };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  });

  app.delete('/api/admin/reading/sources/:id', async (req) => {
    await requireAdmin(req);
    const id = decodeURIComponent((req.params as { id: string }).id);
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM reading_entries WHERE source_id=$1', [id]);
      await client.query('DELETE FROM reading_sources WHERE id=$1', [id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    return { ok: true };
  });

  app.post('/api/admin/reading/sources/:id/enabled', async (req) => {
    await requireAdmin(req);
    const body = (req.body ?? {}) as { enabled?: unknown };
    if (typeof body.enabled !== 'boolean') throw new InputError('enabled 必须为布尔值');
    const id = decodeURIComponent((req.params as { id: string }).id);
    const { rows } = await db().query<{ id: string; config: { importError?: string } }>(
      "SELECT id,config FROM reading_sources WHERE id=$1 AND kind='novel'", [id],
    );
    const row = rows[0];
    if (!row) throw new InputError('小说来源不存在', 404);
    if (body.enabled && row.config?.importError) throw new InputError('该书源规则尚不兼容，请修正后重新导入：' + row.config.importError, 409);
    await db().query('UPDATE reading_sources SET enabled=$1,updated_at=$2 WHERE id=$3', [body.enabled, Date.now(), id]);
    return { ok: true };
  });

  app.post('/api/admin/reading/sources/:id/test', async (req) => {
    await requireAdmin(req);
    const id = decodeURIComponent((req.params as { id: string }).id);
    const { rows } = await db().query<ReadingSourceRecord>('SELECT * FROM reading_sources WHERE id=$1', [id]);
    const row = rows[0];
    if (!row) throw new InputError('来源不存在', 404);
    try { return { ok: true, ...(await probeSource(row)) }; }
    catch (error) { throw new InputError((error as Error).message || '连接失败', 502); }
  });
}
