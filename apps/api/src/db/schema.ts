/** Kysely table types for the existing PostgreSQL schema (migrations 001–017).
 *  Kysely is used only for typed queries; migrations stay plain SQL. */

import type { ColumnType, Generated } from 'kysely';

export interface MoviesTable {
  id: string;
  ord: ColumnType<number, number | undefined, number>;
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
}

export interface UsersTable {
  id: string;
  username: string;
  role: 'user' | 'admin';
  builtin: number;
  mustChangePassword: number;
  createdAt: number;
  salt: string;
  hash: string;
  tokenVer: number;
}

export interface ShelvesTable {
  id: string;
  idx: number;
  name: string;
  channel: string;
  region: string;
  genre: string;
  year: string;
  sort: string;
  lim: number;
  enabled: number;
}

export interface HeroTable {
  idx: number;
  movie_id: string;
}

export interface WatchedTable {
  user_id: string;
  movie_id: string;
  at: number;
}

export interface WatchedImportsTable {
  user_id: string;
  import_id: string;
}

export interface RateLimitsTable {
  key: string;
  started_at: number;
  amount: number;
}

export interface CatalogMetaTable {
  key: string;
  value: number;
}

export interface CatalogCountsTable {
  kind: string;
  value: string;
  amount: number;
}

export interface CatalogChangesTable {
  revision: number;
  change: unknown;
}

export interface ReadingSourcesTable {
  id: string;
  name: string;
  kind: 'comic' | 'novel';
  engine: string;
  enabled: boolean;
  config: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}

export interface ReadingEntriesTable {
  id: string;
  work_id: string;
  source_id: string;
  external_id: string;
  title: string;
  author: string;
  summary: string;
  cover: string;
  external_url: string;
  created_at: number;
  updated_at: number;
}

export interface ReadingStatesTable {
  user_id: string;
  work_id: string;
  favorite: boolean;
  entry_id: string | null;
  chapter_id: string | null;
  chapter_title: string;
  chapter_index: number;
  position: number;
  page: number;
  revision: number;
  updated_at: number;
  last_visited_at: number;
  chapter_total: number;
  work_title: string;
  work_author: string;
  work_poster: string;
  work_source: string;
  work_channel: string;
  work_source_id: string;
}

export interface ReadingVirtualWorksTable {
  work_id: string;
  snapshot: Record<string, unknown>;
}

export interface ReadingCacheTable {
  cache_key: string;
  kind: string;
  payload: unknown;
  refreshed_at: number;
}

export interface ComicShelfBatchesTable {
  id: Generated<number>;
  reason: string;
  status: string;
  started_at: number;
  finished_at: number | null;
  published_at: number | null;
  shelf_count: number;
  item_count: number;
  message: string;
}

export interface ComicShelvesTable {
  batch_id: number;
  source_id: string;
  genre: string;
  name: string;
  ord: number;
  item_count: number;
  refreshed_at: number;
}

export interface ComicShelfItemsTable {
  batch_id: number;
  source_id: string;
  genre: string;
  ord: number;
  work_id: string;
  snapshot: Record<string, unknown>;
}

export interface ComicShelfStateTable {
  id: number;
  active_batch: number | null;
  updated_at: number;
}

export interface ComicSearchCacheTable {
  key: string;
  query: string;
  source: string;
  genre: string;
  payload: Record<string, unknown>;
  item_count: number;
  hits: number;
  created_at: number;
  expires_at: number;
}

export interface ComicSearchWorksTable {
  work_id: string;
  snapshot: Record<string, unknown>;
  expires_at: number;
}

export interface ComicHomeShelvesTable {
  [column: string]: unknown;
}

export interface NovelShelfCacheTable {
  source_key: string;
  genre: string;
  items: unknown[];
  errors: unknown[];
  refreshed_at: number;
}

export interface SchemaMigrationsTable {
  version: number;
  applied_at: Date;
}

export interface Database {
  movies: MoviesTable;
  users: UsersTable;
  shelves: ShelvesTable;
  hero: HeroTable;
  watched: WatchedTable;
  watched_imports: WatchedImportsTable;
  rate_limits: RateLimitsTable;
  catalog_meta: CatalogMetaTable;
  catalog_counts: CatalogCountsTable;
  catalog_changes: CatalogChangesTable;
  reading_sources: ReadingSourcesTable;
  reading_entries: ReadingEntriesTable;
  reading_states: ReadingStatesTable;
  reading_virtual_works: ReadingVirtualWorksTable;
  reading_cache: ReadingCacheTable;
  comic_shelf_batches: ComicShelfBatchesTable;
  comic_shelves: ComicShelvesTable;
  comic_shelf_items: ComicShelfItemsTable;
  comic_shelf_state: ComicShelfStateTable;
  comic_search_cache: ComicSearchCacheTable;
  comic_search_works: ComicSearchWorksTable;
  comic_home_shelves: ComicHomeShelvesTable;
  novel_shelf_cache: NovelShelfCacheTable;
  schema_migrations: SchemaMigrationsTable;
}
