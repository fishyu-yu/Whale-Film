/* Local dev launcher: PostgreSQL (embedded) + API (4322) + Web (5173). */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const envFile = path.join(root, '.local-postgres', 'app.env');
const children = [];

const waitPort = (port, timeoutMs) => new Promise(resolve => {
  const started = Date.now();
  const tick = () => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => { socket.destroy(); Date.now() - started > timeoutMs ? resolve(false) : setTimeout(tick, 500); });
  };
  tick();
});

const start = (label, command, args, options = {}) => {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
  child.on('exit', code => { if (code) console.error(`[${label}] exited ${code}`); });
  children.push(child);
  return child;
};

const shutdown = () => { for (const child of children) { try { child.kill(); } catch {} } process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (!(await waitPort(55432, 300))) {
  console.log('[db] starting local PostgreSQL…');
  const pg = spawn(process.execPath, [path.join(root, 'scripts', 'dev-postgres.mjs')], { cwd: root, stdio: 'inherit' });
  await new Promise(resolve => pg.on('exit', resolve));
}
if (!(await waitPort(55432, 5000))) { console.error('[db] PostgreSQL did not start'); process.exit(1); }
console.log('[db] PostgreSQL ready on 55432');

const databaseUrl = fs.readFileSync(envFile, 'utf8').match(/DATABASE_URL=(\S+)/)[1];
const apiEnv = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  PORT: '4322',
  NODE_ENV: 'development',
  SESSION_SECRET: process.env.SESSION_SECRET || 'dev-session-secret-0123456789abcdef',
  YINGJI_ASSETS_DIR: path.join(root, 'frontend', 'assets'),
  COMIC_SHELF_SCHEDULER: process.env.COMIC_SHELF_SCHEDULER ?? '0',
  NOVEL_SHELF_WARM: process.env.NOVEL_SHELF_WARM ?? '0',
};

if (!(await waitPort(4322, 300))) {
  console.log('[api] starting on 4322…');
  start('api', process.execPath, [path.join(root, 'apps', 'api', 'dist', 'server.js')], { env: apiEnv });
  if (!(await waitPort(4322, 30000))) { console.error('[api] did not start'); process.exit(1); }
  console.log('[api] ready on http://127.0.0.1:4322');
} else console.log('[api] already running on 4322');

if (!(await waitPort(5173, 300))) {
  console.log('[web] starting Vite on 5173…');
  /* Run Vite through node so Windows does not need a shell for the .cmd shim. */
  start('web', process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--config', 'refactor/preview/vite.config.mjs']);
} else console.log('[web] already running on 5173');

console.log('\n  映集 v2  →  http://localhost:5173/movie\n  API      →  http://127.0.0.1:4322/health/ready\n  admin    →  http://localhost:5173/admin\n');
