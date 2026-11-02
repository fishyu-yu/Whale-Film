/* Median + p95 latency per endpoint, old (4322) vs new (4332). */
const ENDPOINTS = [
  '/api/filters', '/api/home', '/api/movies?pagination=cursor&pageSize=60&sort=curated',
  '/api/movies?pagination=cursor&pageSize=60&sort=newest', '/api/movies?pagination=cursor&pageSize=60&genre=%E7%A7%91%E5%B9%BB',
  '/api/movies?pagination=cursor&pageSize=60&q=%E6%98%9F', '/api/comic/sources', '/api/comic/shelves',
  '/api/comic/shelves?genre=%E5%86%92%E9%99%A9', '/api/novel/sources', '/api/novel/shelves', '/api/reading/catalog?kind=comic',
];
const BASE = { old: 'http://127.0.0.1:4322', new: 'http://127.0.0.1:4332' };
const RUNS = 15;

async function measure(base, path) {
  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    const res = await fetch(base + path);
    await res.arrayBuffer();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(times.length / 2)], p95: times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] };
}

const rows = [];
for (const path of ENDPOINTS) {
  const old = await measure(BASE.old, path);
  const neu = await measure(BASE.new, path);
  rows.push({ path, old, neu, ratio: neu.median / old.median });
  console.log(
    path.padEnd(66),
    `old ${old.median.toFixed(1).padStart(6)}ms p95 ${old.p95.toFixed(1).padStart(6)}`,
    ` new ${neu.median.toFixed(1).padStart(6)}ms p95 ${neu.p95.toFixed(1).padStart(6)}`,
    ` ratio ${(neu.median / old.median).toFixed(2)}`,
  );
}
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log('\nmedian latency ratio (new/old):', median(rows.map(r => r.ratio)).toFixed(2));
console.log('median p95 ratio (new/old):', median(rows.map(r => r.neu.p95 / r.old.p95)).toFixed(2));
