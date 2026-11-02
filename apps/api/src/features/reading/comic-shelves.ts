/** Comic home shelves: weekly per-source genre snapshots. Frontend reads only the active batch. */

import type { FastifyInstance } from 'fastify';
import { env } from '../../config.js';
import { db } from '../../db/index.js';
import {
  listComicCategoryGroups, fetchSourceGenreWorks, exportVirtualRecord, browseComicSources, configureShelfRestore,
} from './comic-sources.js';
import { clusterShelfGenres, planSourceTasks, weekBuildAnchor, nextWeekBuild, comicGenreMatchKey } from './comic-shelf-genres.mjs';

const ALL_SHELF = '__all__';
const BUILD_HOUR = 4;
const ITEMS_PER_SHELF = 12;
const SOURCE_CONCURRENCY = 4;
const MAX_SOURCE_FAILURES = 2;
const SOURCE_BUDGET = 12 * 60 * 1000;
const FETCH_TIMEOUT = 12 * 1000;
const BUILD_DEADLINE = 100 * 60 * 1000;
const BOOT_DELAY = 12 * 1000;
const ACTIVE_CACHE_TTL = 60 * 1000;
const INDEX_TTL = 60 * 1000;

interface BatchRow { id: number; status: string; published_at: number | null; finished_at: number | null; started_at: number; shelf_count: number; item_count: number; message: string; reason: string }

let activeCache: { batch: BatchRow | null; expires: number } | null = null;
let building: Promise<unknown> | null = null;
let publishing: Promise<unknown> | null = null;
let started = false;
const indexCache = new Map<string, { at: number; value: unknown }>();

export function clearComicShelfIndexCache(): void { indexCache.clear(); }

async function activeBatch(): Promise<BatchRow | null> {
  if (activeCache && activeCache.expires > Date.now()) return activeCache.batch;
  const { rows } = await db().query<BatchRow>(
    'SELECT b.* FROM comic_shelf_state s JOIN comic_shelf_batches b ON b.id=s.active_batch WHERE s.id=1',
  );
  activeCache = { batch: rows[0] ?? null, expires: Date.now() + ACTIVE_CACHE_TTL };
  return activeCache.batch;
}

export interface ComicShelfIndex {
  batch: number;
  refreshedAt: number;
  stale: boolean;
  fallback?: boolean;
  shelves: { genre: string; name: string; count: number }[];
}

export async function readComicShelfIndex({ source = '' } = {}): Promise<ComicShelfIndex> {
  const cacheKey = String(source || '');
  const hit = indexCache.get(cacheKey);
  if (hit && Date.now() - hit.at < INDEX_TTL) return hit.value as ComicShelfIndex;
  const batch = await activeBatch();
  if (!batch) return { batch: 0, refreshedAt: 0, stale: true, shelves: [] };
  const rows = source
    ? (await db().query<{ genre: string; name: string; count: number }>(
      'SELECT genre,name,item_count AS count FROM comic_shelves WHERE batch_id=$1 AND source_id=$2 AND item_count>0 ORDER BY ord,genre',
      [batch.id, source],
    )).rows
    : (await db().query<{ genre: string; name: string; count: number }>(
      `SELECT genre, MIN(name) AS name, MAX(item_count) AS count FROM (
         SELECT genre, name, ord, item_count FROM comic_shelves WHERE batch_id=$1
       ) s GROUP BY genre ORDER BY MIN(ord), genre`,
      [batch.id],
    )).rows;
  const refreshedAt = Number(batch.published_at ?? batch.finished_at ?? batch.started_at ?? 0);
  if (source && !rows.length) {
    const value: ComicShelfIndex = { batch: Number(batch.id), refreshedAt, stale: false, fallback: true, shelves: [{ genre: ALL_SHELF, name: '全部作品', count: 0 }] };
    indexCache.set(cacheKey, { at: Date.now(), value });
    return value;
  }
  const value: ComicShelfIndex = {
    batch: Number(batch.id),
    refreshedAt,
    stale: false,
    shelves: rows.map(row => ({ genre: row.genre, name: row.name, count: Number(row.count) })),
  };
  indexCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

export async function readComicShelfGenreMap(genre: string): Promise<{ genre: string; sources: Record<string, string[]> }> {
  const name = String(genre || '').trim();
  const empty = { genre: name, sources: {} as Record<string, string[]> };
  if (!name) return empty;
  const batch = await activeBatch();
  if (!batch) return empty;
  let rows = (await db().query<{ source_id: string; name: string }>(
    'SELECT source_id,name FROM comic_shelves WHERE batch_id=$1 AND genre=$2', [batch.id, name],
  )).rows;
  if (!rows.length) {
    const wanted = comicGenreMatchKey(name);
    if (!wanted) return empty;
    rows = (await db().query<{ genre: string; source_id: string; name: string }>(
      'SELECT genre,source_id,name FROM comic_shelves WHERE batch_id=$1', [batch.id],
    )).rows.filter(row => comicGenreMatchKey(row.genre) === wanted);
  }
  const sources: Record<string, string[]> = {};
  for (const row of rows) {
    if (!row.source_id || !row.name) continue;
    (sources[row.source_id] ??= []).push(row.name);
  }
  return { genre: name, sources };
}

export interface ComicShelfResult {
  genre: string;
  name: string;
  count: number;
  refreshedAt: number;
  source: string;
  live?: boolean;
  items: unknown[];
}

export async function readComicShelfItems(genre: string, { source = '' } = {}): Promise<ComicShelfResult | null> {
  const batch = await activeBatch();
  if (!batch) return null;
  const name = String(genre || '');
  if (source && name === ALL_SHELF) {
    try {
      const data = (await browseComicSources(source, { pageSize: 24, progressive: false })) as { items?: unknown[] };
      const live = (data.items ?? []).slice(0, ITEMS_PER_SHELF);
      if (!live.length) throw new Error('empty');
      return { genre: ALL_SHELF, name: '全部作品', count: live.length, refreshedAt: 0, source, live: true, items: live };
    } catch {
      throw Object.assign(new Error('该源暂时不可用：分类与推荐都没有返回内容，换一个源或稍后重试'), { status: 503 });
    }
  }
  const rows = source
    ? (await db().query<{ snapshot: { work?: { id?: string } } }>(
      'SELECT snapshot FROM comic_shelf_items WHERE batch_id=$1 AND source_id=$2 AND genre=$3 ORDER BY ord LIMIT 36',
      [batch.id, source, name],
    )).rows
    : (await db().query<{ snapshot: { work?: { id?: string } } }>(
      'SELECT snapshot FROM comic_shelf_items WHERE batch_id=$1 AND genre=$2 ORDER BY ord,source_id LIMIT 120',
      [batch.id, name],
    )).rows;
  const items: unknown[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const work = row.snapshot?.work;
    if (!work?.id || seen.has(work.id)) continue;
    seen.add(work.id);
    items.push(work);
    if (items.length >= ITEMS_PER_SHELF) break;
  }
  if (!items.length) return null;
  const meta = (await db().query<{ name: string | null; count: number | null }>(
    'SELECT MIN(name) AS name, MAX(item_count) AS count FROM comic_shelves WHERE batch_id=$1 AND genre=$2', [batch.id, name],
  )).rows[0];
  return {
    genre: name,
    name: meta?.name ?? name,
    count: Math.max(Number(meta?.count ?? 0), items.length),
    refreshedAt: Number(batch.published_at ?? 0),
    source: source || '',
    items,
  };
}

export async function readComicShelfRandom({ source = '', limit = 60 } = {}): Promise<unknown[] | null> {
  const batch = await activeBatch();
  if (!batch) return null;
  const size = Math.min(Math.max(Number(limit) || 60, 1), 120);
  const rows = source
    ? (await db().query<{ snapshot: { work?: { id?: string } } }>(
      'SELECT snapshot FROM comic_shelf_items WHERE batch_id=$1 AND source_id=$2 ORDER BY random() LIMIT $3', [batch.id, source, size],
    )).rows
    : (await db().query<{ snapshot: { work?: { id?: string } } }>(
      'SELECT snapshot FROM comic_shelf_items WHERE batch_id=$1 ORDER BY random() LIMIT $2', [batch.id, size],
    )).rows;
  const items: unknown[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const work = row.snapshot?.work;
    if (!work?.id || seen.has(work.id)) continue;
    seen.add(work.id);
    items.push(work);
  }
  return items.length >= 6 ? items : null;
}

export async function restoreComicShelfWork(workId: string): Promise<Record<string, unknown> | null> {
  const { rows } = await db().query<{ snapshot: Record<string, unknown> }>(
    'SELECT snapshot FROM comic_shelf_items WHERE work_id=$1 ORDER BY batch_id DESC LIMIT 1', [String(workId || '')],
  );
  return rows[0]?.snapshot ?? null;
}

configureShelfRestore(restoreComicShelfWork);

export async function removeComicShelfSources(ids: unknown): Promise<number> {
  const targets = (Array.isArray(ids) ? ids : []).filter((id): id is string => typeof id === 'string' && !!id);
  if (!targets.length) return 0;
  const client = await db().pool.connect();
  let removed = 0;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['comic-shelves']);
    const result = await client.query('DELETE FROM comic_shelf_items WHERE source_id = ANY($1)', [targets]);
    removed = result.rowCount ?? 0;
    await client.query(`UPDATE comic_shelves shelf SET item_count=(
      SELECT count(*) FROM comic_shelf_items item
      WHERE item.batch_id=shelf.batch_id AND item.source_id=shelf.source_id AND item.genre=shelf.genre)`);
    await client.query('DELETE FROM comic_shelves WHERE item_count=0');
    await refreshBatchTotals(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  activeCache = null;
  clearComicShelfIndexCache();
  return removed;
}

type Client = { query: (sql: string, values?: unknown[]) => Promise<{ rowCount: number | null }> };

async function refreshBatchTotals(client: Client): Promise<void> {
  await client.query(`UPDATE comic_shelf_batches batch SET
    shelf_count=(SELECT count(DISTINCT genre) FROM comic_shelves shelf WHERE shelf.batch_id=batch.id),
    item_count=(SELECT coalesce(sum(item_count),0) FROM comic_shelves shelf WHERE shelf.batch_id=batch.id)`);
}

async function batchTotals(batchId: number, client: Client = db().pool): Promise<{ shelves: number; items: number }> {
  const { rows } = await (client as unknown as { query: (s: string, v?: unknown[]) => Promise<{ rows: { c: number; n: number }[] }> })
    .query('SELECT count(DISTINCT genre)::int AS c, coalesce(sum(item_count),0)::int AS n FROM comic_shelves WHERE batch_id=$1', [batchId]);
  return { shelves: Number(rows[0]?.c ?? 0), items: Number(rows[0]?.n ?? 0) };
}

async function saveShelf(batchId: number, sourceId: string, genre: { genre: string; name: string; ord: number }, records: Record<string, unknown>[]): Promise<void> {
  const client = await db().pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['comic-shelves:' + batchId]);
    await client.query(
      `INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(batch_id,source_id,genre) DO UPDATE SET name=excluded.name,ord=excluded.ord,item_count=excluded.item_count,refreshed_at=excluded.refreshed_at`,
      [batchId, sourceId, genre.genre, genre.name, genre.ord, records.length, Date.now()],
    );
    for (const [index, record] of records.entries()) {
      await client.query(
        `INSERT INTO comic_shelf_items(batch_id,source_id,genre,ord,work_id,snapshot) VALUES($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT(batch_id,source_id,genre,work_id) DO UPDATE SET ord=excluded.ord,snapshot=excluded.snapshot`,
        [batchId, sourceId, genre.genre, index, record.workId, JSON.stringify(record)],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

export function buildComicShelfSnapshot({ reason = 'manual', limit = 0 } = {}): Promise<unknown> {
  if (building) return building;
  building = runBuild(reason, limit).finally(() => { building = null; });
  return building;
}

async function runBuild(reason: string, limit: number): Promise<{ ok: boolean; [k: string]: unknown }> {
  const startedAt = Date.now();
  const created = await db().query<{ id: number }>(
    `INSERT INTO comic_shelf_batches(reason,status,started_at) VALUES($1,'building',$2) RETURNING id`, [reason, startedAt],
  );
  const batchId = Number(created.rows[0]!.id);
  const errors: string[] = [];
  try {
    const groups = await listComicCategoryGroups() as { items: unknown[]; bySource: Record<string, unknown[]>; errors?: string[] };
    errors.push(...(groups.errors ?? []));
    let genres = (clusterShelfGenres(groups.items) as unknown as { genre: string; name: string; ord: number }[]);
    if (limit > 0) genres = genres.slice(0, limit);
    if (!genres.length) throw new Error('漫画源没有返回可用的题材分类');
    const tasks = planSourceTasks(genres, groups.bySource) as { sourceId: string; picks: { genre: string; name: string; ord: number }[] }[];
    if (!tasks.length) throw new Error('没有可抓取的源内分类');
    const deadline = startedAt + BUILD_DEADLINE;
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        if (index >= tasks.length) return;
        const task = tasks[index]!;
        let failures = 0;
        const sourceDeadline = Math.min(deadline, Date.now() + SOURCE_BUDGET);
        for (const pick of task.picks) {
          if (Date.now() > deadline) { if (errors.length < 40) errors.push('抓取时间已到，剩余内容留待下一次刷新'); return; }
          if (Date.now() > sourceDeadline) { if (errors.length < 40) errors.push(`${task.sourceId}：本轮用时已到，跳过剩余题材`); break; }
          if (failures >= MAX_SOURCE_FAILURES) { if (errors.length < 40) errors.push(`${task.sourceId}：连续失败，跳过剩余题材`); break; }
          try {
            const works = await fetchSourceGenreWorks(task.sourceId, pick.name, { limit: ITEMS_PER_SHELF, timeout: FETCH_TIMEOUT });
            const records = works.map(work => exportVirtualRecord(work.id)).filter(Boolean) as Record<string, unknown>[];
            if (!records.length) continue;
            await saveShelf(batchId, task.sourceId, pick, records);
            failures = 0;
          } catch (error) {
            failures++;
            if (errors.length < 40) errors.push(`${pick.genre}：${(error as Error)?.message || '读取失败'}`);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(SOURCE_CONCURRENCY, tasks.length) }, worker));
    const totals = await batchTotals(batchId);
    if (!totals.shelves) throw new Error('所有题材都没有抓到内容');
    const message = errors.slice(0, 8).join('；').slice(0, 1000);
    await db().query(
      `UPDATE comic_shelf_batches SET status='ready',finished_at=$1,shelf_count=$2,item_count=$3,message=$4 WHERE id=$5`,
      [Date.now(), totals.shelves, totals.items, message, batchId],
    );
    const published = await publishComicShelfSnapshot({ batch: batchId }) as { ok: boolean; error?: string };
    return { ok: true, batch: batchId, shelves: totals.shelves, items: totals.items, tasks: tasks.length, errors, published: !!published.ok, publishError: published.ok ? '' : published.error };
  } catch (error) {
    const message = String((error as Error)?.message ?? error).slice(0, 1000);
    await db().query(`UPDATE comic_shelf_batches SET status='failed',finished_at=$1,message=$2 WHERE id=$3`, [Date.now(), message, batchId]).catch(() => {});
    return { ok: false, batch: batchId, error: message, errors };
  }
}

export function publishComicShelfSnapshot({ batch = null }: { batch?: number | null } = {}): Promise<unknown> {
  if (publishing) return publishing;
  publishing = runPublish(batch).finally(() => { publishing = null; });
  return publishing;
}

async function runPublish(batchId: number | null = null): Promise<{ ok: boolean; error?: string; [k: string]: unknown }> {
  const target = batchId
    ? (await db().query<BatchRow>('SELECT * FROM comic_shelf_batches WHERE id=$1', [Number(batchId)])).rows[0]
    : (await db().query<BatchRow>("SELECT * FROM comic_shelf_batches WHERE status='ready' ORDER BY id DESC LIMIT 1")).rows[0];
  if (!target) return { ok: false, error: '没有可发布的货架批次' };
  if (target.status !== 'ready' && target.status !== 'active') return { ok: false, error: '该批次尚未抓取完成' };
  const state = (await db().query<{ active_batch: number | null }>('SELECT active_batch FROM comic_shelf_state WHERE id=1')).rows[0];
  const previous = Number(state?.active_batch ?? 0);
  if (previous === Number(target.id)) return { ok: true, batch: Number(target.id), published: false };
  const before = await batchTotals(target.id);
  if (!before.shelves) return { ok: false, error: '该批次没有可用题材' };
  const client = await db().pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['comic-shelves']);
    if (previous) {
      await client.query(
        `INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at)
         SELECT $1, source_id,genre,name,ord,item_count,refreshed_at FROM comic_shelves old
         WHERE old.batch_id=$2 AND NOT EXISTS (
           SELECT 1 FROM comic_shelves cur WHERE cur.batch_id=$1 AND cur.source_id=old.source_id AND cur.genre=old.genre)`,
        [target.id, previous],
      );
      await client.query(
        `INSERT INTO comic_shelf_items(batch_id,source_id,genre,ord,work_id,snapshot)
         SELECT $1, source_id,genre,ord,work_id,snapshot FROM comic_shelf_items old
         WHERE old.batch_id=$2 AND NOT EXISTS (
           SELECT 1 FROM comic_shelf_items cur WHERE cur.batch_id=$1 AND cur.source_id=old.source_id AND cur.genre=old.genre)`,
        [target.id, previous],
      );
      await client.query("UPDATE comic_shelf_batches SET status='superseded' WHERE id=$1", [previous]);
    }
    const merged = await batchTotals(target.id, client);
    await client.query(
      `WITH ranked AS (
         SELECT genre, ROW_NUMBER() OVER (ORDER BY ord, genre) - 1 AS position
         FROM (SELECT genre, MIN(ord) AS ord FROM comic_shelves WHERE batch_id=$1 GROUP BY genre) distinct_genre
       ) UPDATE comic_shelves shelf SET ord=ranked.position FROM ranked
       WHERE shelf.batch_id=$1 AND shelf.genre=ranked.genre`,
      [target.id],
    );
    await client.query(
      `UPDATE comic_shelf_batches SET status='active',published_at=$1,shelf_count=$2,item_count=$3 WHERE id=$4`,
      [Date.now(), merged.shelves, merged.items, target.id],
    );
    await client.query(
      `INSERT INTO comic_shelf_state(id,active_batch,updated_at) VALUES(1,$1,$2)
       ON CONFLICT(id) DO UPDATE SET active_batch=excluded.active_batch,updated_at=excluded.updated_at`,
      [target.id, Date.now()],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  activeCache = null;
  clearComicShelfIndexCache();
  await db().query('DELETE FROM comic_shelf_batches WHERE id<>$1', [target.id]).catch(() => {});
  const finalTotals = await batchTotals(target.id);
  return { ok: true, batch: Number(target.id), shelves: finalTotals.shelves, items: finalTotals.items, published: true };
}

export async function comicShelfStatus(): Promise<unknown> {
  const active = (await db().query<{ active_batch: number | null; status: string; published_at: number | null; shelf_count: number | null; item_count: number | null; finished_at: number | null }>(
    `SELECT s.active_batch,b.status,b.published_at,b.shelf_count,b.item_count,b.finished_at
     FROM comic_shelf_state s LEFT JOIN comic_shelf_batches b ON b.id=s.active_batch WHERE s.id=1`,
  )).rows[0];
  const latest = (await db().query<BatchRow>(
    `SELECT id,status,reason,started_at,finished_at,published_at,shelf_count,item_count,message
     FROM comic_shelf_batches ORDER BY id DESC LIMIT 1`,
  )).rows[0];
  return {
    active: active?.active_batch
      ? {
        batch: Number(active.active_batch), status: active.status, publishedAt: Number(active.published_at ?? 0),
        shelves: Number(active.shelf_count ?? 0), items: Number(active.item_count ?? 0), finishedAt: Number(active.finished_at ?? 0),
      }
      : null,
    latest: latest
      ? {
        batch: Number(latest.id), status: latest.status, reason: latest.reason,
        startedAt: Number(latest.started_at ?? 0), finishedAt: Number(latest.finished_at ?? 0),
        publishedAt: Number(latest.published_at ?? 0), shelves: Number(latest.shelf_count ?? 0),
        items: Number(latest.item_count ?? 0), message: latest.message || '',
      }
      : null,
    building: !!building,
    publishing: !!publishing,
  };
}

const WEEKDAY = 1;
const RETRY_OFFSET = 2 * 60 * 60 * 1000;
const WEEK_OPTIONS = { weekday: WEEKDAY, hour: BUILD_HOUR };
const atWeekBuild = (reference = Date.now()): number => weekBuildAnchor(reference, WEEK_OPTIONS);
const nextWeekly = (): number => nextWeekBuild(Date.now(), WEEK_OPTIONS);

async function refreshedThisWeek(): Promise<boolean> {
  const active = await activeBatch();
  return !!active && Number(active.published_at ?? 0) >= atWeekBuild();
}

async function bootstrap(): Promise<void> {
  try {
    const active = await activeBatch();
    if (!active) { await buildComicShelfSnapshot({ reason: 'bootstrap' }); return; }
    if (Date.now() >= atWeekBuild() && !(await refreshedThisWeek())) await buildComicShelfSnapshot({ reason: 'boot' });
  } catch (error) {
    console.error('[comic-shelves] 启动检查失败:', (error as Error)?.message ?? error);
  }
}

export function startComicShelfScheduler(_app?: FastifyInstance): void {
  if (started || env().YINGJI_READ_ONLY === '1') return;
  started = true;
  const scheduleWeekly = (offset: number, action: () => Promise<unknown>): void => {
    const delay = Math.max(1000, Math.min(nextWeekly() + offset - Date.now(), 2_147_483_647));
    const timer = setTimeout(async () => {
      try { await action(); } catch (error) { console.error('[comic-shelves] 定时任务失败:', (error as Error)?.message ?? error); }
      scheduleWeekly(offset, action);
    }, delay);
    timer.unref?.();
  };
  scheduleWeekly(0, () => buildComicShelfSnapshot({ reason: 'weekly' }));
  scheduleWeekly(RETRY_OFFSET, async () => {
    if (await refreshedThisWeek()) return;
    await buildComicShelfSnapshot({ reason: 'weekly-retry' });
  });
  const boot = setTimeout(bootstrap, BOOT_DELAY);
  boot.unref?.();
  console.log('[comic-shelves] 每周一 04:00 按源抓取全部题材入库并切换，06:00 兜底重试');
}
