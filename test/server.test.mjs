/* 服务端冒烟测试：node --test test/
   每次运行用临时数据目录启动独立实例，不触碰真实数据。 */
import { test, before, after } from 'node:test';
import {pgFixture} from './pg-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = mkdtempSync(join(tmpdir(), 'yingji-test-'));
let child, fixture;
let base = '';

const get = (path, token) => fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
const post = (path, body, token) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body)
});

before(async () => {
  fixture=await pgFixture({dataDir});
  child = spawn(process.execPath, ['dist/server.js'], {
    cwd: projectRoot,
    env: fixture.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
    child.stdout.on('data', d => {
      buf += d;
      const m = buf.match(/Listening on http:\/\/0\.0\.0\.0:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.stderr.on('data', d => process.stderr.write(d));
    child.on('exit', code => reject(new Error('server exited early: ' + code)));
  });
  base = `http://127.0.0.1:${port}`;
  /* 等待端口就绪 */
  for (let i = 0; i < 50; i++) {
    try { const r = await get('/'); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server not ready');
});

after(async () => {
  child?.kill();
  await fixture?.close();
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
});

test('静态页与分页片库正常，全量接口默认关闭', async () => {
  const home = await get('/');
  assert.equal(home.status, 200);
  assert.ok((await home.text()).includes('映集'));
  const catalog = await get('/catalog.json');
  assert.equal(catalog.status, 410);
  const paged = await get('/api/movies?pagination=cursor');
  assert.equal(paged.status,200);
  const data = await paged.json();
  assert.ok(Array.isArray(data.items));
});

test('敏感文件被静态服务封禁', async () => {
  assert.equal((await get('/data/secret.key')).status, 403);
  assert.equal((await get('/data/movie.db')).status, 403);
  assert.equal((await get('/data/users.json.pre-sqlite.bak')).status, 403);
  assert.equal((await get('/catalog.json.pre-sqlite.bak')).status, 403);
});

test('旧快照接口停用，未登录增量历史被拒绝',async()=>{
 assert.equal((await get('/api/watched')).status,401);
 assert.equal((await post('/api/watched/sync',{items:[]})).status,410);
});

test('强制改密：未改密不能管理，改密后旧会话吊销', async () => {
  const login = await post('/api/auth/login', { username: 'admin', password: 'admin12345678' });
  assert.equal(login.status, 200);
  const { token, user } = await login.json();
  assert.equal(user.mustChangePassword, true);

  const blocked = await get('/api/admin/users', token);
  assert.equal(blocked.status, 403);
  assert.equal((await get('/api/admin/quark/sources', token)).status, 403);
  assert.ok((await blocked.json()).error.includes('默认密码'));

  const change = await post('/api/auth/change-password', { oldPassword: 'admin12345678', newPassword: 'newAdmin999999' }, token);
  assert.equal(change.status, 200);
  const { token: newToken } = await change.json();
  assert.ok(newToken && newToken !== token, '应返回新 token');

  assert.equal((await get('/api/auth/me', token)).status, 401, '旧 token 应已失效');
  const users = await get('/api/admin/users', newToken);
  assert.equal(users.status, 200);
  assert.ok((await users.json()).users.length >= 1);
});

test('管理接口未登录返回 403', async () => {
  assert.equal((await get('/api/admin/users')).status, 403);
});

test('夸克后台接口拒绝未登录和普通用户，管理员可保存来源且凭证不公开', async () => {
  assert.equal((await get('/api/admin/quark/sources')).status, 403);
  const signup = await post('/api/auth/register', { username: '夸克权限测试', password: 'quarkUser123456' });
  const normal = await signup.json();
  assert.equal((await get('/api/admin/quark/sources', normal.token)).status, 403);
  const login = await post('/api/auth/login', { username: 'admin', password: 'newAdmin999999' });
  const { token } = await login.json();
  const saved = await post('/api/admin/quark/sources/save', { name: '后台夸克', rootPath: '影视' }, token);
  assert.equal(saved.status, 200);
  const { source } = await saved.json();
  assert.equal(source.status, 'DISCONNECTED');
  assert.equal((await post(`/api/admin/quark/sources/${source.id}/login`, {}, normal.token)).status, 403);
  const listing = await (await get('/api/admin/quark/sources', token)).json();
  assert.equal(listing.sources[0].name, '后台夸克');
  assert.equal('credentials' in listing.sources[0], false);
  assert.equal((await get('/lib/quark-client.mjs')).status, 404);
  assert.equal((await get('/data/quark.key')).status, 403);
});

test('搜索接口返回结构正确', async () => {
  const r = await get('/api/search?q=不存在的关键词xyz');
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.ok(Array.isArray(data.results));
});

test('注册限流：同 IP 超过 10 次/小时返回 429', async () => {
  /* 此前测试已注册 2 个账号（占用 2 次配额），再注册到超限 */
  let last = 200;
  let i = 0;
  while (last !== 429 && i < 20) {
    i++;
    last = (await post('/api/auth/register', { username: `限流测试${String(i).padStart(2, '0')}`, password: 'pass123456789' })).status;
  }
  assert.equal(last, 429, '第 11 次注册应被限流');
});

test('公开配置接口正常', async () => {
  assert.equal((await get('/api/shelves')).status, 200);
  assert.equal((await get('/api/hero')).status, 200);
});

test('片库分页接口：分页、筛选、排序、搜索', async () => {
  /* 造数据：admin 密码已在「强制改密」用例中改为 newAdmin999999 */
  const login = await post('/api/auth/login', { username: 'admin', password: 'newAdmin999999' });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const seed = [
    { id: 'test:m1', title: '测试影片甲', channel: 'movie', year: 2020, genres: '科幻', countries: '美国', language: '英语', order: 1, poster: 'assets/test1.jpg' },
    { id: 'test:m2', title: '测试剧集乙', channel: 'tv', year: 2010, genres: '悬疑', countries: '日本', language: '日语', order: 2, poster: 'assets/test2.jpg' },
    { id: 'test:m3', title: '测试影片丙', channel: 'movie', year: 2024, genres: '科幻', countries: '美国', language: '英语', order: 3, poster: 'assets/test3.jpg' }
  ];
  for (const m of seed) {
    const r = await post('/api/admin/movies/save', { movie: m }, token);
    assert.equal(r.status, 200, `创建测试影片失败: ${JSON.stringify(await r.json())}`);
  }

  /* 分页结构与翻页 */
  let r = await get('/api/movies?pageSize=2&page=1');
  assert.equal(r.status, 200);
  let d = await r.json();
  assert.equal(d.total, 3);
  assert.equal(d.pages, 2);
  assert.equal(d.items.length, 2);
  assert.deepEqual(d.items.map(m => m.id), ['test:m1', 'test:m2']);
  d = await (await get('/api/movies?pageSize=2&page=2')).json();
  assert.deepEqual(d.items.map(m => m.id), ['test:m3']);
  d = await (await get('/api/movies?page=99')).json();
  assert.deepEqual(d.items, [], '越界页应返回空列表');

  /* 筛选 */
  assert.equal((await (await get('/api/movies?channel=movie')).json()).total, 2);
  assert.equal((await (await get('/api/movies?channel=tv')).json()).total, 1);
  assert.equal((await (await get('/api/movies?genre=科幻')).json()).total, 2);
  assert.equal((await (await get('/api/movies?region=日本')).json()).total, 1);
  assert.equal((await (await get('/api/movies?language=日语')).json()).total, 1);
  assert.equal((await (await get('/api/movies?yearBefore=2015')).json()).total, 1);
  assert.equal((await (await get('/api/movies?year=2020')).json()).total, 1);
  /* 组合筛选 */
  d = await (await get('/api/movies?genre=科幻&channel=tv')).json();
  assert.equal(d.total, 0);
  assert.equal((await get('/api/movies?channel=nope')).status, 400, '非法频道应 400');

  /* 排序 */
  d = await (await get('/api/movies?sort=newest&pageSize=1')).json();
  assert.equal(d.items[0].id, 'test:m3', 'newest 应最新年份在前');
  assert.equal((await get('/api/movies?sort=rating')).status, 200);
  assert.equal((await get('/api/movies?sort=title')).status, 200);

  /* 搜索（FTS 路径与 LIKE 降级路径） */
  d = await (await get('/api/movies?q=测试影片')).json();
  assert.equal(d.total, 2, 'FTS 搜索应命中两部电影');
  d = await (await get('/api/movies?q=测试影片&yearBefore=2022')).json();
  assert.equal(d.total, 1, 'FTS 搜索 + 年份筛选应叠加');
  d = await (await get('/api/movies?q=测试&channel=tv')).json();
  assert.equal(d.total, 1, 'LIKE 搜索 + 频道筛选应叠加');
  d = await (await get('/api/movies?q=乙')).json();
  assert.equal(d.total, 1, '单字搜索应走 LIKE 降级');
  d = await (await get('/api/movies?q=测试&pageSize=1&page=2')).json();
  assert.equal(d.total, 3, '搜索分页 total 应稳定');
});
