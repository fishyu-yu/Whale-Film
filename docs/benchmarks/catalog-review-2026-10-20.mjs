// 隔离的 SQLite 查询基准：不打开项目数据库，不启动服务，不修改业务代码。
// 运行：node docs/benchmarks/catalog-review-2026-10-20.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { cpus, totalmem } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const require = createRequire(resolve(root, 'backend/package.json'));
const Database = require('better-sqlite3');
const source = readFileSync(resolve(root, 'scripts/legacy/sqlite-db-source.txt'), 'utf8');
const ddl = source.match(/db\.exec\(`([\s\S]*?)`\);/)?.[1];
if (!ddl) throw new Error('无法从当前 db.mjs 提取建表语句');

const db = new Database(':memory:');
db.exec(ddl);
const report = {
  createdAt: new Date().toISOString(),
  node: process.version,
  sqlite: db.prepare('SELECT sqlite_version() AS version').get().version,
  cpu: cpus()[0]?.model,
  ramGiB: Math.round(totalmem() / 1024 ** 3),
  method: '同一进程内存库；当前建表语句；模拟影片；每项预热1次、采样3次取中位数；计数与取页合计。不是 HTTP 并发压测，也不是 PostgreSQL 实测。',
  samples: []
};

const seed = db.prepare(`
  WITH RECURSIVE seq(n) AS (
    SELECT ? UNION ALL SELECT n + 1 FROM seq WHERE n < ?
  )
  INSERT INTO movies (
    id,ord,title,originalTitle,year,channel,type,genres,countries,language,
    director,runtime,summary,poster,py,pyAb,extra
  )
  SELECT 'bench:' || printf('%07d', n), n, '模拟影片' || n, 'Bench Movie ' || n,
    1980 + n % 46,
    CASE WHEN n % 10 < 7 THEN 'movie' WHEN n % 10 < 9 THEN 'tv' ELSE 'anime' END,
    'movie',
    CASE WHEN n % 5 = 0 THEN '["科幻","剧情"]' ELSE '["剧情"]' END,
    CASE WHEN n % 3 = 0 THEN '["中国"]' ELSE '["美国"]' END,
    CASE WHEN n % 3 = 0 THEN '中文' ELSE '英语' END,
    '导演' || n % 1000, 100 + n % 60,
    'A synthetic film description for isolated query evaluation. A synthetic film description for isolated query evaluation.',
    'assets/bench-' || n || '.webp', 'moniyingpian' || n, 'mnyp' || n,
    '{"imdbRating":' || (5.0 + n % 50 / 10.0) || '}'
  FROM seq
`);

const cases = [
  { name: 'curated_page_1', where: '', order: 'm.ord, m.id', offset: 0, args: [] },
  { name: 'curated_page_10000', where: '', order: 'm.ord, m.id', offset: 239976, args: [] },
  { name: 'genre_page_1', where: `AND m.genres LIKE ? ESCAPE '\\'`, order: 'm.ord, m.id', offset: 0, args: ['%"科幻"%'] },
  { name: 'newest_page_1', where: '', order: 'm.year DESC, m.ord, m.id', offset: 0, args: [] },
  { name: 'rating_page_1', where: '', order: "CAST(json_extract(m.extra, '$.imdbRating') AS REAL) DESC, CAST(json_extract(m.extra, '$.rating') AS REAL) DESC, m.ord, m.id", offset: 0, args: [] },
  { name: 'short_search_miss', where: `AND (m.title LIKE ? ESCAPE '\\' OR m.originalTitle LIKE ? ESCAPE '\\' OR m.py LIKE ? ESCAPE '\\' OR m.pyAb LIKE ? ESCAPE '\\')`, order: 'm.ord, m.id', offset: 0, args: Array(4).fill('%未名%') }
];

function measure(name, run, plans) {
  run();
  const times = [];
  let result;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    result = run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { name, medianMs: Number(times[1].toFixed(3)), minMs: Number(times[0].toFixed(3)), maxMs: Number(times[2].toFixed(3)), ...result, plans };
}

function suite(size, mode) {
  const queries = cases.map(c => {
    const countSql = `SELECT COUNT(*) c FROM movies m WHERE 1=1 ${c.where}`;
    const pageSql = `SELECT m.* FROM movies m WHERE 1=1 ${c.where} ORDER BY ${c.order} LIMIT ? OFFSET ?`;
    const count = db.prepare(countSql);
    const page = db.prepare(pageSql);
    return measure(c.name, () => ({ total: count.get(...c.args).c, returned: page.all(...c.args, 24, c.offset).length }), {
      count: db.prepare('EXPLAIN QUERY PLAN ' + countSql).all(...c.args).map(r => r.detail),
      page: db.prepare('EXPLAIN QUERY PLAN ' + pageSql).all(...c.args, 24, c.offset).map(r => r.detail)
    });
  });
  if (mode === 'with_candidate_indexes' && size === 1000000) {
    const sql = 'SELECT m.* FROM movies m WHERE (m.ord,m.id) > (?,?) ORDER BY m.ord,m.id LIMIT ?';
    const stmt = db.prepare(sql);
    queries.push(measure('keyset_after_239976_without_count', () => ({ returned: stmt.all(239976, 'bench:0239976', 24).length }), {
      page: db.prepare('EXPLAIN QUERY PLAN ' + sql).all(239976, 'bench:0239976', 24).map(r => r.detail)
    }));
  }
  return { rows: size, mode, queries };
}

try {
  let previous = 0;
  for (const size of [100000, 1000000]) {
    const start = performance.now();
    db.transaction(() => seed.run(previous + 1, size))();
    previous = size;
    process.stderr.write(`Seeded ${size} rows in ${(performance.now() - start).toFixed(0)} ms\n`);
    const result = suite(size, 'current_schema');
    report.samples.push(result);
    console.log(JSON.stringify(result));
  }
  db.exec(`
    CREATE INDEX bench_movies_ord ON movies(ord,id);
    CREATE INDEX bench_movies_channel_ord ON movies(channel,ord,id);
    CREATE INDEX bench_movies_newest ON movies(year DESC,ord,id);
    CREATE INDEX bench_movies_rating ON movies(
      CAST(json_extract(extra,'$.imdbRating') AS REAL) DESC,
      CAST(json_extract(extra,'$.rating') AS REAL) DESC,ord,id
    );
    ANALYZE;
  `);
  const indexed = suite(1000000, 'with_candidate_indexes');
  report.samples.push(indexed);
  console.log(JSON.stringify(indexed));
  report.sampleJsonBytes = Buffer.byteLength(JSON.stringify(db.prepare('SELECT * FROM movies LIMIT 1').get()));
  report.peakSampleRssMiB = Math.round(process.memoryUsage().rss / 1024 ** 2);
  const output = resolve(here, 'catalog-review-2026-10-20.json');
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(`Saved ${output}`);
} finally {
  db.close();
}
