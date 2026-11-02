/** Chapter list / content cache for novel sources (memory + reading_cache). */

import { db } from '../../db/index.js';

const TOC_TTL = 6 * 60 * 60 * 1000;
const CHAPTER_TTL = 24 * 60 * 60 * 1000;
const MEMORY_MAX = 60;
const MAX_PAYLOAD_BYTES = 1 * 1024 * 1024;

const memory = new Map<string, { value: unknown; at: number }>();
const tocKey = (entryId: string) => 'toc:' + entryId;
const chapterKey = (entryId: string, key: string) => 'chapter:' + entryId + ':' + key;

function memoryGet<T>(key: string, ttl: number): T | null {
  const hit = memory.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttl) { memory.delete(key); return null; }
  memory.delete(key); memory.set(key, hit);
  return hit.value as T;
}

function memorySet(key: string, value: unknown): void {
  memory.set(key, { value, at: Date.now() });
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value as string);
}

async function readDb(key: string, ttl: number): Promise<unknown | null> {
  try {
    const { rows } = await db().query<{ payload: unknown; refreshed_at: number }>(
      'SELECT payload, refreshed_at FROM reading_cache WHERE cache_key=$1', [key],
    );
    const row = rows[0];
    if (!row) return null;
    const at = Number(row.refreshed_at) || 0;
    if (!at || Date.now() - at > ttl) return null;
    return row.payload ?? null;
  } catch { return null; }
}

async function writeDb(key: string, kind: string, payload: unknown): Promise<void> {
  let text: string;
  try { text = JSON.stringify(payload); } catch { return; }
  if (!text || text.length > MAX_PAYLOAD_BYTES) return;
  try {
    await db().query(
      `INSERT INTO reading_cache(cache_key,kind,payload,refreshed_at) VALUES($1,$2,$3::jsonb,$4)
       ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload,refreshed_at=excluded.refreshed_at`,
      [key, kind, text, Date.now()],
    );
  } catch { /* cache failures must not fail the request */ }
}

let writesSinceSweep = 0;
async function sweep(): Promise<void> {
  if (++writesSinceSweep % 40 !== 0) return;
  try { await db().query('DELETE FROM reading_cache WHERE refreshed_at < $1', [Date.now() - CHAPTER_TTL * 2]); } catch { /* ignore */ }
}

export async function readCachedChapterList(entryId: string): Promise<{ id: string; title: string; number: number }[] | null> {
  const key = tocKey(entryId);
  const hot = memoryGet<{ id: string; title: string; number: number }[]>(key, TOC_TTL);
  if (hot) return hot;
  const stored = await readDb(key, TOC_TTL);
  if (!Array.isArray(stored) || !stored.length) return null;
  memorySet(key, stored);
  return stored as { id: string; title: string; number: number }[];
}

export async function writeCachedChapterList(entryId: string, items: { id: string; title: string; number: number }[]): Promise<void> {
  if (!Array.isArray(items) || !items.length) return;
  const key = tocKey(entryId);
  memorySet(key, items);
  await writeDb(key, 'toc', items);
  await sweep();
}

export async function readCachedChapter(entryId: string, key: string): Promise<Record<string, unknown> | null> {
  const cacheKey = chapterKey(entryId, key);
  const hot = memoryGet<Record<string, unknown>>(cacheKey, CHAPTER_TTL);
  if (hot) return hot;
  const stored = await readDb(cacheKey, CHAPTER_TTL);
  if (!stored || typeof stored !== 'object') return null;
  memorySet(cacheKey, stored);
  return stored as Record<string, unknown>;
}

export async function writeCachedChapter(entryId: string, key: string, payload: Record<string, unknown>): Promise<void> {
  const cacheKey = chapterKey(entryId, key);
  memorySet(cacheKey, payload);
  await writeDb(cacheKey, 'chapter', payload);
  await sweep();
}
