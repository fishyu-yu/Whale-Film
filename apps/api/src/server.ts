/** Process entry: bootstrap admin, start HTTP server, warm shelves, graceful shutdown. */

import { env } from './config.js';
import { startServer } from './app.js';
import { bootstrapAdmin } from './auth/session.js';
import { closeDb } from './db/index.js';
import { warmNovelShelves } from './features/reading/novel-shelves.js';
import { startComicShelfScheduler } from './features/reading/comic-shelves.js';

const e = env();
await bootstrapAdmin();
const app = await startServer();
app.log.info('Listening on http://' + e.HOST + ':' + e.PORT);

if (e.COMIC_SHELF_SCHEDULER === '1') startComicShelfScheduler(app);
if (e.NOVEL_SHELF_WARM === '1') {
  setTimeout(() => { void warmNovelShelves().catch(() => {}); }, 15_000).unref?.();
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info('[' + signal + '] shutting down...');
  const timer = setTimeout(() => process.exit(1), 15_000);
  timer.unref?.();
  try {
    await app.close();
    await closeDb();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('uncaughtException', err => { console.error('[fatal] uncaughtException:', err); process.exit(1); });
process.on('unhandledRejection', err => { console.error('[fatal] unhandledRejection:', err); });
