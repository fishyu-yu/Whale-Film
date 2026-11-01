import test from 'node:test';
import assert from 'node:assert/strict';
import { createComicSourceProbePool } from '../backend/lib/comic-source-probe-pool.mjs';
import { createComicSourceChecks } from '../backend/lib/comic-source-checks.mjs';

const fixtureUrl = new URL('data:text/javascript,' + encodeURIComponent(`
  import { parentPort, workerData } from 'node:worker_threads';
  const state = new Int32Array(workerData.shared);
  Atomics.add(state, 0, 1);
  if (workerData.mode === 'loop') { while (true) Atomics.add(state, 3, 1); }
  if (workerData.mode === 'hang') await new Promise(() => {});
  const active = Atomics.add(state, 1, 1) + 1;
  Atomics.store(state, 2, Math.max(Atomics.load(state, 2), active));
  if (workerData.mode === 'gate') Atomics.wait(state, 4, 0);
  await new Promise(resolve => setTimeout(resolve, workerData.delay || 0));
  Atomics.sub(state, 1, 1);
  parentPort.postMessage({ result: { ok: true, id: workerData.id } });
`));
const waitFor = async predicate => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('等待线程状态超时');
};

test('受控线程池真实并行、最大并发有界、排队恢复且空闲无常驻线程', async () => {
  const shared = new SharedArrayBuffer(20), state = new Int32Array(shared);
  const pool = createComicSourceProbePool({ concurrency: 2, timeoutMs: 5000, workerUrl: fixtureUrl });
  const jobs = Array.from({ length: 6 }, (_, index) => pool.run({ id: index, shared, mode: 'gate', delay: 10 }));
  await waitFor(() => Atomics.load(state, 1) === 2);
  assert.equal(Atomics.load(state, 0), 2);
  assert.equal(Atomics.load(state, 2), 2);
  Atomics.store(state, 4, 1);
  Atomics.notify(state, 4);
  const result = await Promise.all(jobs);
  assert.equal(result.every(item => item.ok), true);
  assert.equal(Atomics.load(state, 0), 6);
  assert.equal(Atomics.load(state, 1), 0);
  assert.equal(Atomics.load(state, 2), 2);
  assert.equal((await pool.run({ id: '重复批次', shared })).id, '重复批次');
});

test('默认8线程且配置上限16，下限1', () => {
  assert.equal(createComicSourceProbePool().concurrency, 8);
  assert.equal(createComicSourceProbePool({ concurrency: 99 }).concurrency, 16);
  assert.equal(createComicSourceProbePool({ concurrency: -1 }).concurrency, 1);
});

test('同步死循环不阻塞主线程，超时真正终止线程后队列继续', async () => {
  const shared = new SharedArrayBuffer(20), state = new Int32Array(shared);
  const pool = createComicSourceProbePool({ concurrency: 1, timeoutMs: 250, workerUrl: fixtureUrl });
  const stuck = pool.run({ shared, mode: 'loop' });
  const rejected = assert.rejects(stuck, /超时.*已终止/);
  const next = pool.run({ id: '恢复', shared });
  await waitFor(() => Atomics.load(state, 3) > 0);
  let responsive = false;
  await new Promise(resolve => setImmediate(() => { responsive = true; resolve(); }));
  assert.equal(responsive, true);
  assert.equal(Atomics.load(state, 0), 1);
  await rejected;
  const heartbeat = Atomics.load(state, 3);
  assert.equal((await next).id, '恢复');
  assert.equal(Atomics.load(state, 3), heartbeat);
});

test('批次不使用外层超时提前归还线程槽，重复启动复用且单源共享池', async () => {
  const shared = new SharedArrayBuffer(20), state = new Int32Array(shared);
  const pool = createComicSourceProbePool({ concurrency: 1, timeoutMs: 2000, workerUrl: fixtureUrl });
  const checks = createComicSourceChecks({
    listSources: async () => [{ id: '批次', shared, mode: 'gate' }],
    runSource: source => pool.run(source), saveSources: async () => {}, concurrency: pool.concurrency,
    managedTimeout: true, timeoutMs: 1,
  });
  const first = await checks.start();
  assert.equal((await checks.start()).id, first.id);
  await waitFor(() => Atomics.load(state, 1) === 1);
  const single = pool.run({ id: '单源', shared });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(checks.get(first.id).pending, true);
  assert.equal(Atomics.load(state, 0), 1);
  Atomics.store(state, 4, 1);
  Atomics.notify(state, 4);
  assert.equal((await single).id, '单源');
  await waitFor(() => !checks.get(first.id).pending);
  assert.equal(checks.get(first.id).results[0].ok, true);
});

test('异步慢源超时终止且不扩大实际并发', async () => {
  const shared = new SharedArrayBuffer(20);
  const workerUrl = new URL('data:text/javascript,' + encodeURIComponent(`
    import { parentPort, workerData } from 'node:worker_threads';
    if (workerData.slow) await new Promise(resolve => setTimeout(resolve, 100000));
    parentPort.postMessage({ result: { ok: true } });
  `));
  const pool = createComicSourceProbePool({ concurrency: 1, timeoutMs: 250, workerUrl });
  const results = await Promise.allSettled([pool.run({ slow: true, shared }), pool.run({ shared })]);
  assert.equal(results[0].status, 'rejected');
  assert.match(results[0].reason.message, /超时/);
  assert.equal(results[1].value.ok, true);
});

test('真实探测线程隔离脚本、停用源可检测，单源与批次共用入口', async () => {
  const pool = createComicSourceProbePool({ concurrency: 2, timeoutMs: 5000 });
  const record = { id: '真实线程', name: '测试', enabled: false, script: `class ThreadFixture extends ComicSource {
    name = '线程源'; key = 'thread-fixture'; version = '1';
    explore = [{ type: 'multiPageComicList', load: async () => ({ comics: [{ id: 'a', title: '作品' }], maxPage: 1 }) }];
  }` };
  const result = await pool.run(record);
  assert.equal(result.ok, true);
  assert.equal(result.enabled, false);
  assert.equal(result.name, '线程源');
  const loop = { ...record, script: 'class LoopFixture extends ComicSource { constructor() { super(); while (true) {} } }' };
  const shortPool = createComicSourceProbePool({ concurrency: 1, timeoutMs: 600 });
  await assert.rejects(shortPool.run(loop), /超时/);
  assert.equal((await shortPool.run(record)).ok, true);
});
