import { db, closeDb } from '../db/index.js';
import { applyMigrations } from '../db/migrate.js';

const conn = db();
try {
  const version = await applyMigrations(conn);
  console.log('PostgreSQL schema version ' + version + ' ready');
} finally {
  await closeDb();
}
