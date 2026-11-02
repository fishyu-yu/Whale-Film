/** Loads the local development database URL for integration tests when not provided. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.DATABASE_URL && !process.env.TEST_DATABASE_URL) {
  const envFile = fileURLToPath(new URL('../../../.local-postgres/app.env', import.meta.url));
  try {
    const match = fs.readFileSync(envFile, 'utf8').match(/DATABASE_URL=(\S+)/);
    if (match) process.env.DATABASE_URL = match[1];
  } catch { /* no local database; tests will report it */ }
}
process.env.NODE_ENV = process.env.NODE_ENV ?? 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? 'test-secret-'.padEnd(40, 'x');
void path;
