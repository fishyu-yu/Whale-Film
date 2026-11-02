/** Catalog routes: /api/movies, /api/search, /api/filters, /api/home, /api/movies/:id, /api/watched. */

import type { FastifyInstance } from 'fastify';
import { db } from '../db/index.js';
import { card, filters, home, queryMovies, rowToMovie, type MovieRow } from '../lib/catalog.js';
import { InputError } from '../lib/input.js';
import { currentUser } from '../auth/session.js';

const PUBLIC_CACHE = { 'Cache-Control': 'public, max-age=0, s-maxage=15, stale-while-revalidate=30' };

function sp(req: { url: string }): URLSearchParams {
  return new URL(req.url, 'http://localhost').searchParams;
}

async function watchedItems(userId: string): Promise<{ id: string; at: number }[]> {
  const { rows } = await db().query<{ id: string; at: number }>(
    'SELECT movie_id AS id,at FROM watched WHERE user_id=$1 ORDER BY at DESC,movie_id LIMIT 500',
    [userId],
  );
  return rows;
}

function checkedItems(items: unknown): { id: string; at: number }[] {
  if (!Array.isArray(items) || items.length > 500) throw new InputError('观影记录应为不超过500条的数组');
  return items.map(w => {
    const rec = w as { id?: unknown; at?: unknown };
    const id = String(rec?.id ?? '').trim();
    const at = Number(rec?.at);
    if (!id || id.length > 60 || !Number.isSafeInteger(at) || at < 0 || at > Date.now() + 86_400_000) {
      throw new InputError('观影记录无效');
    }
    return { id, at };
  });
}

export function registerCatalogRoutes(app: FastifyInstance): void {
  app.get('/api/movies', async (req, reply) => {
    const params = sp(req);
    const key = new URLSearchParams(params);
    key.sort();
    reply.header('Cache-Control', PUBLIC_CACHE['Cache-Control']);
    return queryMovies(params);
  });

  app.get('/api/search', async (req) => {
    const params = sp(req);
    if (!(params.get('q') ?? '').trim()) throw new InputError('请输入搜索词');
    params.set('pagination', 'cursor');
    params.set('pageSize', '40');
    const result = await queryMovies(params);
    return { results: result.items };
  });

  app.post('/api/movies/lookup', async (req) => {
    const body = (req.body ?? {}) as { ids?: unknown };
    if (!Array.isArray(body.ids) || body.ids.length > 500 || body.ids.some(id => typeof id !== 'string' || id.length > 60)) {
      throw new InputError('影片ID列表无效');
    }
    const ids = [...new Set(body.ids as string[])];
    const { rows } = await db().query<MovieRow>('SELECT * FROM movies m WHERE m.id=ANY($1::text[])', [ids]);
    return { items: rows.map(r => ({ ...card(r), py: r.py, pyAb: r.pyAb })) };
  });

  app.get('/api/filters', async (_req, reply) => {
    reply.header('Cache-Control', PUBLIC_CACHE['Cache-Control']);
    return filters();
  });

  app.get('/api/home', async (_req, reply) => {
    reply.header('Cache-Control', PUBLIC_CACHE['Cache-Control']);
    return home();
  });

  app.get('/api/movies/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { rows } = await db().query<MovieRow>('SELECT * FROM movies m WHERE m.id=$1', [id]);
    if (!rows[0]) throw new InputError('影片不存在', 404);
    return { movie: rowToMovie(rows[0]) };
  });

  app.get('/api/movies/:id/related', async (req) => {
    const { id } = req.params as { id: string };
    const { rows } = await db().query<MovieRow>('SELECT * FROM movies m WHERE m.id=$1', [id]);
    if (!rows[0]) throw new InputError('影片不存在', 404);
    const row = rows[0];
    const p = new URLSearchParams({ pagination: 'cursor', pageSize: '9', channel: row.channel });
    if (row.genres[0]) p.set('genre', row.genres[0]);
    const result = await queryMovies(p);
    return { items: (result.items as { id: string }[]).filter(m => m.id !== row.id).slice(0, 4) };
  });

  /* ---- watched ---- */
  app.get('/api/watched', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    return { items: await watchedItems(user.id) };
  });

  app.delete('/api/watched', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    await db().query('DELETE FROM watched WHERE user_id=$1', [user.id]);
    return { ok: true, items: await watchedItems(user.id) };
  });

  app.post('/api/watched/import', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    const body = (req.body ?? {}) as { items?: unknown; importId?: unknown };
    const items = checkedItems(body.items);
    const importId = String(body.importId ?? '');
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(importId)) throw new InputError('导入标识无效');
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['history:' + user.id]);
      const seen = await client.query('SELECT 1 FROM watched_imports WHERE user_id=$1 AND import_id=$2', [user.id, importId]);
      if (!seen.rowCount) {
        const merged = new Map<string, number>();
        for (const w of items) merged.set(w.id, Math.max(merged.get(w.id) ?? 0, w.at));
        const list = [...merged].map(([id, at]) => ({ id, at }));
        await client.query(
          `INSERT INTO watched(user_id,movie_id,at)
           SELECT $1,x.id,x.at FROM jsonb_to_recordset($2::jsonb) AS x(id text,at bigint) JOIN movies m ON m.id=x.id
           ON CONFLICT(user_id,movie_id) DO UPDATE SET at=GREATEST(watched.at,excluded.at)`,
          [user.id, JSON.stringify(list)],
        );
        await client.query(
          'DELETE FROM watched WHERE user_id=$1 AND movie_id IN (SELECT movie_id FROM watched WHERE user_id=$1 ORDER BY at DESC,movie_id OFFSET 500)',
          [user.id],
        );
        await client.query('INSERT INTO watched_imports(user_id,import_id) VALUES($1,$2)', [user.id, importId]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    return { ok: true, items: await watchedItems(user.id) };
  });

  app.put('/api/watched/:id', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    const { id } = req.params as { id: string };
    if (!id || id.length > 60) throw new InputError('影片ID无效');
    const client = await db().pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['history:' + user.id]);
      const info = await client.query(
        `INSERT INTO watched(user_id,movie_id,at) SELECT $1,id,$2 FROM movies WHERE id=$3 ON CONFLICT(user_id,movie_id) DO UPDATE SET at=excluded.at`,
        [user.id, Date.now(), id],
      );
      if (!info.rowCount) throw new InputError('影片不存在', 404);
      await client.query(
        'DELETE FROM watched WHERE user_id=$1 AND movie_id IN (SELECT movie_id FROM watched WHERE user_id=$1 ORDER BY at DESC,movie_id OFFSET 500)',
        [user.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    return { ok: true, items: await watchedItems(user.id) };
  });

  app.delete('/api/watched/:id', async (req) => {
    const user = await currentUser(req);
    if (!user) throw new InputError('未登录', 401);
    const { id } = req.params as { id: string };
    if (!id || id.length > 60) throw new InputError('影片ID无效');
    await db().query('DELETE FROM watched WHERE user_id=$1 AND movie_id=$2', [user.id, id]);
    return { ok: true, items: await watchedItems(user.id) };
  });
}
