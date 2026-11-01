import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pgFixture } from './pg-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const rule = {
  bookSourceName: '原创 API 源', bookSourceUrl: 'https://public.example', searchUrl: '/search?q={{key}}',
  ruleSearch: { bookList: '.book', name: 'a@text', bookUrl: 'a@href' },
  ruleToc: { chapterList: '.chapters a', chapterName: 'text', chapterUrl: 'href' },
  ruleContent: { content: '#content p@text' },
};

test('真实 HTTP + 隔离 PG：合集导入、重复更新、停用保护、权限和 URL 内网拦截', { skip: !process.env.DATABASE_URL && !process.env.TEST_DATABASE_URL, timeout: 90000 }, async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yingji-legado-api-'));
  let fixture, app;
  t.after(async () => {
    if (app && app.exitCode === null) {
      app.kill();
      await new Promise(resolve => { const timer = setTimeout(resolve, 5000); app.once('exit', () => { clearTimeout(timer); resolve(); }); });
    }
    await fixture?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  fixture = await pgFixture({ dataDir });
  await fixture.db.prepare('UPDATE reading_sources SET enabled=false').run();
  app = spawn(process.execPath, ['backend/server.js'], { cwd: root, env: fixture.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let output = '', errors = '';
    const timer = setTimeout(() => reject(new Error('测试应用启动超时：' + errors.slice(-500))), 20000);
    app.stdout.on('data', value => { output += value; const match = /Listening on http:\/\/0\.0\.0\.0:(\d+)/.exec(output); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
    app.stderr.on('data', value => { errors += value; });
    app.once('exit', code => { clearTimeout(timer); reject(new Error('测试应用退出 ' + code + '：' + errors.slice(-500))); });
  });
  const base = 'http://127.0.0.1:' + port;
  async function request(url, body, token) {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  const login = await request('/api/auth/login', { username: 'admin', password: 'admin12345678' });
  assert.equal(login.status, 200);
  const changed = await request('/api/auth/change-password', { oldPassword: 'admin12345678', newPassword: 'testLegadoAdmin12345678' }, login.data.token);
  assert.equal(changed.status, 200);
  const token = changed.data.token;
  assert.equal((await request('/api/admin/reading/sources', { legado: [rule] })).status, 403);
  const bad = { ...rule, bookSourceName: '不兼容脚本源', bookSourceUrl: 'https://unsupported.example', searchUrl: '@js:process.exit()' };
  const imported = await request('/api/admin/reading/sources', { legado: JSON.stringify([rule, bad]) }, token);
  assert.equal(imported.status, 200, imported.data.error);
  assert.equal(imported.data.total, 2);
  assert.equal(imported.data.imported, 2);
  assert.equal(imported.data.disabled, 1);
  assert.equal(imported.data.errors.length, 1);
  const source = imported.data.sources.find(source => source.enabled);
  const unsupported = imported.data.sources.find(source => !source.enabled);
  assert.equal((await request('/api/admin/reading/sources/' + unsupported.id + '/enabled', { enabled: true }, token)).status, 409);
  const publicSources = await request('/api/novel/sources');
  assert.equal(publicSources.data.items.some(row => row.id === unsupported.id), false);
  assert.equal(publicSources.data.items.some(row => row.id === source.id), true);
  const repeat = await request('/api/admin/reading/sources', { legado: [rule, bad] }, token);
  assert.equal(repeat.data.sources[0].id, source.id);
  assert.equal((await fixture.db.prepare("SELECT count(*) c FROM reading_sources WHERE engine='legado'").get()).c, 2);
  const badUpdate = await request('/api/admin/reading/sources', { legado: [{ ...bad, bookSourceUrl: rule.bookSourceUrl }] }, token);
  assert.equal(badUpdate.status, 200);
  assert.equal(badUpdate.data.imported, 0);
  assert.match(badUpdate.data.errors.at(-1).error, /保留原有/);
  assert.equal((await fixture.db.prepare('SELECT enabled FROM reading_sources WHERE id=?').get(source.id)).enabled, true);
  const single = await request('/api/admin/reading/sources', { legado: rule }, token);
  assert.equal(single.data.source.id, source.id);
  const privateUrl = await request('/api/admin/reading/sources', { legadoUrl: 'http://127.0.0.1/private' }, token);
  assert.equal(privateUrl.status, 400);
  assert.match(privateUrl.data.error, /公网/);
  assert.equal((await request('/api/admin/reading/sources', { legado: [] }, token)).status, 400);
  assert.equal((await request('/api/admin/reading/sources', { legado: rule, legadoUrl: 'https://public.example' }, token)).status, 400);
  const oversized = await request('/api/admin/reading/sources', { legado: JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ ...rule, bookSourceUrl: 'https://source-' + i + '.example', bookSourceComment: 'x'.repeat(1000) }))) }, token);
  assert.equal(oversized.status, 200, oversized.data.error);
  assert.equal(oversized.data.imported, 100);
});
