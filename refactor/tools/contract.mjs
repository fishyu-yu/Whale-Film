/* Compares legacy and new API responses for the same request: status + JSON shape. */
const OLD = process.env.OLD_BASE || 'http://127.0.0.1:4321';
const NEW = process.env.NEW_BASE || 'http://127.0.0.1:4332';

const CASES = [
  ['GET', '/api/filters'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&sort=curated'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&sort=newest'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&channel=tv'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&genre=%E7%A7%91%E5%B9%BB'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&q=%E6%98%9F'],
  ['GET', '/api/movies?pagination=cursor&pageSize=5&yearBefore=2000'],
  ['GET', '/api/movies?pageSize=5&page=2'],
  ['GET', '/api/movies/imdb%3Att0245429'],
  ['GET', '/api/movies/imdb%3Att0245429/related'],
  ['GET', '/api/home'],
  ['GET', '/api/shelves'],
  ['GET', '/api/hero'],
  ['GET', '/api/comic/sources'],
  ['GET', '/api/comic/categories'],
  ['GET', '/api/comic/shelves'],
  ['GET', '/api/comic/shelves?genre=%E7%88%B1%E6%83%85'],
  ['GET', '/api/novel/sources'],
  ['GET', '/api/novel/shelves'],
  ['GET', '/api/reading/catalog?kind=comic'],
  ['GET', '/api/reading/catalog?kind=novel'],
  ['GET', '/api/auth/me'],
  ['GET', '/api/admin/users'],
  ['POST', '/api/movies/lookup', { ids: ['imdb:tt0245429'] }],
  ['GET', '/api/movies?pagination=cursor&pageSize=61'],
  ['GET', '/api/movies?sort=bogus'],
  ['GET', '/api/search'],
];

const shape = (v, depth = 0) => {
  if (depth > 6) return '…';
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k], depth + 1)]));
  return typeof v;
};
const types = (v, depth = 0) => {
  if (depth > 6) return '…';
  if (Array.isArray(v)) return v.length ? [types(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, types(v[k], depth + 1)]));
  return typeof v;
};

async function call(base, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text.slice(0, 200); }
  return { status: res.status, json, headers: Object.fromEntries([...res.headers].filter(([k]) => ['cache-control', 'content-type'].includes(k))) };
}

let failures = 0;
for (const [method, path, body] of CASES) {
  let a, b;
  try { a = await call(OLD, method, path, body); } catch (e) { a = { status: 'ERR', json: e.message }; }
  try { b = await call(NEW, method, path, body); } catch (e) { b = { status: 'ERR', json: e.message }; }
  const sameStatus = a.status === b.status;
  const sa = JSON.stringify(types(a.json)), sb = JSON.stringify(types(b.json));
  const sameShape = sa === sb;
  if (!sameStatus || !sameShape) failures++;
  console.log(`${sameStatus && sameShape ? 'OK  ' : 'DIFF'} ${method.padEnd(4)} ${path.padEnd(62)} old=${a.status} new=${b.status}`);
  if (!sameShape) {
    console.log('   old:', sa.slice(0, 600));
    console.log('   new:', sb.slice(0, 600));
  }
  if (!sameStatus) console.log('   old body:', JSON.stringify(a.json).slice(0, 300), '\n   new body:', JSON.stringify(b.json).slice(0, 300));
}
console.log(`\n${CASES.length - failures}/${CASES.length} match`);
process.exit(failures ? 1 : 0);
