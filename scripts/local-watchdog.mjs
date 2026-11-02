#!/usr/bin/env node
/* 本地预览看门狗：每 10 秒检查 PG(55432)/API(4322)/前端(4321)，端口不在就拉起，进程崩了自动重启。
   用法：node scripts/local-watchdog.mjs   （前台常驻；关掉窗口即停止守护，服务本身不受影响）
   手动重启某个服务：node scripts/local-watchdog.mjs --restart api web
   同一个服务 30 秒内只允许拉起一次，防止崩溃循环刷日志。 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const restartArgs = process.argv.slice(2).includes('--restart') ? process.argv.slice(process.argv.indexOf('--restart') + 1) : [];
const log = fs.openSync(path.join(root, 'watchdog.log'), 'a');
const say = message => fs.writeSync(log, `${new Date().toLocaleString('zh-CN', { hour12: false })} ${message}\n`);

const waitPort = (port, timeoutMs = 45000) => new Promise(resolve => {
  const started = Date.now();
  const probe = () => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('error', () => { socket.destroy(); Date.now() - started > timeoutMs ? resolve(false) : setTimeout(probe, 800); });
  };
  probe();
});

const SERVICES = {
  pg: {
    port: 55432,
    file: 'scripts/dev-postgres.mjs',
    cwd: root,
    env: {},
  },
  api: {
    port: 4322,
    file: 'backend/server.js',
    cwd: path.join(root, 'backend'),
    env: {}, // --env-file 在 args 里
    args: ['--env-file=' + path.join(root, '.local-postgres', 'app.env')],
  },
  web: {
    port: 4321,
    file: 'frontend/serve.mjs',
    cwd: path.join(root, 'frontend'),
    env: { PORT: '4321', API_TARGET: 'http://127.0.0.1:4322' },
  },
};

const lastStart = new Map();
const children = new Map();

async function ensure(name, { wait = false } = {}) {
  const service = SERVICES[name];
  const up = await waitPort(service.port, 800);
  if (up) return true;
  const at = Date.now();
  if (at - (lastStart.get(name) || 0) < 30 * 1000) { say(`${name}: 30 秒内已重启过，跳过`); return false; }
  lastStart.set(name, at);
  say(`${name}: 端口 ${service.port} 不通，拉起 ${service.file}`);
  const child = spawn(process.execPath, [...(service.args || []), path.join(root, service.file)], {
    cwd: service.cwd,
    stdio: ['ignore', log, log],
    windowsHide: true,
    detached: true,
    env: { ...process.env, ...service.env },
  });
  child.unref();
  children.set(name, child);
  child.on('exit', code => { say(`${name}: 进程退出（code=${code}）`); if (children.get(name) === child) children.delete(name); });
  if (wait) say(`${name}: ${await waitPort(service.port) ? '已就绪' : '等待超时'}`);
  return true;
}

/* 命令行 --restart api web：先杀掉对应端口占用者再拉起。 */
if (restartArgs.length) {
  for (const name of restartArgs) {
    const service = SERVICES[name];
    if (!service) { console.error(`未知服务：${name}（可选 pg api web）`); process.exit(2); }
    say(`${name}: 手动重启`);
    await ensure(name, { wait: true });
  }
  process.exit(0);
}

console.log('本地预览看门狗已启动：PG 55432 / API 4322 / Web 4321，每 10 秒巡检。Ctrl+C 停止守护。');
say('watchdog start');
for (const name of Object.keys(SERVICES)) await ensure(name, { wait: name === 'api' || name === 'web' });
setInterval(() => { for (const name of Object.keys(SERVICES)) ensure(name).catch(() => {}); }, 10 * 1000);
