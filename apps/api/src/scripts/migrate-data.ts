/**
 * Idempotent data migration for the 映集 rewrite.
 *
 * The new schema is byte-compatible with the legacy one (same tables, columns and
 * types), so this script's job is to (a) guarantee the schema exists, (b) copy any
 * rows the legacy database has but the target lacks, keyed by primary key, and
 * (c) never duplicate or overwrite a newer row. Running it twice must be a no-op.
 *
 * Usage:
 *   node dist/scripts/migrate-data.js --source=<DATABASE_URL> --target=<DATABASE_URL> [--dry-run]
 *   node dist/scripts/migrate-data.js --target=<DATABASE_URL>          # same database: verify only
 */

import { createDb, type Db } from '../db/index.js';
import { applyMigrations } from '../db/migrate.js';

/** Primary key of every table, in dependency order (parents first). */
const TABLES: { name: string; key: string[] }[] = [
  { name: 'users', key: ['id'] },
  { name: 'movies', key: ['id'] },
  { name: 'shelves', key: ['id'] },
  { name: 'hero', key: ['idx'] },
  { name: 'watched', key: ['user_id', 'movie_id'] },
  { name: 'watched_imports', key: ['user_id', 'import_id'] },
  { name: 'rate_limits', key: ['key'] },
  { name: 'catalog_meta', key: ['key'] },
  { name: 'catalog_counts', key: ['kind', 'value'] },
  { name: 'catalog_changes', key: ['revision'] },
  { name: 'reading_sources', key: ['id'] },
  { name: 'reading_entries', key: ['id'] },
  { name: 'reading_states', key: ['user_id', 'work_id'] },
  { name: 'reading_virtual_works', key: ['work_id'] },
  { name: 'reading_cache', key: ['cache_key'] },
  { name: 'comic_shelf_batches', key: ['id'] },
  { name: 'comic_shelves', key: ['batch_id', 'source_id', 'genre'] },
  { name: 'comic_shelf_items', key: ['batch_id', 'source_id', 'genre', 'work_id'] },
  { name: 'comic_shelf_state', key: ['id'] },
  { name: 'comic_search_cache', key: ['key'] },
  { name: 'comic_search_works', key: ['work_id'] },
  { name: 'comic_home_shelves', key: ['day', 'scope', 'signature', 'genre'] },
  { name: 'novel_shelf_cache', key: ['source_key', 'genre'] },
];

interface ColumnInfo { column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null }

async function columns(db: Db, table: string): Promise<ColumnInfo[]> {
  const { rows } = await db.query<ColumnInfo>(
    `SELECT column_name, data_type, udt_name, is_nullable, column_default
     FROM information_schema.columns WHERE table_schema='public' AND table_name=$1
     ORDER BY ordinal_position`, [table],
  );
  return rows;
}

export interface TableCheck { table: string; rows: number; checksum: string }

/** Stable checksum over a table's key-ordered rows (JSON text, md5). */
export async function checksumTable(db: Db, table: string, key: string[]): Promise<TableCheck> {
  const order = key.map(k => `"${k}"`).join(',');
  const { rows } = await db.query<{ rows: number; checksum: string | null }>(
    `SELECT count(*)::int AS rows, md5(coalesce(string_agg(t::text, '|' ORDER BY ${order}), '')) AS checksum FROM "${table}" t`,
  );
  return { table, rows: Number(rows[0]?.rows ?? 0), checksum: rows[0]?.checksum ?? '' };
}

export async function verifyTables(db: Db): Promise<TableCheck[]> {
  const out: TableCheck[] = [];
  for (const table of TABLES) out.push(await checksumTable(db, table.name, table.key));
  return out;
}

/** Copies rows present in `source` but missing in `target`, per table, in one transaction per table. */
export async function copyMissing(source: Db, target: Db, { dryRun = false, log = console.log }: { dryRun?: boolean; log?: (message: string) => void } = {}): Promise<Record<string, number>> {
  const copied: Record<string, number> = {};
  for (const table of TABLES) {
    const sourceCols = await columns(source, table.name);
    const targetCols = await columns(target, table.name);
    if (!sourceCols.length) { log(`skip ${table.name}: not in source`); continue; }
    if (!targetCols.length) { log(`skip ${table.name}: not in target`); continue; }
    const names = sourceCols.map(c => c.column_name);
    const missingInTarget = names.filter(name => !targetCols.some(c => c.column_name === name));
    if (missingInTarget.length) throw new Error(`${table.name}: target is missing columns ${missingInTarget.join(', ')}`);

    const columnList = names.map(n => `"${n}"`).join(',');
    const keyList = table.key.map(k => `"${k}"`).join(',');
    /* Raw client: the shared query() camel-cases legacy column names, but here we
       must copy values by their actual column names. */
    const sourceRows = (await source.pool.query<Record<string, unknown>>(`SELECT ${columnList} FROM "${table.name}"`)).rows;
    if (!sourceRows.length) { copied[table.name] = 0; continue; }
    if (dryRun) { copied[table.name] = sourceRows.length; log(`dry-run ${table.name}: ${sourceRows.length} rows in source`); continue; }

    const client = await target.pool.connect();
    let inserted = 0;
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['migrate:' + table.name]);
      const targetKeys = new Set(
        (await client.query<Record<string, unknown>>(`SELECT ${keyList} FROM "${table.name}"`)).rows
          .map(row => table.key.map(k => String(row[k])).join('\u0000')),
      );
      const todo = sourceRows.filter(row => !targetKeys.has(table.key.map(k => String(row[k])).join('\u0000')));
      for (const row of todo) {
        const placeholders = names.map((_, i) => '$' + (i + 1)).join(',');
        const result = await client.query(
          `INSERT INTO "${table.name}" (${columnList}) VALUES (${placeholders}) ON CONFLICT (${keyList}) DO NOTHING`,
          names.map(name => row[name]),
        );
        inserted += result.rowCount ?? 0;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
    copied[table.name] = inserted;
    log(`${table.name}: copied ${inserted} / ${sourceRows.length}`);
  }
  return copied;
}

export function compareChecksums(before: TableCheck[], after: TableCheck[]): { table: string; before: TableCheck; after: TableCheck; same: boolean }[] {
  return before.map((check, index) => ({ table: check.table, before: check, after: after[index]!, same: check.rows === after[index]!.rows && check.checksum === after[index]!.checksum }));
}

export async function runMigration(argv: string[]): Promise<void> {
  const arg = (name: string): string | undefined => argv.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
  const targetUrl = arg('target') ?? process.env.DATABASE_URL;
  if (!targetUrl) throw new Error('--target or DATABASE_URL is required');
  const sourceUrl = arg('source') ?? targetUrl;
  const dryRun = argv.includes('--dry-run');

  const target = createDb(targetUrl, { max: 4 });
  const source = sourceUrl === targetUrl ? target : createDb(sourceUrl, { max: 4 });
  try {
    const version = await applyMigrations(target);
    console.log('target schema version', version);
    const before = await verifyTables(target);
    const copied = await copyMissing(source, target, { dryRun });
    if (dryRun) return;
    const after = await verifyTables(target);
    const diffs = compareChecksums(before, after);
    let failed = false;
    for (const diff of diffs) {
      if (!diff.same) {
        console.log(`changed ${diff.table}: ${diff.before.rows} -> ${diff.after.rows}`);
        if (sourceUrl === targetUrl) failed = true;
      }
    }
    /* A second run must copy nothing. */
    const second = await copyMissing(source, target, { log: () => {} });
    const duplicated = Object.entries(second).filter(([, n]) => n > 0);
    if (duplicated.length) { console.log('NOT idempotent:', duplicated); failed = true; }
    const totals = Object.values(copied).reduce((sum, n) => sum + n, 0);
    console.log(`migration complete: ${totals} rows copied, idempotent=${!duplicated.length}`);
    if (failed) process.exitCode = 1;
  } finally {
    if (source !== target) await source.close();
    await target.close();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('migrate-data.js') || process.argv[1]?.endsWith('migrate-data.ts')) {
  await runMigration(process.argv.slice(2));
}
