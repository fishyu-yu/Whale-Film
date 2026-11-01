/* 阅读目录与正文缓存（小说等文本来源）。
   源站一次请求要 5–20 秒，缓存命中后是毫秒级；内存一层扛热点，库一层扛重启与换设备。 */
import { db } from './db.mjs';

const TOC_TTL = 6 * 60 * 60 * 1000;
const CHAPTER_TTL = 24 * 60 * 60 * 1000;
const MEMORY_MAX = 300;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

const memory = new Map();
const tocKey = entryId => 'toc:' + entryId;
const chapterKey = (entryId, key) => 'chapter:' + entryId + ':' + key;

function memoryGet(key, ttl) {
  const hit = memory.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttl) { memory.delete(key); return null; }
  memory.delete(key); memory.set(key, hit);
  return hit.value;
}
function memorySet(key, value) {
  memory.set(key, { value, at: Date.now() });
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value);
}

async function readDb(key, ttl) {
  try {
    const row = await db.prepare('SELECT payload, refreshed_at FROM reading_cache WHERE cache_key=?').get(key);
    if (!row) return null;
    const at = Number(row.refreshed_at) || 0;
    if (!at || Date.now() - at > ttl) return null;
    return row.payload ?? null;
  } catch { return null; }
}

async function writeDb(key, kind, payload) {
  let text;
  try { text = JSON.stringify(payload); } catch { return; }
  if (!text || text.length > MAX_PAYLOAD_BYTES) return;
  try {
    await db.prepare(`INSERT INTO reading_cache(cache_key,kind,payload,refreshed_at) VALUES(?,?,?,?)
      ON CONFLICT(cache_key) DO UPDATE SET payload=excluded.payload,refreshed_at=excluded.refreshed_at`)
      .run(key, kind, text, Date.now());
  } catch { /* 缓存失败不影响本次返回 */ }
}

/* 脏数据兜底：过期记录慢慢长大会拖慢查询，写的时候顺手清一批。 */
let writesSinceSweep = 0;
async function sweep() {
  if (++writesSinceSweep % 40 !== 0) return;
  try {
    await db.prepare('DELETE FROM reading_cache WHERE refreshed_at < ?').run(Date.now() - CHAPTER_TTL * 2);
  } catch { /* 忽略 */ }
}

export async function readCachedChapterList(entryId) {
  const key = tocKey(entryId);
  const hot = memoryGet(key, TOC_TTL);
  if (hot) return hot;
  const stored = await readDb(key, TOC_TTL);
  if (!Array.isArray(stored) || !stored.length) return null;
  memorySet(key, stored);
  return stored;
}

export async function writeCachedChapterList(entryId, items) {
  if (!Array.isArray(items) || !items.length) return;
  const key = tocKey(entryId);
  memorySet(key, items);
  await writeDb(key, 'toc', items);
  await sweep();
}

export async function readCachedChapter(entryId, key) {
  const cacheKey = chapterKey(entryId, key);
  const hot = memoryGet(cacheKey, CHAPTER_TTL);
  if (hot) return hot;
  const stored = await readDb(cacheKey, CHAPTER_TTL);
  if (!stored || typeof stored !== 'object') return null;
  memorySet(cacheKey, stored);
  return stored;
}

export async function writeCachedChapter(entryId, key, content) {
  if (!content || typeof content !== 'object') return;
  const cacheKey = chapterKey(entryId, key);
  memorySet(cacheKey, content);
  await writeDb(cacheKey, 'chapter', content);
  await sweep();
}

/* 源更新（重新导入/停用）时把这本书的缓存清掉，避免一直读旧目录。 */
export async function dropReadingCache(entryId) {
  if (!entryId) return;
  const prefix = 'toc:' + entryId, chapterPrefix = 'chapter:' + entryId + ':';
  for (const key of [...memory.keys()]) if (key === prefix || key.startsWith(chapterPrefix)) memory.delete(key);
  try { await db.prepare("DELETE FROM reading_cache WHERE cache_key=? OR cache_key LIKE ?").run(prefix, chapterPrefix + '%'); } catch { /* 忽略 */ }
}
