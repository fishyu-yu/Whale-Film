/* Real HTTP + isolated PostgreSQL integration, with a local Suwayomi-contract server.
   No requests are made to public manga/novel services and no production rows are changed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pgFixture } from './pg-fixture.mjs';
import { alignChapter, identityKeys, normalize } from '../backend/lib/reading-identity.mjs';

/* 迁移 010 删除了 comics/novels：漫画与小说不再落库，作品目录和「自动换源合并同一作品」
   这两条链路没有库内作品可依托。相关用例保留原文，等改到虚拟作品路径后再启用，
   不要直接删掉——它们描述的身份合并规则仍是需求。 */
const LEGACY_LIBRARY_SKIP = '漫画/小说不再落库（迁移 010）：库内作品目录与自动换源合并用例待迁移到虚拟作品路径';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7FoAAAAASUVORK5CYII=', 'base64');

test('chapter alignment preserves same-source offsets and requires an unambiguous cross-source match', () => {
  const old = { chapterId: 'old-1', chapterTitle: '第二卷 第十二章 重逢', chapterIndex: 11, position: 0.6, page: 5 };
  assert.deepEqual(alignChapter(old, [{ id: 'old-1', title: old.chapterTitle }]), {
    chapterId: 'old-1', position: 0.6, page: 5, matchedBy: 'id', requiresChoice: false,
  });
  const switched = alignChapter(old, [{ id: 'new-1', title: '第2卷 第12章 重逢' }]);
  assert.equal(switched.chapterId, 'new-1');
  assert.equal(switched.position, 0);
  assert.equal(switched.page, 0);
  assert.equal(switched.requiresChoice, false);
  const ambiguous = alignChapter(old, [{ id: 'new-1', title: '第2卷 第12章 A' }, { id: 'new-2', title: '第2卷 第12章 B' }]);
  assert.equal(ambiguous.requiresChoice, true);
  assert.equal(ambiguous.chapterId, null);
  assert.equal(alignChapter(old, [{ id: 'at-same-index', index: 11, title: '第十四章 新旅程' }]).requiresChoice, true);
  assert.notDeepEqual(identityKeys('novel', { title: '同名书', author: '甲' }), identityKeys('novel', { title: '同名书', author: '乙' }));
  assert.deepEqual(identityKeys('novel', { title: '同名书', author: '' }), []);
  assert.equal(normalize('異界旅程'), normalize('异界旅程'));
});

test('reading routes keep works, sources and account state separate', { timeout: 90000 }, async t => {
  let app, fixture, upstream;
  const dataDir = mkdtempSync(join(tmpdir(), 'yingji-reading-service-'));
  const traffic = { search: 0, chapters: 0, pages: 0, images: 0, covers: 0, knownSeen: 0, unknownSeen: 0 };
  let upstreamBase = '', base = '';
  t.after(async () => {
    if (app && app.exitCode === null) {
      app.kill();
      await new Promise(resolve => { const timer = setTimeout(resolve, 3000); app.once('exit', () => { clearTimeout(timer); resolve(); }); });
    }
    if (upstream) await new Promise(resolve => { upstream.closeAllConnections(); upstream.close(resolve); });
    await fixture?.close();
    const target = resolve(dataDir), parent = resolve(tmpdir());
    assert.ok(target.startsWith(parent + sep) && basename(target).startsWith('yingji-reading-service-'));
    rmSync(target, { recursive: true, force: true });
  });

  function manga(id, title, author) {
    return { id, title, author, description: `来自测试源的 ${title} 简介`, thumbnailUrl: `${upstreamBase}/covers/${id}.png`, sourceId: id < 200 ? '1' : '2', url: `/manga/${id}`, source: { displayName: '本地契约测试', lang: 'zh' } };
  }
  upstream = http.createServer(async (req, res) => {
    if (req.url.startsWith('/pages/')) { traffic.images++; res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(image); return; }
    if (req.url.startsWith('/covers/')) { traffic.covers++; res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(image); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const input = body.variables?.input || {};
    let data;
    if (body.query?.includes('ReadingSources')) data = { sources: { nodes: [{ id: '1', name: '测试甲', lang: 'zh' }, { id: '2', name: '测试乙', lang: 'zh' }] } };
    else if (body.query?.includes('ReadingSearch')) {
      traffic.search++;
      if (String(input.source) === '2') await new Promise(resolve => setTimeout(resolve, 25));
      if (String(input.query).startsWith('并发身份')) {
        if (String(input.source) === '1') traffic[input.query === '并发身份已知' ? 'knownSeen' : 'unknownSeen']++;
        data = { fetchSourceManga: { hasNextPage: false, mangas: String(input.source) === '1' ? [manga(109, '并发身份作品', input.query === '并发身份已知' ? '原作者' : '')] : [] } };
      } else if (input.query === '排序验证') {
        data = { fetchSourceManga: { hasNextPage: false, mangas: String(input.source) === '1' ? [manga(111, '排序验证番外', '作者甲'), manga(112, '排序验证', '作者乙')] : [] } };
      } else if (input.query === '排序别名') {
        data = { fetchSourceManga: { hasNextPage: false, mangas: String(input.source) === '1' ? [manga(113, '排序别名番外', '作者甲'), manga(114, '别名作品', '作者丙')] : [] } };
      } else data = { fetchSourceManga: { hasNextPage: false, mangas: String(input.source) === '3' ? [manga(301, '异界旅程', '')] : String(input.source) === '1'
        ? [manga(101, '异界旅程', '甲作者'), manga(102, '匿名冒险', '')]
        : [manga(201, '異界旅程', '甲作者'), manga(202, '异界旅程', '乙作者'), manga(203, '匿名冒险', '')] } };
    } else if (body.query?.includes('ReadingChapters')) {
      traffic.chapters++;
      const id = Number(input.id);
      data = { fetchMangaAndChapters: { chapters: [
        { id: id * 10 + 1, name: id === 201 ? '第1章 初遇' : '第一章 初遇', chapterNumber: 1, sourceOrder: 1, mangaId: id },
        { id: id * 10 + 2, name: id === 201 ? '第2章 重逢' : '第二章 重逢', chapterNumber: 2, sourceOrder: 0, mangaId: id },
      ] } };
    } else if (body.query?.includes('ReadingPages')) {
      traffic.pages++; const id = Number(input.chapterId);
      data = { fetchChapterPages: { chapter: { id, mangaId: Math.floor(id / 10) }, pages: [`${upstreamBase}/pages/${id}.png`] } };
    } else { res.writeHead(400); res.end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  fixture = await pgFixture({ dataDir });
  await fixture.db.prepare('UPDATE reading_sources SET enabled=false').run();
  /* 小说作品不再建表：作品简历由阅读条目承载，权限用例仍需要一个存在的作品。 */
  await fixture.db.prepare("INSERT INTO reading_sources(id,name,kind,engine,enabled,config,created_at,updated_at) VALUES(?,?,?,?,?,?::jsonb,?,?)").run('fixture-novel','合约测试源','novel','legado',false,'{}',Date.now(),Date.now());
  await fixture.db.prepare("INSERT INTO reading_entries(id,work_id,source_id,external_id,title,author,summary,cover,external_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run('entry-novel-fixture','novel-fixture','fixture-novel','ext-novel','小说测试','测试作者','','assets/reading-cover.svg','',Date.now(),Date.now());
  app = spawn(process.execPath, ['backend/server.js'], { cwd: projectRoot, env: fixture.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let stdout = '', stderr = '';
    const timer = setTimeout(() => reject(new Error('Reading test server startup timed out: ' + stderr.slice(-700))), 20000);
    app.stdout.on('data', data => { stdout += data; const match = stdout.match(/Listening on http:\/\/0\.0\.0\.0:(\d+)/); if (match) { clearTimeout(timer); resolve(Number(match[1])); } });
    app.stderr.on('data', data => { stderr += data; });
    app.once('exit', code => { clearTimeout(timer); reject(new Error(`Reading test server exited (${code}): ${stderr.slice(-700)}`)); });
  });
  base = `http://127.0.0.1:${port}`;
  async function request(path, { method = 'GET', body, token } = {}) {
    const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json(); return { status: response.status, data };
  }
  const login = await request('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'admin12345678' } });
  assert.equal(login.status, 200);
  const changed = await request('/api/auth/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: 'admin12345678', newPassword: 'readingAdmin12345678' } });
  assert.equal(changed.status, 200);
  const admin = changed.data.token;
  async function register(username) {
    const result = await request('/api/auth/register', { method: 'POST', body: { username, password: 'readingUser12345678' } });
    assert.equal(result.status, 200); return result.data.token;
  }
  const alice = await register('阅读测试甲'), bob = await register('阅读测试乙');
  const sources = [1, 2].map(id => ({ id: `fixture-${id}`, name: `契约测试源${id}`, kind: 'comic', engine: 'suwayomi', enabled: true, config: { baseUrl: upstreamBase, sourceIds: [String(id)] } }));

  await t.test('anonymous and ordinary users cannot manage sources or save account state', async () => {
    assert.equal((await request('/api/admin/reading/sources')).status, 403);
    assert.equal((await request('/api/admin/reading/sources', { token: alice })).status, 403);
    assert.equal((await request('/api/admin/reading/sources', { method: 'POST', token: alice, body: { source: sources[0] } })).status, 403);
    assert.equal((await request('/api/reading/works/novel-fixture/state', { method: 'PUT', body: { favorite: true } })).status, 401);
    for (const source of sources) assert.equal((await request('/api/admin/reading/sources', { method: 'POST', token: admin, body: { source } })).status, 200);
    assert.equal((await request('/api/admin/reading/sources/fixture-1', { method: 'DELETE', token: bob })).status, 403);
  });

  let canonical, entries, chapters;
  await t.test('default search ranks an exact title or alias before similar provider results', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    await fixture.db.prepare("INSERT INTO comics(id,title,director,channel,type,poster,extra) VALUES('alias-existing','别名作品','作者丙','comic','comic','assets/reading-cover.svg',?::jsonb)").run(JSON.stringify({ aliases: ['排序别名'] }));
    const search = (q, options = {}) => request('/api/reading/catalog?' + new URLSearchParams({ kind: 'comic', q, pageSize: '60', ...options }));
    const exact = await search('排序验证');
    assert.equal(exact.status, 200, exact.data.error);
    assert.deepEqual(exact.data.items.slice(0, 2).map(item => item.title), ['排序验证', '排序验证番外']);
    const explicitCurated = await search('排序验证', { sort: 'curated' });
    assert.deepEqual(explicitCurated.data.items.slice(0, 2).map(item => item.title), ['排序验证', '排序验证番外']);
    const explicitNewest = await search('排序验证', { sort: 'newest' });
    assert.deepEqual(explicitNewest.data.items.slice(0, 2).map(item => item.title), ['排序验证番外', '排序验证'], 'other sort modes keep their existing ordering');
    const alias = await search('排序别名');
    assert.equal(alias.status, 200, alias.data.error);
    assert.equal(alias.data.items[0].id, 'alias-existing');
    assert.equal(alias.data.items[1].title, '排序别名番外');
    const first = await search('排序验证', { pageSize: '1' });
    assert.equal(first.data.items[0].title, '排序验证');
    assert.equal(first.data.hasMore, true);
    const next = await search('排序验证', { pageSize: '1', cursor: first.data.nextCursor });
    assert.equal(next.data.items[0].title, '排序验证番外');
  });

  await t.test('concurrent source results preserve the existing work even when one omits the author', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    await fixture.db.prepare("INSERT INTO comics(id,title,director,channel,type,poster) VALUES('concurrent-existing','并发身份作品','原作者','comic','comic','assets/reading-cover.svg')").run();
    const query = q => request('/api/reading/catalog?' + new URLSearchParams({ kind: 'comic', q, pageSize: '60' }));
    let known, unknown;
    // Hold the identity lock so both requests observe the initially absent entry.
    // The first request then attaches the source to an existing work before the
    // second, authorless result resumes.
    await fixture.db.transaction(async () => {
      await fixture.db.lock('reading-identities:comic');
      known = query('并发身份已知');
      while (!traffic.knownSeen) await new Promise(resolve => setTimeout(resolve, 10));
      await new Promise(resolve => setTimeout(resolve, 120));
      unknown = query('并发身份未知');
      while (!traffic.unknownSeen) await new Promise(resolve => setTimeout(resolve, 10));
      await new Promise(resolve => setTimeout(resolve, 120));
    })();
    const [a, b] = await Promise.all([known, unknown]);
    assert.equal(a.status, 200, a.data.error); assert.equal(b.status, 200, b.data.error);
    assert.ok(a.data.items.some(item => item.id === 'concurrent-existing'));
    assert.ok(b.data.items.some(item => item.id === 'concurrent-existing'));
    const entries = await fixture.db.prepare('SELECT work_id FROM reading_entries WHERE source_id=? AND external_id=?').all('fixture-1', '109');
    assert.deepEqual(entries.map(entry => entry.work_id), ['concurrent-existing']);
    const rows = await fixture.db.prepare('SELECT id FROM comics WHERE title=?').all('并发身份作品');
    assert.deepEqual(rows.map(row => row.id), ['concurrent-existing']);
  });

  await t.test('cross-source simplified/traditional titles merge, different or missing authors stay distinct', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    const search = await request('/api/reading/catalog?' + new URLSearchParams({ kind: 'comic', q: '旅程', pageSize: '60' }));
    assert.equal(search.status, 200, search.data.error);
    assert.deepEqual(search.data.warnings, []);
    assert.equal(search.data.sourceCount, 2);
    assert.equal(search.data.items.length, 4);
    const sameTitle = search.data.items.filter(item => normalize(item.title) === '异界旅程');
    assert.equal(sameTitle.length, 2);
    assert.deepEqual(new Set(sameTitle.map(item => item.director)), new Set(['甲作者', '乙作者']));
    assert.equal(search.data.items.filter(item => item.title === '匿名冒险').length, 2);
    canonical = sameTitle.find(item => item.director === '甲作者');
    const listing = await request(`/api/reading/works/${canonical.id}/sources`);
    entries = listing.data.items;
    assert.equal(entries.length, 2);
    assert.equal(new Set(entries.map(item => item.sourceId)).size, 2);
    assert.equal(traffic.chapters, 0, 'search must not eagerly fetch every chapter list');
    assert.equal(traffic.pages, 0, 'search must not eagerly fetch chapter pages');
    assert.equal(traffic.images, 0, 'search must not download manga images');
    assert.match(canonical.poster, /^\/api\/reading\/images\/[a-f0-9]{48}$/, 'source covers use an opaque same-origin address');
    assert.equal(traffic.covers, 0, 'search must not eagerly download covers');
    const coverResponse = await fetch(base + canonical.poster);
    assert.equal(coverResponse.status, 200);assert.deepEqual(Buffer.from(await coverResponse.arrayBuffer()), image);assert.equal(traffic.covers,1);
    const reread = await request('/api/reading/catalog?' + new URLSearchParams({ kind: 'comic', q: '旅程', pageSize: '60' }));
    assert.equal(reread.data.items.find(item => item.id === canonical.id).poster, canonical.poster, 'main cover stays stable across source hits');
  });

  await t.test('favorites are per account and work equally for comics and novels', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    assert.equal((await request(`/api/reading/works/${canonical.id}/state`, { method: 'PUT', token: alice, body: { favorite: true } })).status, 200);
    assert.equal((await request('/api/reading/works/novel-fixture/state', { method: 'PUT', token: alice, body: { favorite: true } })).status, 200);
    const owner = await request('/api/reading/library?kind=comic&favorite=true', { token: alice });
    assert.equal(owner.data.items.length, 1); assert.equal(owner.data.items[0].id, canonical.id);
    assert.equal((await request('/api/reading/library?kind=comic&favorite=true', { token: bob })).data.items.length, 0);
    assert.equal((await request('/api/reading/library?kind=novel&favorite=true', { token: alice })).data.items[0].id, 'novel-fixture');
    assert.equal((await request(`/api/reading/works/${canonical.id}`, { token: bob })).data.state, null);
    assert.equal((await request('/api/reading/library?kind=novel')).status, 401);
  });

  await t.test('chapters and images load on demand, and opaque image URLs proxy actual bytes', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    const first = entries.find(entry => entry.sourceId === 'fixture-1');
    const result = await request(`/api/reading/entries/${first.id}/chapters`, { token: alice });
    assert.equal(result.status, 200, result.data.error); chapters = result.data.items;
    assert.equal(chapters.length, 2); assert.equal(traffic.pages, 0); assert.equal(traffic.images, 0);
    assert.match(chapters[0].id, /^chapter-[a-f0-9]{32}$/);
    const opened = await request(`/api/reading/entries/${first.id}/chapters/${chapters[0].id}`);
    assert.equal(opened.status, 200, opened.data.error); assert.equal(opened.data.content.type, 'images');
    assert.equal(traffic.pages, 1); assert.equal(traffic.images, 0);
    assert.match(opened.data.content.pages[0].url, /^\/api\/reading\/images\/[a-f0-9]{48}$/);
    const imageResponse = await fetch(base + opened.data.content.pages[0].url);
    assert.equal(imageResponse.status, 200); assert.equal(imageResponse.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), image); assert.equal(traffic.images, 1);
  });

  let lastState;
  await t.test('progress validates ownership and revisions, rejects stale device writes, and aligns source switches', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    const first = entries.find(entry => entry.sourceId === 'fixture-1'), second = entries.find(entry => entry.sourceId === 'fixture-2');
    const old = (await request(`/api/reading/works/${canonical.id}`, { token: alice })).data.state;
    const payload = { entryId: first.id, chapterId: chapters[1].id, position: 0.65, page: 3, expectedRevision: old.revision };
    const save = await request(`/api/reading/works/${canonical.id}/state`, { method: 'PUT', token: alice, body: payload });
    assert.equal(save.status, 200, save.data.error); lastState = save.data.state;
    assert.equal(lastState.chapterTitle, '第二章 重逢'); assert.equal(lastState.chapterIndex, 1); assert.equal(lastState.favorite, true);
    const stale = await request(`/api/reading/works/${canonical.id}/state`, { method: 'PUT', token: alice, body: { ...payload, position: 0.1 } });
    assert.equal(stale.status, 409); assert.equal(stale.data.state.position, 0.65);
    const missingRevision = await request(`/api/reading/works/${canonical.id}/state`, { method: 'PUT', token: alice, body: { ...payload, expectedRevision: undefined } });
    assert.equal(missingRevision.status, 428);
    const wrongWork = await request('/api/reading/works/novel-fixture/state', { method: 'PUT', token: alice, body: { ...payload, expectedRevision: 1 } });
    assert.equal(wrongWork.status, 400);
    const switched = await request(`/api/reading/entries/${second.id}/chapters`, { token: alice });
    assert.equal(switched.status, 200); assert.equal(switched.data.resume.requiresChoice, false);
    assert.equal(switched.data.resume.chapterId, switched.data.items[1].id);
    assert.equal(switched.data.resume.position, 0); assert.equal(switched.data.resume.page, 0);
    const forBob = await request(`/api/reading/entries/${second.id}/chapters`, { token: bob });
    assert.equal(forBob.data.resume.chapterId, null);
  });

  await t.test('automatic source lookup never moves an unknown-author hit between namesake works', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    const unknown = { ...sources[1], id: 'fixture-3', name: '作者未知测试源', config: { baseUrl: upstreamBase, sourceIds: ['3'] } };
    assert.equal((await request('/api/admin/reading/sources', { method: 'POST', token: admin, body: { source: unknown } })).status, 200);
    const a = await request(`/api/reading/works/${canonical.id}/sources/search`, { method: 'POST', body: {} });
    assert.equal(a.status, 200, a.data.error);
    assert.equal(a.data.items.some(entry => entry.sourceId === 'fixture-3'), false, 'unknown author cannot establish identity merely from title');
    const original = await fixture.db.prepare('SELECT work_id FROM reading_entries WHERE source_id=?').get('fixture-3');
    assert.ok(original);
    assert.notEqual(original.work_id, canonical.id);
    const namesake = await fixture.db.prepare('SELECT id FROM comics WHERE title=? AND director=?').get('异界旅程', '乙作者');
    const b = await request(`/api/reading/works/${namesake.id}/sources/search`, { method: 'POST', body: {} });
    assert.equal(b.status, 200, b.data.error);
    assert.equal(b.data.items.some(entry => entry.sourceId === 'fixture-3'), false);
    const after = await fixture.db.prepare('SELECT work_id FROM reading_entries WHERE source_id=?').get('fixture-3');
    assert.equal(after.work_id, original.work_id, 'a second lookup cannot steal the first work mapping');
  });

  await t.test('disabling and deleting a source preserves work, favorites and progress', { skip: LEGACY_LIBRARY_SKIP }, async () => {
    const first = entries.find(entry => entry.sourceId === 'fixture-1');
    assert.equal((await request('/api/admin/reading/sources', { method: 'POST', token: admin, body: { source: { ...sources[0], enabled: false } } })).status, 200);
    assert.equal((await request(`/api/reading/entries/${first.id}/chapters`, { token: alice })).status, 404);
    assert.equal((await request(`/api/reading/works/${canonical.id}/sources`)).data.items.length, 1);
    assert.equal((await request('/api/admin/reading/sources/fixture-1', { method: 'DELETE', token: admin })).status, 200);
    const after = await request(`/api/reading/works/${canonical.id}`, { token: alice });
    assert.equal(after.status, 200);
    assert.equal((await fixture.db.prepare('SELECT poster FROM comics WHERE id=?').get(canonical.id)).poster, `${upstreamBase}/covers/101.png`, 'the chosen cover identity is retained');
    assert.match(after.data.work.poster, /^\/api\/reading\/images\/[a-f0-9]{48}$/, 'the remaining source can supply the cover');
    assert.equal((await fetch(base + after.data.work.poster)).status, 200);
    assert.deepEqual(after.data.state, lastState);
    assert.equal((await request('/api/reading/library?kind=comic&favorite=true', { token: alice })).data.items.length, 1);
    assert.equal((await fixture.db.prepare('SELECT count(*) n FROM reading_entries WHERE source_id=?').get('fixture-1')).n, 0);
  });
});
