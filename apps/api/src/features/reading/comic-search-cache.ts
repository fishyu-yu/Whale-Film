/** Comic search cache: query -> hit work snapshots, 30 days TTL, bounded. */

import crypto from 'node:crypto';
import { db } from '../../db/index.js';

const TTL = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 400;
const MAX_WORKS = 30_000;
const PRUNE_INTERVAL = 5 * 60 * 1000;

let prunedAt = 0;

export const searchCacheKey = (query: string, source = '', genre = ''): string =>
  crypto.createHash('sha256').update(JSON.stringify([String(query ?? ''), String(source ?? ''), String(genre ?? '')])).digest('hex').slice(0, 40);

interface SnapshotRecord { workId?: string; work?: unknown; [k: string]: unknown }

export async function readComicSearchCache(key: string): Promise<{ items: unknown[]; errors: string[]; warnings: string[]; total: number } | null> {
  const { rows } = await db().query<{ payload: { workIds?: unknown; errors?: unknown; warnings?: unknown; total?: unknown }; expires_at: number }>(
    'SELECT payload, expires_at FROM comic_search_cache WHERE key=$1', [String(key ?? '')],
  );
  const row = rows[0];
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    void db().query('DELETE FROM comic_search_cache WHERE key=$1', [String(key)]).catch(() => {});
    return null;
  }
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const workIds = Array.isArray(payload.workIds) ? (payload.workIds as unknown[]).filter((id): id is string => typeof id === 'string' && !!id) : [];
  if (!workIds.length) return null;
  const works = await db().query<{ work_id: string; snapshot: SnapshotRecord }>(
    'SELECT work_id, snapshot FROM comic_search_works WHERE work_id = ANY($1)', [workIds],
  );
  const byId = new Map(works.rows.map(work => [work.work_id, work.snapshot]));
  const items: unknown[] = [];
  for (const id of workIds) {
    const snapshot = byId.get(id);
    if (snapshot?.work) items.push(snapshot.work);
  }
  if (!items.length || items.length < workIds.length / 2) return null;
  void db().query('UPDATE comic_search_cache SET hits=hits+1 WHERE key=$1', [String(key)]).catch(() => {});
  return {
    items,
    errors: Array.isArray(payload.errors) ? (payload.errors as string[]) : [],
    warnings: Array.isArray(payload.warnings) ? (payload.warnings as string[]) : [],
    total: Number(payload.total) || items.length,
  };
}

export async function writeComicSearchCache(key: string, { query, source = '', genre = '', items = [], records = [], errors = [], warnings = [], total = 0 }: {
  query: string; source?: string; genre?: string; items?: unknown[]; records?: SnapshotRecord[]; errors?: string[]; warnings?: string[]; total?: number;
}): Promise<boolean> {
  const cleanRecords = records.filter(record => record?.workId && record?.work);
  if (!cleanRecords.length) return false;
  const now = Date.now();
  const expiresAt = now + TTL;
  const workIds = cleanRecords.map(record => record.workId as string);
  const payload = { workIds, errors: errors.slice(0, 12), warnings: warnings.slice(0, 6), total: Number(total) || items.length };
  const client = await db().pool.connect();
  try {
    await client.query('BEGIN');
    for (const record of cleanRecords) {
      await client.query(
        `INSERT INTO comic_search_works(work_id,snapshot,expires_at) VALUES($1,$2::jsonb,$3)
         ON CONFLICT(work_id) DO UPDATE SET snapshot=excluded.snapshot, expires_at=excluded.expires_at`,
        [record.workId, JSON.stringify(record), expiresAt],
      );
    }
    await client.query(
      `INSERT INTO comic_search_cache(key,query,source,genre,payload,item_count,created_at,expires_at)
       VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
       ON CONFLICT(key) DO UPDATE SET query=excluded.query,source=excluded.source,genre=excluded.genre,
         payload=excluded.payload,item_count=excluded.item_count,created_at=excluded.created_at,expires_at=excluded.expires_at`,
      [String(key), String(query ?? '').slice(0, 100), String(source ?? ''), String(genre ?? ''), JSON.stringify(payload), workIds.length, now, expiresAt],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  await pruneSearchCache(now).catch(error => console.error('[comic-search] 清理缓存失败:', (error as Error).message));
  return true;
}

export async function readComicSearchWork(workId: string): Promise<SnapshotRecord | null> {
  const { rows } = await db().query<{ snapshot: SnapshotRecord; expires_at: number }>(
    'SELECT snapshot, expires_at FROM comic_search_works WHERE work_id=$1', [String(workId ?? '')],
  );
  const row = rows[0];
  if (!row || Number(row.expires_at) <= Date.now()) return null;
  return row.snapshot;
}

export async function clearComicSearchCache(): Promise<boolean> {
  await db().query('DELETE FROM comic_search_cache');
  await db().query('DELETE FROM comic_search_works');
  return true;
}

async function pruneSearchCache(now: number): Promise<void> {
  if (now - prunedAt < PRUNE_INTERVAL) return;
  prunedAt = now;
  await db().query('DELETE FROM comic_search_cache WHERE expires_at<$1', [now]);
  await db().query('DELETE FROM comic_search_works WHERE expires_at<$1', [now]);
  await db().query('DELETE FROM comic_search_cache WHERE key IN (SELECT key FROM comic_search_cache ORDER BY created_at DESC OFFSET $1)', [MAX_ENTRIES]);
  await db().query('DELETE FROM comic_search_works WHERE work_id IN (SELECT work_id FROM comic_search_works ORDER BY expires_at DESC OFFSET $1)', [MAX_WORKS]);
}
