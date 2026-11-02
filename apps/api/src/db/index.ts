/** PostgreSQL access. Kysely for typed queries; one shared pg Pool. */

import fs from 'node:fs';
import pg from 'pg';
import { Kysely, PostgresDialect } from 'kysely';
import { env } from '../config.js';
import type { Database } from './schema.js';

// bigint columns arrive as JS numbers; fail loudly rather than silently truncate.
pg.types.setTypeParser(20, value => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Database integer exceeds JavaScript safe range');
  return n;
});

export interface Db {
  kysely: Kysely<Database>;
  pool: pg.Pool;
  query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, values?: unknown[]): Promise<pg.QueryResult<T>>;
  close(): Promise<void>;
}

/** The legacy schema stores camelCase columns unquoted, so PostgreSQL folds them to
 *  lowercase (`originaltitle`, `sourceurl`, `pyab`, `mustchangepassword`, `tokenver`).
 *  The old server mapped them back; the new one does the same in one place. */
const CAMEL: Record<string, string> = {
  originaltitle: 'originalTitle',
  sourceurl: 'sourceUrl',
  pyab: 'pyAb',
  createdat: 'createdAt',
  mustchangepassword: 'mustChangePassword',
  tokenver: 'tokenVer',
};

export function camelRow<T extends pg.QueryResultRow>(row: T): T {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [CAMEL[k] ?? k, v])) as T;
}

let shared: Db | null = null;

export function createDb(connectionString: string, { max = 10, tls }: { max?: number; tls?: pg.PoolConfig['ssl'] } = {}): Db {
  const url = new URL(connectionString);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
    if (url.searchParams.has(key)) throw new Error('Use PG_TLS / PG_CA_FILE to configure verified TLS');
  }
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 5000,
    lock_timeout: 3000,
    idle_in_transaction_session_timeout: 10000,
    application_name: 'yingji',
    ssl: tls ?? false,
  });
  pool.on('error', err => console.error('[postgres] idle connection error:', (err as Error & { code?: string }).code ?? err.name));
  const kysely = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  return {
    kysely,
    pool,
    query: async (sql, values = []) => {
      const result = await pool.query(sql, values);
      result.rows = result.rows.map(camelRow);
      return result;
    },
    close: async () => { await kysely.destroy(); },
  };
}

export function db(): Db {
  if (shared) return shared;
  const e = env();
  const tls: pg.PoolConfig['ssl'] = e.PG_TLS === '1'
    ? { rejectUnauthorized: true, ...(e.PG_CA_FILE ? { ca: fs.readFileSync(e.PG_CA_FILE, 'utf8') } : {}) }
    : false;
  shared = createDb(e.DATABASE_URL, { max: e.PG_POOL_MAX, tls });
  return shared;
}

export async function closeDb(): Promise<void> {
  if (shared) await shared.close();
  shared = null;
}

export async function assertSchema(): Promise<void> {
  const { rows } = await db().query<{ v: number }>('SELECT max(version) AS v FROM schema_migrations');
  if (rows[0]?.v !== 17) throw new Error('PostgreSQL schema unavailable or outdated; run db:migrate');
}
