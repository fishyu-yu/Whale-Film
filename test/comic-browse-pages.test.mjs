import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createComicBrowsePages } from '../backend/lib/comic-browse-pages.mjs';

const comics = (prefix, count, start = 0) => Array.from({ length: count }, (_, i) => ({ id: prefix + (start + i) }));
function fixture(pages, options = {}) {
  let sources = Object.keys(pages).map(id => ({ id, name: id, enabled: true }));
  const calls = [];
  const api = createComicBrowsePages({
    listSources: async () => structuredClone(sources),
    runSource: async (source, { cursor }) => {
      calls.push({ id: source.id, cursor: structuredClone(cursor) });
      const index = cursor?.page ?? 0;
      const value = pages[source.id][index];
      if (typeof value === 'function') return value(cursor);
      if (value instanceof Error) throw value;
      return { title: source.id, comics: value || [], hasMore: index + 1 < pages[source.id].length,
        nextCursor: index + 1 < pages[source.id].length ? { page: index + 1, nested: ['原样', null] } : null };
    },
    makeWork: (_source, comic) => comic.id ? { id: comic.id } : null,
    ...options,
  });
  return { ...api, calls, setSources: value => { sources = value; } };
}
async function drain(api, scope = '', pageSize = 24) {
  let cursor = null;
  const items = [];
  for (let i = 0; i < 100; i++) {
    const result = await api.browse(scope, { cursor, pageSize });
    assert.equal(typeof result.hasMore, 'boolean');
    assert.ok(result.nextCursor === null || typeof result.nextCursor === 'string');
    assert.ok(result.items.length <= pageSize);
    items.push(...result.items);
    if (!result.hasMore) { assert.equal(result.nextCursor, null); return items; }
    cursor = result.nextCursor;
  }
  assert.fail('分页未在有界次数内结束');
}

test('首屏只取当页，保存页内余量，运行时对象游标原样回传', async () => {
  const api = fixture({ a: [comics('a', 35), comics('a', 5, 35)] });
  const first = await api.browse();
  assert.equal(first.pageSize, 24);
  assert.equal(first.items.length, 24);
  assert.deepEqual(api.calls, [{ id: 'a', cursor: null }]);
  const second = await api.browse('', { cursor: first.nextCursor });
  assert.equal(second.items.length, 16);
  assert.equal(second.hasMore, false);
  assert.deepEqual(api.calls[1].cursor, { page: 1, nested: ['原样', null] });
  assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 40);
});

test('余量足够时不预取下一上游页', async () => {
  const api = fixture({ a: [comics('a', 80), comics('b', 2)] });
  const first = await api.browse();
  await api.browse('', { cursor: first.nextCursor });
  assert.equal(api.calls.length, 1);
});

test('多源超过60项不丢失，稳定轮换并按作品ID去重', async () => {
  const api = fixture({ b: [comics('b', 50)], a: [[...comics('a', 50), { id: 'b0' }]], c: [comics('c', 50)] });
  const first = await api.browse();
  assert.deepEqual(first.items.slice(0, 6).map(x => x.id), ['a0', 'b0', 'c0', 'a1', 'b1', 'c1']);
  const all = await drain(api);
  assert.equal(all.length, 150);
  assert.equal(new Set(all.map(x => x.id)).size, 150);
});

test('结束、空源、默认页大小和60上限', async () => {
  assert.deepEqual(await fixture({}).browse(), { items: [], errors: [], hasMore: false, nextCursor: null, pageSize: 24 });
  const api = fixture({ a: [comics('a', 100)] });
  assert.equal((await api.browse('', { pageSize: 100 })).items.length, 60);
  for (const pageSize of [0, -1, 1.5, 'abc', '', null, Infinity]) {
    await assert.rejects(api.browse('', { pageSize }), { status: 400 });
  }
});

test('非法、伪造、跨源和跨页大小游标返回400', async () => {
  const api = fixture({ a: [comics('a', 50)], b: [comics('b', 50)] });
  const first = await api.browse('a');
  for (const cursor of ['', {}, 'bad', first.nextCursor + 'x']) {
    await assert.rejects(api.browse('a', { cursor }), { status: 400 });
  }
  await assert.rejects(api.browse('b', { cursor: first.nextCursor }), { status: 400 });
  await assert.rejects(api.browse('a', { cursor: first.nextCursor, pageSize: 25 }), { status: 400 });
});

test('全源失败503，原游标可重试且不跳页', async () => {
  let failed = true;
  const api = fixture({ a: [comics('a', 24), () => {
    if (failed) throw new Error('暂时失败');
    return { comics: comics('z', 3), hasMore: false, nextCursor: null };
  }] });
  const first = await api.browse();
  await assert.rejects(api.browse('', { cursor: first.nextCursor }), { status: 503 });
  failed = false;
  const second = await api.browse('', { cursor: first.nextCursor });
  assert.deepEqual(second.items.map(x => x.id), ['z0', 'z1', 'z2']);
  assert.equal(second.hasMore, false);
  assert.deepEqual(api.calls[1], api.calls[2]);
});

test('首页全失败可用cursor=null重试', async () => {
  let failed = true;
  const api = fixture({ a: [() => {
    if (failed) throw new Error('暂时失败');
    return { comics: comics('a', 1), hasMore: false, nextCursor: null };
  }] });
  await assert.rejects(api.browse(), { status: 503 });
  failed = false;
  assert.equal((await api.browse()).items.length, 1);
});

test('部分失败保留成功作品并说明重新首页重试，不无限重试失败源', async () => {
  const api = fixture({ a: [new Error('离线')], b: [comics('b', 70)] });
  const first = await api.browse();
  assert.equal(first.items.length, 24);
  assert.match(first.errors[0], /重新读取首页重试/);
  const all = [...first.items];
  let page = first;
  while (page.hasMore) { page = await api.browse('', { cursor: page.nextCursor }); all.push(...page.items); }
  assert.equal(all.length, 70);
  assert.equal(api.calls.filter(x => x.id === 'a').length, 1);
});

test('相同首页和后续游标并发复用，响应幂等且不能被调用方篡改', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const api = fixture({ a: [async () => {
    await gate;
    return { comics: comics('a', 30), hasMore: true, nextCursor: { page: 1 } };
  }, comics('z', 30)] });
  const left = api.browse();
  const right = api.browse();
  release();
  const [a, b] = await Promise.all([left, right]);
  assert.deepEqual(a, b);
  assert.equal(api.calls.length, 1);
  a.items[0].id = '修改';
  assert.equal((await api.browse()).items[0].id, 'a0');
  const [c, d] = await Promise.all([
    api.browse('', { cursor: b.nextCursor }), api.browse('', { cursor: b.nextCursor }),
  ]);
  assert.deepEqual(c, d);
  assert.deepEqual(await api.browse('', { cursor: b.nextCursor }), c);
  assert.equal(api.calls.length, 2);
});

test('空页和重复页停止，不产生无界空链', async () => {
  const api = fixture({ a: [comics('a', 1), comics('a', 1), comics('a', 1)] });
  const first = await api.browse();
  const last = await api.browse('', { cursor: first.nextCursor });
  assert.equal(last.items.length, 0);
  assert.equal(last.hasMore, false);
  assert.equal(api.calls.length, 3);
});

test('源当前页并行读取，慢源不会阻止其他源开始请求', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const api = fixture({
    a: [async () => { await gate; return { comics: comics('a', 2), hasMore: false, nextCursor: null }; }],
    b: [comics('b', 2)],
  });
  const pending = api.browse();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.deepEqual(api.calls.map(call => call.id), ['a', 'b']);
  release();
  assert.equal((await pending).items.length, 4);
});

test('空页或全部重叠的分组不会吞掉后续非空 section', async () => {
  const api = fixture({ a: [comics('a', 1), [], comics('a', 1), comics('tail', 2)] });
  const all = await drain(api);
  assert.deepEqual(all.map(item => item.id), ['a0', 'tail0', 'tail1']);
  assert.equal(api.calls.length, 4);
});

test('错误快照不复用于重新加载，恢复的来源可立即重试', async () => {
  let offline = true;
  const api = fixture({
    a: [() => { if (offline) throw new Error('离线'); return { comics: comics('a', 1), hasMore: false, nextCursor: null }; }],
    b: [comics('b', 1)],
  });
  const first = await api.browse();
  assert.equal(first.errors.length, 1);
  offline = false;
  /* 普通刷新继续复用首页缓存；只有显式 fresh（点「重新加载」）才重建并重试失败源。 */
  const cached = await api.browse();
  assert.equal(cached.errors.length, 1);
  const fresh = await api.browse('', { fresh: true });
  assert.deepEqual(fresh.items.map(item => item.id), ['a0', 'b0']);
  assert.equal(fresh.errors.length, 0);
});

test('重复空页有次数上限，不进入无界请求链', async () => {
  const api = fixture({ a: Array.from({ length: 30 }, () => []) });
  const page = await api.browse();
  assert.equal(page.hasMore, false);
  /* 空页重试从 8 次收紧到 4 次：单页最多等 4 轮，避免慢源把整页拖到几十秒。 */
  assert.equal(api.calls.length, 4);
  assert.match(page.errors[0], /连续空页/);
});

test('五分钟过期、容量逐出以及配置导入停用删除失效', async () => {
  let clock = 0;
  const api = fixture({ a: [comics('a', 80)], b: [comics('b', 80)] }, { now: () => clock, maxSessions: 1 });
  const first = await api.browse('a');
  clock = 300001;
  await assert.rejects(api.browse('a', { cursor: first.nextCursor }), { status: 410 });
  const fresh = await api.browse('a');
  await api.browse('b');
  await assert.rejects(api.browse('a', { cursor: fresh.nextCursor }), { status: 410 });
  for (const changed of [
    /* 重新导入会写新的 updatedAt，指纹靠它识别。 */
    [{ id: 'a', name: '新导入', script: '新脚本', updatedAt: 1 }],
    [{ id: 'a', name: 'a', enabled: false }], [],
  ]) {
    api.setSources([{ id: 'a', name: 'a' }]);
    const page = await api.browse('a');
    api.setSources(changed);
    await assert.rejects(api.browse('a', { cursor: page.nextCursor }), { status: 410 });
  }
  api.setSources([{ id: 'a', name: 'a' }]);
  const page = await api.browse('a');
  api.clear();
  await assert.rejects(api.browse('a', { cursor: page.nextCursor }), { status: 410 });
});

test('配置在上游读取期间失效，旧请求不得返回旧作品', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const api = fixture({ a: [async () => {
    await gate;
    return { comics: comics('a', 1), hasMore: false, nextCursor: null };
  }] });
  const pending = api.browse();
  await Promise.resolve();
  api.clear();
  release();
  await assert.rejects(pending, { status: 410 });
});

test('字节与页数容量有界且不静默截断', async () => {
  const small = fixture({ a: [comics('a', 100)] }, { maxBytes: 100 });
  await assert.rejects(small.browse(), { status: 410 });
  const api = fixture({ a: [comics('a', 100)] }, { maxPages: 1 });
  const first = await api.browse();
  await assert.rejects(api.browse('', { cursor: first.nextCursor }), { status: 410 });
});

test('翻过缓存页上限后仍可从无游标的首页重新打开', async () => {
  const api = fixture({ a: Array.from({ length: 5 }, (_, i) => comics('a', 24, i * 24)) }, { maxCachedPages: 2 });
  const first = await api.browse();
  let page = first;
  for (let i = 0; i < 3; i++) page = await api.browse('', { cursor: page.nextCursor });
  assert.deepEqual(await api.browse(), first);
  assert.equal(api.calls.filter(call => call.cursor === null).length, 1);
  await assert.rejects(api.browse('', { cursor: first.nextCursor }), { status: 410 });
});

test('生产接线只在browse分支传参数和状态码，persist使分页失效', async () => {
  const source = await readFile(new URL('../backend/lib/comic-sources.mjs', import.meta.url), 'utf8');
  const routes = await readFile(new URL('../backend/lib/reading-routes.mjs', import.meta.url), 'utf8');
  assert.match(source, /cache = list;\s+browsePages\.clear\(\)/);
  assert.match(source, /runtime\.explore\(options\)/);
  const branch = routes.split("pathname === '/api/comic/browse'")[1].split('/* ---- 目录')[0];
  assert.match(branch, /cursor: url\.searchParams\.get\('cursor'\)/);
  assert.match(branch, /pageSize: url\.searchParams\.get\('pageSize'\) \?\? 24/);
  assert.match(branch, /\[400, 410, 503\]/);
  assert.match(branch, /progressive: url\.searchParams\.get\('progressive'\) === '1'/);
  assert.match(source, /browsePages\.browse\(sourceId, \{ cursor, pageSize, progressive, genre, fresh, genreMap \}\)/);
  assert.match(branch, /readComicShelfGenreMap\(wantedGenre\)/);
  assert.match(branch, /genre: String\(url\.searchParams\.get\('genre'\)/);
  assert.match(source, /categories\.clear\(\)/);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function manualTimers() {
  const timers = new Set();
  const armed = deferred();
  return {
    timers, armed: armed.promise,
    setTimer(resolve, delay) {
      assert.equal(delay, 250);
      timers.add(resolve);
      armed.resolve();
      return resolve;
    },
    clearTimer(timer) { timers.delete(timer); },
    expire() { for (const resolve of [...timers]) { timers.delete(resolve); resolve(); } },
  };
}
const sourceResult = (prefix, count) => ({ comics: comics(prefix, count), hasMore: false, nextCursor: null });

// 所有源均由测试注入，不访问真实来源或等待真实时钟。
test('增量首屏快源先返回，轮询稳定追加，慢源余量最终不丢不重且不预取', async () => {
  const slow = deferred();
  const timers = manualTimers();
  const api = fixture({ a: [() => slow.promise], b: [comics('b', 4)] }, timers);
  const first = await api.browse('', { progressive: true });
  assert.equal(first.pending, true);
  assert.equal(first.completed, 1);
  assert.equal(first.total, 2);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextCursor, null);
  assert.equal(typeof first.pollCursor, 'string');
  assert.deepEqual(first.items.map(x => x.id), ['b0', 'b1', 'b2', 'b3']);
  assert.equal(timers.timers.size, 0);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await api.browse('', { cursor: first.pollCursor, progressive: true }), first);
  }
  assert.equal(api.calls.length, 2);
  slow.resolve(sourceResult('a', 50));
  const final = await api.browse('', { cursor: first.pollCursor });
  const complete = await api.browse('', { cursor: first.pollCursor, progressive: true });
  assert.equal(complete.pending, false);
  assert.equal(complete.completed, 2);
  assert.deepEqual(complete.items.slice(0, 4), first.items);
  assert.equal(complete.items.length, 24);
  assert.equal(final.items.length, 24);
  assert.deepEqual(await api.browse('', { cursor: first.pollCursor, progressive: true }), complete);
  const all = [...complete.items];
  let page = complete;
  while (page.hasMore) {
    page = await api.browse('', { cursor: page.nextCursor, progressive: true });
    assert.equal(page.pending, false);
    all.push(...page.items);
  }
  assert.equal(all.length, 54);
  assert.equal(new Set(all.map(x => x.id)).size, 54);
  assert.equal(api.calls.length, 2);
});

test('250ms预算返回空快照，同页空轮询复用后台且完成后立即可读', async () => {
  const slow = deferred();
  const timers = manualTimers();
  const api = fixture({ a: [() => slow.promise] }, timers);
  const request = api.browse('', { progressive: true });
  await timers.armed;
  timers.expire();
  const first = await request;
  assert.equal(first.pending, true);
  assert.equal(first.completed, 0);
  assert.equal(first.total, 1);
  assert.deepEqual(first.items, []);
  assert.equal(first.nextCursor, null);
  assert.equal(typeof first.pollCursor, 'string');
  const poll = api.browse('', { cursor: first.pollCursor, progressive: true });
  await Promise.resolve();
  await Promise.resolve();
  timers.expire();
  assert.deepEqual(await poll, first);
  assert.equal(api.calls.length, 1);
  slow.resolve(sourceResult('a', 2));
  await api.browse('', { cursor: first.pollCursor });
  const final = await api.browse('', { cursor: first.pollCursor, progressive: true });
  assert.equal(final.pending, false);
  assert.equal(final.hasMore, false);
  assert.equal(final.items.length, 2);
  assert.equal(final.completed, 1);
  assert.equal(api.calls.length, 1);
});

test('增量全失败503后同页pollCursor可重试，首页也可重试', async () => {
  const slow = deferred();
  const timers = manualTimers();
  let failed = true;
  const api = fixture({ a: [() => failed ? slow.promise : sourceResult('ok', 1)] }, timers);
  const request = api.browse('', { progressive: true });
  await timers.armed;
  timers.expire();
  const first = await request;
  const waiting = api.browse('', { cursor: first.pollCursor });
  slow.reject(new Error('暂时失败'));
  await assert.rejects(waiting, { status: 503 });
  failed = false;
  const final = await api.browse('', { cursor: first.pollCursor, progressive: true });
  // 快源通知可能早于最终提交；非增量等待可确定后台已经完成。
  await api.browse('', { cursor: first.pollCursor });
  const complete = await api.browse('', { cursor: first.pollCursor, progressive: true });
  assert.equal(final.items[0].id, 'ok0');
  assert.equal(complete.pending, false);
  assert.equal(complete.errors.length, 0);
  assert.equal(api.calls.length, 2);
  assert.deepEqual((await api.browse()).items, complete.items);
  let offline = true;
  const home = fixture({ a: [() => { if (offline) throw new Error('离线'); return sourceResult('home', 1); }] });
  await assert.rejects(home.browse('', { progressive: true }), { status: 503 });
  offline = false;
  assert.equal((await home.browse('', { progressive: true })).items[0].id, 'home0');
});

test('clear后旧增量job不能污染新session或复活旧pollCursor', async () => {
  const old = deferred();
  const timers = manualTimers();
  let fresh = false;
  const api = fixture({ a: [() => fresh ? sourceResult('new', 2) : old.promise] }, timers);
  const request = api.browse('', { progressive: true });
  await timers.armed;
  timers.expire();
  const first = await request;
  const waiting = api.browse('', { cursor: first.pollCursor });
  await Promise.resolve();
  await Promise.resolve();
  api.clear();
  fresh = true;
  const current = await api.browse();
  old.resolve(sourceResult('old', 10));
  await assert.rejects(waiting, { status: 410 });
  assert.deepEqual((await api.browse()).items, current.items);
  assert.deepEqual(current.items.map(x => x.id), ['new0', 'new1']);
  await assert.rejects(api.browse('', { cursor: first.pollCursor, progressive: true }), { status: 410 });
  assert.equal(api.calls.length, 2);
});
