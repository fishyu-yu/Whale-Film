import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { serveStatic } from '../dist/lib/static.mjs';

const index = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');

function request(server, pathname, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: pathname, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('静态服务通过真实 HTTP 支持页面深链且不扩大资源访问范围', async t => {
  const server = http.createServer((req, res) => serveStatic(req, res, req.url.split('?')[0]));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())));

  await t.test('根路径与各媒体合法页面、详情及末尾斜杠返回同一入口', async () => {
    for (const pathname of ['/', ...['movie', 'comic', 'novel', 'music'].flatMap(media =>
      ['', '/categories', '/history', '/favorites', '/search', '/detail/source%3Aid%20%E4%B8%AD'].flatMap(view =>
        [`/${media}${view}`, `/${media}${view}/`]))]) {
      const response = await request(server, `${pathname}?channel=movie&q=test`);
      assert.equal(response.status, 200, pathname);
      assert.match(response.headers['content-type'], /^text\/html/);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.body.toString(), index, pathname);
    }
  });

  await t.test('未知路径与看似页面的资源深路径保持 404', async () => {
    for (const pathname of ['/unknown', '/movies', '/movie/unknown', '/movie/categories/extra', '/comic/detail/', '/movie/app.js', '/comic/assets/missing.jpg', '/novel/detail/id/app.css', '/api/missing']) {
      const response = await request(server, pathname);
      assert.equal(response.status, 404, pathname);
      assert.notEqual(response.body.toString(), index, pathname);
    }
  });

  await t.test('敏感文件、内部模块及路径穿越不会回退入口', async () => {
    for (const pathname of ['/data/secret.key', '/secret.key', '/backup.db', '/backup.bak', '/server.js', '/lib/static.mjs', '/movie/detail/secret.db', '/movie/../data/secret.key', '/movie/%2e%2e/data/secret.key', '/movie/detail/%2e%2e%2fsecret.key']) {
      const response = await request(server, pathname);
      assert.ok([403, 404].includes(response.status), `${pathname}: ${response.status}`);
      assert.notEqual(response.body.toString(), index, pathname);
    }
  });

  await t.test('仅 GET 和 HEAD 可以使用页面回退', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      assert.equal((await request(server, '/movie/history', { method })).status, 404, method);
    }
  });

  await t.test('HEAD 深链与静态资源响应无正文并保留正确类型', async () => {
    for (const [pathname, type] of [['/movie/detail/tt0245429', /^text\/html/], ['/comic/history/', /^text\/html/], ['/app.css', /^text\/css/], ['/page-router.js', /^text\/javascript/]]) {
      const response = await request(server, pathname, { method: 'HEAD' });
      assert.equal(response.status, 200, pathname);
      assert.match(response.headers['content-type'], type);
      assert.equal(response.body.length, 0, pathname);
    }
    const compressed = await request(server, '/novel/detail/source%3Awork', { method: 'HEAD', headers: { 'accept-encoding': 'gzip' } });
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.equal(compressed.body.length, 0);
  });

  await t.test('页面支持 gzip 且根路径静态资源仍按原类型提供', async () => {
    const response = await request(server, '/music/favorites', { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(response.body).toString(), index);
    for (const [pathname, type] of [['/app.css', /^text\/css/], ['/page-router.js', /^text\/javascript/], ['/favicon.svg', /^image\/svg\+xml/]]) {
      const asset = await request(server, pathname);
      assert.equal(asset.status, 200, pathname);
      assert.match(asset.headers['content-type'], type);
      assert.notEqual(asset.body.toString(), index);
    }
  });

  await t.test('入口资源采用根路径，影视货架及页脚使用真实页面链接', () => {
    assert.doesNotMatch(index, /<base\b/i);
    for (const [, value] of index.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      assert.ok(value.startsWith('/') || value.startsWith('#') || /^https?:\/\//.test(value), value);
    }
    // Cache-busting versions change with releases; keep validating the root asset path.
    assert.match(index, /src="\/app\.js\?v=[A-Za-z0-9._-]+"/);
    assert.match(index, /href="\/movie\/history"/);
    for (const channel of ['movie', 'tv', 'anime']) {
      assert.ok(index.includes(`href="/movie/categories?channel=${channel}"`));
    }
    assert.match(index, /class="footer-brand" href="\/movie"/);
  });
});
