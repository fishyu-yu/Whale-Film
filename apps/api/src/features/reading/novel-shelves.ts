/** Novel shelves: genre-keyword searches cached in memory and in `novel_shelf_cache`. */

import crypto from 'node:crypto';
import { db } from '../../db/index.js';
import { searchSource, type SourceItem } from './providers.js';
import type { ReadingSourceRecord } from './providers.js';

export const NOVEL_SHELF_GENRES = ['玄幻', '仙侠', '武侠', '都市', '历史', '军事', '悬疑', '科幻', '游戏', '灵异', '言情', '穿越'] as const;
const NOVEL_SHELF_LIMIT = 12;
const NOVEL_SHELF_TTL = 30 * 60 * 1000;
const NOVEL_SHELF_CACHE_MAX = 200;
const NOVEL_SHELF_DB_TTL = 24 * 60 * 60 * 1000;

export interface NovelWork {
  id: string;
  title: string;
  originalTitle: string;
  channel: 'novel';
  type: 'novel';
  year: null;
  poster: string;
  posterRaw?: string;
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
  sourceCount: number;
  sourceNames?: string[];
  [extra: string]: unknown;
}

interface ShelfRecord { at: number; items: NovelWork[]; errors: string[]; promise: Promise<ShelfRecord> | null }
const novelShelfCache = new Map<string, ShelfRecord>();

const hash = (value: string, size = 32): string => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, size);
const now = (): number => Date.now();

export const novelWorkRow = (id: string, title: string, author: string, summary: string, cover: string, sourceId: string): NovelWork => {
  const raw = /^https?:\/\//i.test(String(cover ?? '')) ? String(cover) : '';
  return {
    id, title, originalTitle: title, channel: 'novel', type: 'novel', year: null,
    poster: raw || 'assets/reading-cover.svg',
    posterRaw: raw,
    backdrop: '', director: author || '', author: author || '',
    genres: [], countries: [], language: '', runtime: 0,
    summary: summary || '', source: '', sourceId: sourceId || '', sourceName: '', sourceUrl: '',
    order: 0, sourceCount: 0,
  };
};

export async function novelWorksFromSearch(sources: ReadingSourceRecord[], query: string, { limit = 24 } = {}): Promise<{ items: NovelWork[]; errors: string[] }> {
  const items = new Map<string, NovelWork>();
  const errors: string[] = [];
  const pending: { entryId: string; id: string; sourceId: string; externalId: string; title: string; author: string; summary: string; cover: string; url: string }[] = [];
  await Promise.all(sources.map(async source => {
    try {
      const result = await searchSource(source, query);
      for (const item of (result.items as SourceItem[]).slice(0, limit)) {
        const title = String(item.title ?? '').trim();
        if (!title) continue;
        const author = String(item.author ?? '').trim();
        const id = 'novel-' + hash([title.toLowerCase(), author.toLowerCase()].join('|'));
        pending.push({
          entryId: 'entry-' + hash(source.id + ':' + item.externalId), id, sourceId: source.id,
          externalId: item.externalId, title, author, summary: item.summary ?? '', cover: item.cover ?? '', url: item.url ?? '',
        });
        const known = items.get(id);
        if (known) {
          known.sourceCount = Number(known.sourceCount || 1) + 1;
          known.sourceNames!.push(source.name);
          continue;
        }
        const work = novelWorkRow(id, title, author, item.summary ?? '', item.cover ?? '', source.id);
        work.sourceCount = 1;
        work.sourceName = source.name;
        work.sourceNames = [source.name];
        items.set(id, work);
      }
    } catch (error) {
      errors.push(source.name + '：' + ((error as Error)?.message || '搜索暂不可用'));
    }
  }));
  try {
    const stamp = now();
    for (let offset = 0; offset < pending.length; offset += 100) {
      const chunk = pending.slice(offset, offset + 100);
      const values: string[] = [];
      const params: unknown[] = [];
      for (const row of chunk) {
        const base = params.length;
        values.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11})`);
        params.push(row.entryId, row.id, row.sourceId, row.externalId, row.title, row.author, row.summary, row.cover, row.url, stamp, stamp);
      }
      await db().query(
        `INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at)
         VALUES ${values.join(',')} ON CONFLICT(source_id,external_id) DO UPDATE SET work_id=excluded.work_id,title=excluded.title,
         author=excluded.author,summary=excluded.summary,updated_at=excluded.updated_at`,
        params,
      );
    }
  } catch (error) {
    errors.push('作品入库失败：' + ((error as Error)?.message || '数据库暂时不可用'));
  }
  return { items: [...items.values()], errors };
}

let novelSearchActive = 0;
const novelSearchWaiters: (() => void)[] = [];
const NOVEL_SEARCH_CONCURRENCY = 4;
async function withNovelSearchSlot<T>(task: () => Promise<T>): Promise<T> {
  if (novelSearchActive >= NOVEL_SEARCH_CONCURRENCY) await new Promise<void>(resolve => novelSearchWaiters.push(resolve));
  novelSearchActive++;
  try { return await task(); } finally { novelSearchActive--; novelSearchWaiters.shift()?.(); }
}

function reviveShelfItems(items: unknown): NovelWork[] {
  return (Array.isArray(items) ? items : []).map(work => {
    if (!work || typeof work !== 'object') return work as NovelWork;
    const raw = String((work as NovelWork).posterRaw ?? '');
    return raw ? { ...(work as NovelWork), poster: raw } : (work as NovelWork);
  });
}

async function readShelfSnapshot(sourceId: string, genre: string): Promise<{ at: number; items: NovelWork[]; errors: string[] } | null> {
  try {
    const { rows } = await db().query<{ items: unknown; errors: unknown; refreshed_at: number }>(
      'SELECT items, errors, refreshed_at FROM novel_shelf_cache WHERE source_key=$1 AND genre=$2', [sourceId || '', genre],
    );
    const row = rows[0];
    if (!row) return null;
    const at = Number(row.refreshed_at) || 0;
    if (!at || now() - at > NOVEL_SHELF_DB_TTL) return null;
    const raw = Array.isArray(row.items) ? row.items : [];
    if (raw.some(work => /^\/api\/reading\/images\//.test(String((work as NovelWork)?.poster ?? '')) && !(work as NovelWork)?.posterRaw)) return null;
    return { at, items: reviveShelfItems(raw), errors: Array.isArray(row.errors) ? (row.errors as string[]) : [] };
  } catch { return null; }
}

async function writeShelfSnapshot(sourceId: string, genre: string, record: { at: number; items: NovelWork[]; errors: string[] }): Promise<void> {
  try {
    await db().query(
      `INSERT INTO novel_shelf_cache(source_key,genre,items,errors,refreshed_at) VALUES($1,$2,$3::jsonb,$4::jsonb,$5)
       ON CONFLICT(source_key,genre) DO UPDATE SET items=excluded.items,errors=excluded.errors,refreshed_at=excluded.refreshed_at`,
      [sourceId || '', genre, JSON.stringify(record.items), JSON.stringify(record.errors), record.at],
    );
  } catch { /* snapshot failure must not fail the request */ }
}

async function novelShelfRecord(sourceId: string, genre: string, sources: ReadingSourceRecord[]): Promise<ShelfRecord> {
  const key = (sourceId || '*') + '|' + genre;
  const hit = novelShelfCache.get(key);
  if (hit?.at && now() - hit.at < NOVEL_SHELF_TTL) {
    novelShelfCache.delete(key); novelShelfCache.set(key, hit); return hit;
  }
  if (hit?.promise) return hit.promise;
  const stored = hit?.at ? null : await readShelfSnapshot(sourceId, genre);
  if (stored) {
    const record: ShelfRecord = { at: stored.at, items: stored.items, errors: stored.errors, promise: null };
    novelShelfCache.set(key, record);
    while (novelShelfCache.size > NOVEL_SHELF_CACHE_MAX) novelShelfCache.delete(novelShelfCache.keys().next().value as string);
    if (now() - stored.at >= NOVEL_SHELF_TTL) void refreshShelfRecord(key, sourceId, genre, sources);
    return record;
  }
  return refreshShelfRecord(key, sourceId, genre, sources);
}

function refreshShelfRecord(key: string, sourceId: string, genre: string, sources: ReadingSourceRecord[]): Promise<ShelfRecord> {
  const record: ShelfRecord = { at: 0, items: [], errors: [], promise: null };
  record.promise = withNovelSearchSlot(() => novelWorksFromSearch(sources, genre, { limit: 24 }))
    .then(result => {
      record.items = result.items.slice(0, NOVEL_SHELF_LIMIT);
      record.errors = result.errors;
      record.at = now();
      record.promise = null;
      novelShelfCache.delete(key); novelShelfCache.set(key, record);
      while (novelShelfCache.size > NOVEL_SHELF_CACHE_MAX) novelShelfCache.delete(novelShelfCache.keys().next().value as string);
      void writeShelfSnapshot(sourceId, genre, record);
      return record;
    })
    .catch(error => {
      record.promise = null;
      novelShelfCache.delete(key);
      throw error;
    });
  novelShelfCache.set(key, record);
  return record.promise;
}

export async function warmNovelShelves({ limit = 6 } = {}): Promise<{ warmed: number; skipped: number }> {
  let sources: ReadingSourceRecord[];
  try {
    sources = (await db().query<ReadingSourceRecord>("SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at")).rows;
  } catch { return { warmed: 0, skipped: 0 }; }
  if (!sources.length) return { warmed: 0, skipped: 0 };
  let warmed = 0, skipped = 0;
  for (const genre of NOVEL_SHELF_GENRES.slice(0, limit)) {
    try {
      const before = novelShelfCache.get('*|' + genre);
      const fresh = before?.at && now() - before.at < NOVEL_SHELF_TTL;
      const record = await novelShelfRecord('', genre, sources);
      if (fresh) skipped++;
      else if (record?.items?.length) warmed++;
    } catch { /* one genre failing must not stop the rest */ }
  }
  return { warmed, skipped };
}

export async function readNovelShelves({ sourceId = '', genre = '' }): Promise<unknown> {
  const sources = (await db().query<ReadingSourceRecord>(
    "SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at",
  )).rows;
  const selected = sources.filter(source => !sourceId || source.id === sourceId);
  if (sourceId && !selected.length) return { status: 404, body: { error: '来源不存在或已停用' } };
  if (!genre) {
    return {
      status: 200,
      body: {
        shelves: selected.length ? NOVEL_SHELF_GENRES.map((name, ord) => ({ genre: name, name, count: 0, ord })) : [],
        refreshedAt: now(),
        errors: selected.length ? [] : ['尚未配置可用的小说来源'],
      },
    };
  }
  if (!(NOVEL_SHELF_GENRES as readonly string[]).includes(genre)) return { status: 400, body: { error: '未知的题材' } };
  if (!selected.length) return { status: 200, body: { items: [], genre, errors: ['尚未配置可用的小说来源'] } };
  try {
    const record = await novelShelfRecord(sourceId, genre, selected);
    return { status: 200, body: { items: record.items, genre, errors: record.errors } };
  } catch (error) {
    return { status: 503, body: { error: (error as Error)?.message || '题材货架暂不可用', errors: [] } };
  }
}

export async function readNovelBrowse({ sourceId = '', pageSize = 24 }): Promise<unknown> {
  const size = Math.min(Math.max(Number(pageSize) || 24, 1), 30);
  const sources = (await db().query<ReadingSourceRecord>(
    "SELECT * FROM reading_sources WHERE enabled AND kind='novel' ORDER BY created_at",
  )).rows;
  const selected = sources.filter(source => !sourceId || source.id === sourceId);
  if (sourceId && !selected.length) return { status: 404, body: { error: '来源不存在或已停用' } };
  if (!selected.length) return { status: 200, body: { items: [], errors: ['尚未配置可用的小说来源'] } };
  const prefix = (sourceId || '*') + '|';
  const cached: [string, ShelfRecord][] = [];
  for (const [key, record] of novelShelfCache) {
    if (!key.startsWith(prefix) || !record.at || now() - record.at >= NOVEL_SHELF_TTL) continue;
    cached.push([key.slice(prefix.length), record]);
  }
  const pool = new Map<string, NovelWork>();
  const errors: string[] = [];
  for (const [, record] of cached) for (const work of record.items) if (!pool.has(work.id)) pool.set(work.id, work);
  if (pool.size < size) {
    const missing = NOVEL_SHELF_GENRES.filter(genre => !cached.some(([name]) => name === genre));
    const picks = missing.sort(() => Math.random() - 0.5).slice(0, pool.size ? 1 : 2);
    const records = await Promise.allSettled(picks.map(genre => novelShelfRecord(sourceId, genre, selected)));
    for (const record of records) {
      if (record.status !== 'fulfilled') continue;
      errors.push(...record.value.errors);
      for (const work of record.value.items) if (!pool.has(work.id)) pool.set(work.id, work);
    }
  }
  return { status: 200, body: { items: [...pool.values()].sort(() => Math.random() - 0.5).slice(0, size), errors } };
}

export async function readNovelSearch({ query, sourceId = '' }: { query: unknown; sourceId?: string }): Promise<unknown> {
  const q = String(query ?? '').trim().slice(0, 100);
  if (!q) return { status: 400, body: { error: '请输入搜索词' } };
  const sources = (await db().query<ReadingSourceRecord>("SELECT * FROM reading_sources WHERE enabled AND kind='novel'")).rows;
  const selected = sources.filter(source => !sourceId || source.id === sourceId);
  if (sourceId && !selected.length) return { status: 404, body: { error: '来源不存在或已停用' } };
  const { items, errors } = await novelWorksFromSearch(selected, q);
  return {
    status: 200,
    body: {
      items, errors, hasMore: false,
      warnings: selected.length ? ['当前来源仅返回首批搜索结果，不支持翻页。'] : ['尚未配置可用的小说来源'],
    },
  };
}
