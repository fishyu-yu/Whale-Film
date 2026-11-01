/* 漫画搜索缓存：只存「查询 → 命中作品」的快照，不存全站作品。
   首次搜索仍然实时并发各源；完成后落库，24 小时内同词直接命中。
   作品快照单独存一张表，缓存结果点进去仍能打开详情与章节。 */
import crypto from 'node:crypto';
import { db } from './db.mjs';

const TTL = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 400;
const MAX_WORKS = 30000;
const PRUNE_INTERVAL = 5 * 60 * 1000;

let prunedAt = 0;

export const searchCacheKey = (query, source = '', genre = '') =>
  crypto.createHash('sha256').update(JSON.stringify([String(query || ''), String(source || ''), String(genre || '')])).digest('hex').slice(0, 40);

export async function readComicSearchCache(key) {
  const row = await db.prepare('SELECT payload, expires_at FROM comic_search_cache WHERE key=?').get(String(key || ''));
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM comic_search_cache WHERE key=?').run(String(key)).catch(() => {});
    return null;
  }
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const workIds = Array.isArray(payload.workIds) ? payload.workIds.filter(id => typeof id === 'string' && id) : [];
  if (!workIds.length) return null;
  const works = await db.prepare('SELECT work_id, snapshot FROM comic_search_works WHERE work_id = ANY(?)').all(workIds);
  const byId = new Map(works.map(work => [work.work_id, work.snapshot]));
  const items = [];
  for (const id of workIds) {
    const snapshot = byId.get(id);
    if (snapshot?.work) items.push(snapshot.work);
  }
  /* 作品快照过期或缺失过多时按未命中处理，避免缓存里点开一片 404。 */
  if (!items.length || items.length < workIds.length / 2) return null;
  db.prepare('UPDATE comic_search_cache SET hits=hits+1 WHERE key=?').run(String(key)).catch(() => {});
  return {
    items,
    errors: Array.isArray(payload.errors) ? payload.errors : [],
    warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
    total: Number(payload.total) || items.length,
  };
}

export async function writeComicSearchCache(key, { query, source = '', genre = '', items = [], records = [], errors = [], warnings = [], total = 0 } = {}) {
  const cleanRecords = records.filter(record => record?.workId && record?.work);
  if (!cleanRecords.length) return false;
  const now = Date.now();
  const expiresAt = now + TTL;
  const workIds = cleanRecords.map(record => record.workId);
  const payload = { workIds, errors: errors.slice(0, 12), warnings: warnings.slice(0, 6), total: Number(total) || items.length };
  await db.transaction(async () => {
    for (const record of cleanRecords) {
      await db.prepare(`INSERT INTO comic_search_works(work_id,snapshot,expires_at) VALUES(?,?::jsonb,?)
        ON CONFLICT(work_id) DO UPDATE SET snapshot=excluded.snapshot, expires_at=excluded.expires_at`)
        .run(record.workId, JSON.stringify(record), expiresAt);
    }
    await db.prepare(`INSERT INTO comic_search_cache(key,query,source,genre,payload,item_count,created_at,expires_at)
      VALUES(?,?,?,?,?::jsonb,?,?,?)
      ON CONFLICT(key) DO UPDATE SET query=excluded.query,source=excluded.source,genre=excluded.genre,
        payload=excluded.payload,item_count=excluded.item_count,created_at=excluded.created_at,expires_at=excluded.expires_at`)
      .run(String(key), String(query || '').slice(0, 100), String(source || ''), String(genre || ''), JSON.stringify(payload), workIds.length, now, expiresAt);
  })();
  await pruneSearchCache(now).catch(error => console.error('[comic-search] 清理缓存失败:', error?.code || error?.message));
  return true;
}

export async function readComicSearchWork(workId) {
  const row = await db.prepare('SELECT snapshot, expires_at FROM comic_search_works WHERE work_id=?').get(String(workId || ''));
  if (!row || Number(row.expires_at) <= Date.now()) return null;
  return row.snapshot;
}

/* 增删源或启停源后调用：旧缓存是按旧源集合搜出来的，必须整体作废，
   否则新源的作品最长 24 小时内不会出现在这些关键词的结果里。 */
export async function clearComicSearchCache() {
  await db.prepare('DELETE FROM comic_search_cache').run();
  await db.prepare('DELETE FROM comic_search_works').run();
  return true;
}

async function pruneSearchCache(now) {
  if (now - prunedAt < PRUNE_INTERVAL) return;
  prunedAt = now;
  await db.prepare('DELETE FROM comic_search_cache WHERE expires_at<?').run(now);
  await db.prepare('DELETE FROM comic_search_works WHERE expires_at<?').run(now);
  await db.prepare('DELETE FROM comic_search_cache WHERE key IN (SELECT key FROM comic_search_cache ORDER BY created_at DESC OFFSET ?)').run(MAX_ENTRIES);
  await db.prepare('DELETE FROM comic_search_works WHERE work_id IN (SELECT work_id FROM comic_search_works ORDER BY expires_at DESC OFFSET ?)').run(MAX_WORKS);
}

export async function comicSearchCacheStatus() {
  const row = await db.prepare(`SELECT count(*) entries, coalesce(sum(hits),0) hits, coalesce(sum(item_count),0) items FROM comic_search_cache`).get();
  const works = await db.prepare('SELECT count(*) c FROM comic_search_works').get();
  return { entries: Number(row.entries), hits: Number(row.hits), items: Number(row.items), works: Number(works.c) };
}
