#!/usr/bin/env node
/* 轻量压力测试：不引第三方依赖，按并发持续打若干接口，输出 p50/p95/p99、RPS 与错误率。
   目的不是跑分，而是对比「改动前 / 改动后」「本地 / 线上」同一组参数下的差异。

   用法：
     node scripts/stress.mjs --base http://127.0.0.1:4321 --concurrency 20 --seconds 20
     node scripts/stress.mjs --base https://jp.xiiyuu.de --concurrency 40 --seconds 30 --only api
     node scripts/stress.mjs ... --json out.json     同时输出机器可读结果

   注意：--only api 只打本地数据库/内存就能出的接口；默认包含会向上游源站取数的
   分类与浏览接口，上游限流会污染结论，跨环境对比请固定同一组 --only。 */
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const at = args.indexOf('--' + name);
  if (at < 0) return fallback;
  const value = args[at + 1];
  return value === undefined || value.startsWith('--') ? true : value;
};

const base = String(arg('base', 'http://127.0.0.1:4321')).replace(/\/$/, '');
const concurrency = Math.max(1, Number(arg('concurrency', 16)) || 16);
const seconds = Math.max(1, Number(arg('seconds', 15)) || 15);
const only = String(arg('only', 'all'));
const jsonOut = arg('json', '');
const timeoutMs = Math.max(1000, Number(arg('timeout', 20000)) || 20000);
const sourceId = String(arg('source', 'src-5752ce90f6f4'));

/* 只读接口，不产生写入，访客身份即可。静态页与 API 分开统计。 */
const ENDPOINTS = [
  { key: 'page', path: '/comic', group: 'static', weight: 1 },
  { key: 'sources', path: '/api/comic/sources', group: 'api', weight: 3 },
  { key: 'shelves', path: '/api/comic/shelves', group: 'api', weight: 3 },
  { key: 'shelves-src', path: `/api/comic/shelves?source=${encodeURIComponent(sourceId)}`, group: 'api', weight: 2 },
  { key: 'categories', path: '/api/comic/categories', group: 'upstream', weight: 1 },
  { key: 'novel-sources', path: '/api/novel/sources', group: 'api', weight: 1 },
  { key: 'novel-shelves', path: '/api/novel/shelves', group: 'upstream', weight: 1 }
];

const picked = ENDPOINTS.filter(item => {
  if (only === 'all') return true;
  if (only === 'api') return item.group === 'api';
  return item.group === only || item.key === only;
});
if (!picked.length) {
  console.error('没有匹配的接口：--only 取值 all|api|static|upstream|<endpoint-key>');
  process.exit(2);
}

/* 按权重铺成轮询序列，保证每个接口都拿到足够样本。 */
const plan = picked.flatMap(item => Array.from({ length: item.weight }, () => item));

const stats = new Map(picked.map(item => [item.key, { key: item.key, path: item.path, group: item.group, lat: [], errors: 0, statuses: new Set() }]));
let requests = 0;
let startedAt = 0;

async function hit(item) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const response = await fetch(base + item.path, {
      signal: controller.signal,
      headers: { accept: item.group === 'api' ? 'application/json' : 'text/html' }
    });
    await response.arrayBuffer();
    const record = stats.get(item.key);
    record.lat.push(performance.now() - t0);
    record.statuses.add(response.status);
    if (!response.ok) record.errors++;
  } catch {
    const record = stats.get(item.key);
    record.lat.push(performance.now() - t0);
    record.errors++;
    record.statuses.add(0);
  } finally {
    clearTimeout(timer);
    requests++;
  }
}

const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[at];
};
const round = value => Math.round(value * 10) / 10;

async function worker(deadline) {
  let index = Math.floor(Math.random() * plan.length);
  while (performance.now() < deadline) {
    const item = plan[index++ % plan.length];
    await hit(item);
  }
}

/* 预热：避开冷启动与首次分类抓取，否则基线全被首包拖偏。 */
async function warm() {
  for (const item of picked) {
    try {
      const response = await fetch(base + item.path, { signal: AbortSignal.timeout(timeoutMs) });
      await response.arrayBuffer();
    } catch {}
  }
}

console.log(`目标 ${base}　并发 ${concurrency}　时长 ${seconds}s　接口 ${picked.map(item => item.key).join(', ')}`);
await warm();
startedAt = performance.now();
const deadline = startedAt + seconds * 1000;
await Promise.all(Array.from({ length: concurrency }, () => worker(deadline)));
const elapsed = (performance.now() - startedAt) / 1000;

const rows = [...stats.values()].map(record => {
  const sorted = [...record.lat].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    key: record.key,
    group: record.group,
    n: sorted.length,
    rps: round(sorted.length / elapsed),
    avg: round(sum / Math.max(1, sorted.length)),
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] || 0),
    err: record.errors,
    statuses: [...record.statuses].sort().join('/')
  };
});

const pad = (value, width) => String(value).padEnd(width);
console.log('');
console.log(pad('接口', 16) + pad('分组', 10) + pad('样本', 8) + pad('RPS', 9) + pad('平均', 9) + pad('p50', 9) + pad('p95', 9) + pad('p99', 9) + pad('最大', 9) + pad('错误', 7) + '状态码');
for (const row of rows) {
  console.log(pad(row.key, 16) + pad(row.group, 10) + pad(row.n, 8) + pad(row.rps, 9) + pad(row.avg, 9) + pad(row.p50, 9) + pad(row.p95, 9) + pad(row.p99, 9) + pad(row.max, 9) + pad(row.err, 7) + row.statuses);
}
const totalErrors = rows.reduce((total, row) => total + row.err, 0);
console.log('');
console.log(`总请求 ${requests}，${round(requests / elapsed)} RPS，错误 ${totalErrors}（${round((totalErrors / Math.max(1, requests)) * 100)}%）`);

if (jsonOut) {
  const payload = { base, concurrency, seconds: Number(elapsed.toFixed(1)), requests, rows, totalErrors };
  writeFileSync(String(jsonOut), JSON.stringify(payload, null, 2));
  console.log(`结果已写入 ${jsonOut}`);
}
