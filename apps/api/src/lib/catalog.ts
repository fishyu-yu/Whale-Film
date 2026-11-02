/** Movie catalog queries. Mirrors backend/lib/catalog.mjs semantics exactly. */

import crypto from 'node:crypto';
import { sql } from 'kysely';
import type { Card, Movie, Sort } from '@yingji/shared';
import { db } from '../db/index.js';
import { imageURL } from './assets.js';
import { InputError } from './input.js';

export type MovieRow = {
  id: string;
  ord: number;
  title: string;
  originalTitle: string;
  year: number | null;
  channel: string;
  type: string;
  genres: string[];
  countries: string[];
  language: string;
  director: string;
  runtime: number;
  summary: string;
  source: string;
  sourceUrl: string;
  poster: string;
  backdrop: string;
  logo: string;
  py: string;
  pyAb: string;
  extra: Record<string, unknown>;
  search_text: string;
  search_grams: string[];
  title_sort: string;
  year_sort: number;
  rating_sort: number;
};

export const card = (r: MovieRow): Card => ({
  id: r.id,
  order: r.ord,
  title: r.title,
  originalTitle: r.originalTitle,
  year: r.year,
  channel: r.channel,
  type: r.type,
  genres: r.genres,
  countries: r.countries,
  language: r.language,
  director: r.director,
  poster: imageURL(r.poster),
  rating: r.rating_sort,
});

export function rowToMovie(r: MovieRow): Movie {
  return {
    ...r.extra,
    id: r.id,
    order: r.ord,
    title: r.title,
    originalTitle: r.originalTitle,
    year: r.year,
    channel: r.channel,
    type: r.type,
    genres: r.genres,
    countries: r.countries,
    language: r.language,
    director: r.director,
    rating: r.rating_sort,
    runtime: r.runtime,
    summary: r.summary,
    source: r.source,
    sourceUrl: r.sourceUrl,
    poster: imageURL(r.poster),
    backdrop: imageURL(r.backdrop),
    logo: imageURL(r.logo),
    py: r.py,
    pyAb: r.pyAb,
  };
}

export const SORTS: Record<Sort, [string, 1 | -1][]> = {
  curated: [['ord', 1], ['id', 1]],
  newest: [['year_sort', -1], ['ord', 1], ['id', 1]],
  oldest: [['year_sort', 1], ['ord', 1], ['id', 1]],
  rating: [['rating_sort', -1], ['ord', 1], ['id', 1]],
  title: [['title_sort', 1], ['id', 1]],
};

/** Channel -> table. Comics/novels have no table any more; those requests fall back to movies
 *  and then filter by channel, producing an empty result instead of leaking the movie table. */
export function mediaSource(sp: URLSearchParams): string {
  const single = (sp.get('channel') ?? '').trim();
  if (single) return single === 'movie' || single === 'tv' || single === 'anime' ? 'movies' : 'movies';
  return 'movies';
}

export interface QueryOptions {
  includeHidden?: boolean;
  map?: (row: MovieRow) => unknown;
  ids?: string[];
}

export interface QueryResult<T = Card> {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
  total?: number;
  page?: number;
  pages?: number;
}

const digest = (value: unknown): string => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

function searchGrams(word: string): string[] {
  const chars = Array.from(word);
  if (chars.length < 3) return [word];
  return [...new Set(chars.slice(0, -2).map((_, i) => chars.slice(i, i + 3).join('')))] as string[];
}

export async function queryMovies(sp: URLSearchParams, options: QueryOptions = {}): Promise<QueryResult<unknown>> {
  const pageSize = (() => {
    const raw = sp.get('pageSize');
    if (!raw) return 24;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 1 || n > 60) throw new InputError('pageSize 超出有效范围');
    return n;
  })();
  const sort = (sp.get('sort') || 'curated') as Sort;
  if (!SORTS[sort]) throw new InputError('排序方式无效');
  const cursorMode = sp.get('pagination') === 'cursor';
  const page = cursorMode ? 1 : (() => {
    const raw = sp.get('page');
    if (!raw) return 1;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 1 || n > 1_000_000) throw new InputError('page 超出有效范围');
    return n;
  })();
  if (!cursorMode && (page - 1) * pageSize > 1_000_000) throw new InputError('页码过深，请使用游标分页');

  const clauses: string[] = [];
  const args: unknown[] = [];
  const signature: Record<string, unknown> = { includeHidden: !!options.includeHidden };
  if (!options.includeHidden) clauses.push("m.poster<>''");

  for (const [key, column, max] of [['channel', 'channel', 50], ['language', 'language', 50], ['genre', 'genres', 30], ['region', 'countries', 30]] as const) {
    const value = (sp.get(key) ?? '').trim().slice(0, max);
    signature[key] = value;
    if (!value) continue;
    if (key === 'channel' && !['movie', 'tv', 'anime', 'comic', 'novel'].includes(value)) throw new InputError('频道无效');
    if (key === 'genre' || key === 'region') {
      clauses.push(`m.${column} @> $${args.length + 1}::text[]`);
      args.push([value]);
    } else {
      clauses.push(`m.${column}=$${args.length + 1}`);
      args.push(value);
    }
  }

  for (const key of ['year', 'yearBefore'] as const) {
    const raw = sp.get(key) ?? '';
    signature[key] = raw;
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1889 || n > 2100) throw new InputError('年份需为1889至2100之间的整数');
    clauses.push(key === 'year' ? `m.year_sort=$${args.length + 1}` : `m.year_sort>0 AND m.year_sort<$${args.length + 1}`);
    args.push(n);
  }

  const q = (sp.get('q') ?? '').normalize('NFKC').toLowerCase().trim().slice(0, 100);
  signature.q = q;
  const words = [...new Set(q.split(/\s+/u).filter(Boolean))];
  if (words.length > 8) throw new InputError('搜索关键词最多8个');
  for (const word of words) {
    clauses.push(`m.search_grams @> $${args.length + 1}::text[]`);
    args.push(searchGrams(word));
    if (Array.from(word).length >= 3) {
      clauses.push(`m.search_text LIKE $${args.length + 1} ESCAPE '\\'`);
      args.push('%' + word.replace(/[\\%_]/g, '\\$&') + '%');
    }
  }

  if (options.ids) {
    signature.ids = options.ids;
    clauses.push(`m.id=ANY($${args.length + 1}::text[])`);
    args.push(options.ids);
  }

  const filterFingerprint = digest(signature);
  const fingerprint = digest({ sort, ...signature });
  const keys = SORTS[sort];
  const ordering = keys.map(([k, d]) => `m.${k} ${d === 1 ? 'ASC' : 'DESC'}`).join(',');
  let seek = '';
  const seekArgs: unknown[] = [];
  if (cursorMode && sp.get('cursor')) {
    const raw = sp.get('cursor')!;
    if (raw.length > 4096) throw new InputError('分页游标无效');
    let c: { f: string; k: unknown[] };
    try { c = JSON.parse(Buffer.from(raw, 'base64url').toString()); } catch { throw new InputError('分页游标无效'); }
    const keyOk = Array.isArray(c.k) && c.k.length === keys.length && c.k.every((v, i) => {
      const k = keys[i]![0];
      return k === 'id' || k === 'title_sort'
        ? typeof v === 'string' && v.length <= 1000
        : typeof v === 'number' && Number.isFinite(v);
    });
    if (c.f !== fingerprint || !keyOk) throw new InputError('分页游标与筛选条件不匹配');
    if (keys.every(([, d]) => d === 1)) {
      seek = ' AND (' + keys.map(([k]) => 'm.' + k).join(',') + ')>(' + keys.map((_, i) => `$${args.length + seekArgs.length + i + 1}`).join(',') + ')';
      seekArgs.push(...c.k);
    } else {
      const parts = keys.map(([k, d], i) => {
        const prefix = keys.slice(0, i).map(([p], j) => {
          seekArgs.push(c.k[j]);
          return 'm.' + p + `=$${args.length + seekArgs.length}`;
        });
        seekArgs.push(c.k[i]);
        return '(' + [...prefix, 'm.' + k + (d === 1 ? '>' : '<') + `$${args.length + seekArgs.length}`].join(' AND ') + ')';
      });
      seekArgs.unshift(c.k[0]);
      seek = ' AND m.' + keys[0]![0] + `<=$${args.length + 1} AND (` + parts.join(' OR ') + ')';
    }
  }

  const select = options.map
    ? 'm.*'
    : 'm.id,m.ord,m.title,m.originaltitle AS "originalTitle",m.year,m.channel,m.type,m.genres,m.countries,m.language,m.director,m.poster,m.rating_sort,m.year_sort,m.title_sort';
  const where = clauses.join(' AND ') || 'TRUE';
  const limit = ' LIMIT $' + (args.length + seekArgs.length + 1) + (cursorMode ? '' : ' OFFSET $' + (args.length + seekArgs.length + 2));
  const sqlText = 'SELECT ' + select + ' FROM movies m WHERE ' + where + seek + ' ORDER BY ' + ordering + limit;
  const params: unknown[] = [...args, ...seekArgs, pageSize + 1, ...(cursorMode ? [] : [(page - 1) * pageSize])];
  const { rows } = await db().query<MovieRow>(sqlText, params);
  const hasMore = rows.length > pageSize;
  if (hasMore) rows.pop();
  const last = rows.at(-1);
  const map = options.map ?? card;
  const result: QueryResult<unknown> = {
    items: rows.map(map),
    hasMore,
    nextCursor: hasMore && last
      ? Buffer.from(JSON.stringify({ f: fingerprint, k: keys.map(([k]) => (last as unknown as Record<string, unknown>)[k]) })).toString('base64url')
      : null,
    pageSize,
  };
  if (!cursorMode || sp.get('includeTotal') === 'true') {
    const count = await db().query<{ c: number }>('SELECT COUNT(*)::int AS c FROM movies m WHERE ' + where, args);
    result.total = count.rows[0]?.c ?? 0;
    result.page = page;
    result.pages = Math.max(1, Math.ceil(result.total / pageSize));
  }
  void filterFingerprint;
  return result;
}

export interface Filters {
  genres: string[];
  regions: string[];
  languages: string[];
  total: number;
}

let filterCache: { at: number; value: Filters } | null = null;

export async function filters(): Promise<Filters> {
  if (filterCache && Date.now() - filterCache.at < 60_000) return filterCache.value;
  const { rows } = await db().query<{ kind: string; value: string; amount: number }>(
    'SELECT kind,value,amount FROM catalog_counts WHERE amount>0 ORDER BY value',
  );
  const values = (kind: string) => rows.filter(r => r.kind === kind && r.value).map(r => r.value);
  const value: Filters = {
    genres: values('genre'),
    regions: values('region'),
    languages: values('language'),
    total: rows.find(r => r.kind === 'visible')?.amount ?? 0,
  };
  filterCache = { at: Date.now(), value };
  return value;
}

export function clearFilterCache(): void { filterCache = null; }

export async function findMedia(id: string): Promise<MovieRow | null> {
  const { rows } = await db().query<MovieRow>('SELECT * FROM movies WHERE id=$1', [id]);
  return rows[0] ?? null;
}

/** Home payload: hero + three channel shelves (movie / tv / anime). */
export interface HomeShelf {
  id: string;
  name: string;
  channel?: string;
  channels?: string;
  genre?: string;
  items: Card[];
}
export interface HomeData {
  hero: Movie[];
  shelves: HomeShelf[];
  hasMore: boolean;
  nextOffset: number;
}

let homeCache: { at: number; value: HomeData } | null = null;

export function clearHomeCache(): void { homeCache = null; }

export async function home(): Promise<HomeData> {
  if (homeCache && Date.now() - homeCache.at < 300_000) return homeCache.value;
  const channels: { id: string; name: string; channel?: string; channels?: string; genre?: string }[] = [
    { id: 'movie', name: '电影', channel: 'movie' },
    { id: 'tv', name: '电视剧', channel: 'tv' },
    { id: 'anime', name: '动漫', channels: 'movie,tv,anime', genre: '动画' },
  ];
  const shelves: HomeShelf[] = [];
  for (const channel of channels) {
    const p = new URLSearchParams({ pagination: 'cursor', pageSize: '18', sort: 'curated' });
    if (channel.channels) p.set('channels', channel.channels);
    else p.set('channel', channel.channel!);
    if (channel.genre) p.set('genre', channel.genre);
    const result = await queryMovies(p);
    if (result.items.length) shelves.push({ ...channel, items: result.items as Card[] });
  }
  let heroRows = (await db().query<MovieRow>(
    'SELECT m.* FROM hero h JOIN movies m ON m.id=h.movie_id ORDER BY h.idx LIMIT 7',
  )).rows;
  if (!heroRows.length) {
    const seed = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    heroRows = (await db().query<MovieRow>(
      "SELECT * FROM movies WHERE backdrop<>'' AND channel IN ('movie','tv','anime') AND rating_sort>=6.5 ORDER BY md5(id || $1) LIMIT 7",
      [seed],
    )).rows;
    if (!heroRows.length) {
      heroRows = (await db().query<MovieRow>(
        "SELECT * FROM movies WHERE backdrop<>'' AND channel IN ('movie','tv','anime') ORDER BY md5(id || $1) LIMIT 7",
        [seed],
      )).rows;
    }
  }
  const value: HomeData = { hero: heroRows.map(rowToMovie), shelves, hasMore: false, nextOffset: 0 };
  homeCache = { at: Date.now(), value };
  return value;
}

/** Bumps catalog revision (used after admin writes so every instance reconciles). */
export async function touchCatalog(): Promise<void> {
  await db().query(`SELECT publish_catalog_change('{"kind":"all"}')`);
}

export { sql };
