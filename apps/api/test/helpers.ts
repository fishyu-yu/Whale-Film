import { buildApp } from '../src/app.js';
import { createDb, type Db } from '../src/db/index.js';
import type { FastifyInstance } from 'fastify';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? '';

export async function withApp(): Promise<{ app: FastifyInstance; db: Db; close: () => Promise<void> }> {
  if (!TEST_DATABASE_URL) {
    throw new Error('DATABASE_URL or TEST_DATABASE_URL is required for integration tests (see .env.example)');
  }
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? 'test-secret-'.padEnd(40, 'x');
  process.env.NODE_ENV = 'test';
  const db = createDb(TEST_DATABASE_URL, { max: 4 });
  const app = await buildApp({ db, logger: false });
  return { app, db, close: async () => { await app.close(); await db.close(); } };
}
