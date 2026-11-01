import test from 'node:test';
import assert from 'node:assert/strict';
import { createComicSearchJobs } from '../backend/lib/comic-search-jobs.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(options = {}) {
  const timers = new Map();
  let nextTimer = 0;
  const jobs = createComicSearchJobs({
    runSource: source => source.task.promise,
    setTimer: (callback, ms) => { const id = ++nextTimer; timers.set(id, { callback, ms }); return id; },
    clearTimer: id => timers.delete(id),
    ...options,
  });
  return { jobs, timers };
}
const source = name => ({ name, task: deferred() });
const progressive = { progressive: true };

test('快源先返回，慢源后续累积，重复轮询不等待、不重启源', async () => {
  const fast = source('快源'), slow = source('慢源');
  let calls = 0;
  const { jobs, timers } = fixture({ runSource: item => { calls++; return item.task.promise; } });
  const first = jobs.search('词', [fast, slow], progressive);
  assert.equal([...timers.values()][0].ms, 250);
  fast.task.resolve([{ id: 'fast' }]);
  assert.deepEqual(await first, { items: [{ id: 'fast' }], errors: [], pending: true, completed: 1, total: 2 });
  assert.equal(timers.size, 0);
  assert.equal((await jobs.search('词', [fast, slow], progressive)).completed, 1);
  const full = jobs.search('词', [fast, slow]);
  slow.task.resolve([{ id: 'slow' }]);
  assert.deepEqual((await full).items, [{ id: 'fast' }, { id: 'slow' }]);
  assert.equal((await jobs.search('词', [fast, slow], progressive)).pending, false);
  assert.equal(calls, 2);
});

test('没有首批结果时按250ms预算返回空快照并清理等待定时器', async () => {
  const slow = source('慢源');
  const { jobs, timers } = fixture();
  const first = jobs.search('词', [slow], progressive);
  [...timers.values()][0].callback();
  assert.deepEqual(await first, { items: [], errors: [], pending: true, completed: 0, total: 1 });
  assert.equal(timers.size, 0);
  slow.task.resolve([]);
  await jobs.search('词', [slow]);
});

test('并发完整请求合并且成功空结果缓存从完成时计时', async () => {
  let time = 0, calls = 0;
  const item = source('源');
  const { jobs } = fixture({ now: () => time, runSource: value => { calls++; return value.task.promise; } });
  const a = jobs.search('词', [item]);
  const b = jobs.search('词', [item]);
  time = 100000;
  item.task.resolve([]);
  assert.deepEqual(await a, await b);
  time = 399999;
  await jobs.search('词', [item]);
  assert.equal(calls, 1);
  time = 400000;
  await jobs.search('词', [item]);
  assert.equal(calls, 2);
});

test('部分错误保留成功结果，全失败只缓存10秒', async () => {
  let time = 0, calls = 0;
  const { jobs } = fixture({ now: () => time, runSource: async value => {
    calls++;
    if (value.name === '坏源') throw new Error('测试错误');
    return [{ id: 'ok' }];
  } });
  const mixed = await jobs.search('混合', [{ name: '坏源' }, { name: '好源' }]);
  assert.deepEqual(mixed, { items: [{ id: 'ok' }], errors: ['坏源：测试错误'], pending: false, completed: 2, total: 2 });
  await jobs.search('失败', [{ name: '坏源' }]);
  time = 9999;
  await jobs.search('失败', [{ name: '坏源' }]);
  assert.equal(calls, 3);
  time = 10000;
  await jobs.search('失败', [{ name: '坏源' }]);
  assert.equal(calls, 4);
  await jobs.search('混合', [{ name: '坏源' }, { name: '好源' }]);
  assert.equal(calls, 4);
});

test('配置失效清除完成缓存，旧任务完成不会覆盖新任务', async () => {
  const old = source('旧源'), fresh = source('新源');
  const { jobs } = fixture();
  const stale = jobs.search('词', [old]);
  jobs.clear();
  const current = jobs.search('词', [fresh]);
  fresh.task.resolve([{ id: 'new' }]);
  await current;
  old.task.resolve([{ id: 'old' }]);
  await stale;
  assert.deepEqual((await jobs.search('词', [], progressive)).items, [{ id: 'new' }]);
  jobs.clear();
  assert.equal(jobs.size, 0);
  assert.equal((await jobs.search('词', [])).total, 0);
});

test('缓存有界，优先淘汰已完成条目且不驱逐运行中任务', async () => {
  const active = source('运行源');
  let calls = 0;
  const { jobs } = fixture({ maxEntries: 2, runSource: value => { calls++; return value.task.promise; } });
  const running = jobs.search('运行', [active]);
  await jobs.search('完成1', []);
  await jobs.search('完成2', []);
  assert.equal(jobs.size, 2);
  assert.equal((await jobs.search('运行', [active], progressive)).pending, true);
  assert.equal(calls, 1);
  const second = source('运行源2');
  const running2 = jobs.search('运行2', [second]);
  await assert.rejects(jobs.search('超额', []), /搜索任务繁忙/);
  assert.equal(jobs.size, 2);
  active.task.resolve([]);
  second.task.resolve([]);
  await Promise.all([running, running2]);
});

test('结果快照数组独立且始终限制60项，空源正常完成', async () => {
  const { jobs } = fixture({ runSource: async () => Array.from({ length: 70 }, (_, id) => ({ id })) });
  const result = await jobs.search('词', [{ name: '源' }]);
  assert.equal(result.items.length, 60);
  result.items.pop();
  result.errors.push('外部修改');
  const cached = await jobs.search('词', []);
  assert.equal(cached.items.length, 60);
  assert.equal(cached.errors.length, 0);
  assert.deepEqual(await jobs.search('空', []), { items: [], errors: [], pending: false, completed: 0, total: 0 });
});
