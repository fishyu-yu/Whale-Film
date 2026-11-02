/** Applies the legacy SQL migrations (001–017) in order. Idempotent: applied versions are skipped. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './index.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const MIGRATIONS: [number, string][] = [
  [1, '001-postgres.sql'],
  [2, '002-cache-scopes.sql'],
  [3, '003-hot-filters.sql'],
  [4, '004-quark.sql'],
  [5, '005-reading.sql'],
  [6, '006-split-media.sql'],
  [8, '008-drop-quark.sql'],
  [9, '009-reading-history.sql'],
  [10, '010-drop-media-tables.sql'],
  [11, '011-comic-shelves.sql'],
  [12, '012-comic-search-cache.sql'],
  [13, '013-comic-shelves-source.sql'],
  [14, '014-reading-chapter-total.sql'],
  [15, '015-reading-work-snapshot.sql'],
  [16, '016-novel-shelf-cache.sql'],
  [17, '017-reading-cache.sql'],
];

/** Migration files live next to the source in dev and are copied into dist in builds. */
function migrationsDir(): string {
  const candidates = [
    path.join(here, 'migrations'),
    path.join(here, '..', '..', 'src', 'db', 'migrations'),
    path.join(here, '..', '..', '..', '..', 'src', 'db', 'migrations'),
  ];
  for (const dir of candidates) if (fs.existsSync(dir)) return dir;
  throw new Error('Migration directory not found');
}

export async function applyMigrations(conn: Db, { indexes = true }: { indexes?: boolean } = {}): Promise<number> {
  const client = await conn.pool.connect();
  const dir = migrationsDir();
  try {
    await client.query('SELECT pg_advisory_lock(184322)');
    const exists = (await client.query<{ name: string | null }>("SELECT to_regclass('schema_migrations') AS name")).rows[0]?.name;
    const applied = exists
      ? new Set((await client.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map(r => r.version))
      : new Set<number>();
    for (const [version, file] of MIGRATIONS) {
      if (applied.has(version) || (version === 3 && !indexes)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query(sql);
    }
    const { rows } = await client.query<{ v: number }>('SELECT max(version) AS v FROM schema_migrations');
    return rows[0]?.v ?? 0;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    try { await client.query('SELECT pg_advisory_unlock(184322)'); } finally { client.release(); }
  }
}
