import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createComicSourceChecks, findComicSourceDuplicates, probeComicSource } from '../backend/lib/comic-source-checks.mjs';

const source = (id, extra = {}) => ({ id, name: id, key: id, version: '1', enabled: true, script: `脚本-${id}`, updatedAt: 1, ...extra });
const valid = { comics: [{ id: 'work-1', title: '测试作品' }] };
const signature = sources => crypto.createHash('sha256').update(JSON.stringify(sources)).digest('hex');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
async function finish(checks, id) {
  for (let index = 0; index < 100; index++) {
    const report = checks.get(id);
    if (!report.pending) return report;
    await tick();
  }
  throw new Error('检测任务未完成');
}
function setup(initial, options = {}) {
  let sources = structuredClone(initial), saves = 0;
  const checks = createComicSourceChecks({
    listSources: async () => structuredClone(sources),
    runSource: async () => ({ ok: true, reason: '列表可用' }),
    saveSources: async (next, { expected }) => {
      assert.equal(expected, signature(sources));
      saves++;
      sources = structuredClone(next);
    },
    ...options,
  });
  return { checks, sources: () => sources, saves: () => saves, replace: next => { sources = structuredClone(next); } };
}

test('真实探测推荐与搜索，推荐失败时搜索兜底且仅请求一次', async () => {
  const calls = [];
  const result = await probeComicSource(source('a'), { createRuntime: async () => ({
    name: '实际名称', key: 'runtime-key', version: '2',
    explore: async () => { calls.push('explore'); throw new Error('推荐故障'); },
    search: async query => { calls.push(query); return valid; },
  }) });
  assert.equal(result.ok, true);
  assert.equal(result.partial, true);
  assert.equal(result.explore.ok, false);
  assert.equal(result.search.ok, true);
  assert.equal(result.name, '实际名称');
  assert.match(result.warning, /不保证章节/);
  assert.deepEqual(calls, ['explore', '少年']);
});

test('推荐成功搜索失败依然部分可用', async () => {
  const result = await probeComicSource(source('a'), { createRuntime: async () => ({
    explore: async () => valid,
    search: async () => { throw new Error('搜索故障'); },
  }) });
  assert.equal(result.ok, true);
  assert.equal(result.partial, true);
});

test('仅实例化、空列表或无效作品不能算成功', async () => {
  for (const comics of [[], [{ title: '没有标识' }], [{ id: 'x' }], [null]]) {
    const result = await probeComicSource(source('a'), { createRuntime: async () => ({ explore: async () => ({ comics }), search: async () => ({ comics }) }) });
    assert.equal(result.ok, false);
    assert.match(result.reason, /未返回有效作品/);
  }
});

test('初始化错误与双链超时返回清晰失败，不产生拒绝', async () => {
  const bad = await probeComicSource(source('a'), { createRuntime: async () => { throw new Error('脚本错误'); } });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, '脚本错误');
  const timeout = await probeComicSource(source('a'), { timeoutMs: 5, createRuntime: async () => ({ explore: () => new Promise(() => {}), search: () => new Promise(() => {}) }) });
  assert.equal(timeout.ok, false);
  assert.match(timeout.reason, /推荐超时.*搜索超时/);
  const initialization = await probeComicSource(source('a'), { timeoutMs: 5, createRuntime: () => new Promise(() => {}) });
  assert.match(initialization.reason, /初始化超时/);
});

test('包含停用源，不保存，限制并发，任务复用且进度累计', async () => {
  const gates = Array.from({ length: 6 }, deferred);
  let running = 0, maximum = 0;
  const fixture = setup(Array.from({ length: 6 }, (_, index) => source(String(index), { enabled: index !== 2 })), {
    concurrency: 2,
    runSource: async item => { running++; maximum = Math.max(maximum, running); await gates[Number(item.id)].promise; running--; return { ok: true }; },
  });
  const [first, second] = await Promise.all([fixture.checks.start(), fixture.checks.start()]);
  assert.equal(first.id, second.id);
  assert.equal(first.pending, true);
  assert.equal(first.total, 6);
  assert.equal((await fixture.checks.start()).id, first.id);
  gates[0].resolve();
  await tick();
  assert.equal(fixture.checks.get(first.id).completed, 1);
  for (const gate of gates) gate.resolve();
  const report = await finish(fixture.checks, first.id);
  assert.equal(report.completed, 6);
  assert.equal(maximum, 2);
  assert.equal(report.results.find(item => item.id === '2').enabled, false);
  assert.equal(fixture.saves(), 0);
  report.results[0].name = '不能篡改内部报告';
  assert.notEqual(fixture.checks.get(first.id).results[0].name, report.results[0].name);
});

test('单源异常和超时不终止整批', async () => {
  const fixture = setup([source('bad'), source('slow'), source('good')], {
    timeoutMs: 5,
    runSource: async item => {
      if (item.id === 'bad') throw new Error('网络错误');
      if (item.id === 'slow') return new Promise(() => {});
      return { ok: true };
    },
  });
  const started = await fixture.checks.start();
  await new Promise(resolve => setTimeout(resolve, 12));
  const report = await finish(fixture.checks, started.id);
  assert.equal(report.completed, 3);
  assert.deepEqual(report.unavailable.map(item => item.id), ['bad', 'slow']);
  assert.match(report.unavailable[0].reason, /网络错误/);
  assert.match(report.unavailable[1].reason, /超时/);
  assert.equal(report.results.every(item => item.elapsedMs >= 0), true);
});

test('重复key及脚本合并交叉组，同名不判重复，空值不判重复', () => {
  const sources = [
    source('a', { key: ' KEY ', script: '同脚本\r\n行' }),
    source('b', { key: 'k e y', script: '另一个脚本' }),
    source('c', { key: 'other', script: ' 同脚本\n行 ' }),
    source('d', { name: '同名', key: '', script: '' }),
    source('e', { name: '同名', key: '', script: '' }),
  ];
  const groups = findComicSourceDuplicates(sources);
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].keep.id, ...groups[0].remove.map(item => item.id)].sort(), ['a', 'b', 'c']);
});

test('keeper依次优先检测可用、启用、更新时间，最终稳定按原顺序', () => {
  const input = [source('a', { key: 'same', updatedAt: 8 }), source('b', { key: 'same', enabled: false, updatedAt: 10 }), source('c', { key: 'same', updatedAt: 9 })];
  assert.equal(findComicSourceDuplicates(input, [{ id: 'b', ok: true }])[0].keep.id, 'b');
  assert.equal(findComicSourceDuplicates(input)[0].keep.id, 'c');
  input[0].updatedAt = 9;
  assert.equal(findComicSourceDuplicates(input)[0].keep.id, 'a');
});

test('仅显式apply保存，停用不影响可用源，去重保留一份，两action顺序有效且幂等', async () => {
  for (const actions of [['disable-unavailable', 'remove-duplicates'], ['remove-duplicates', 'disable-unavailable']]) {
    const fixture = setup([source('good', { key: 'same' }), source('bad', { key: 'same' }), source('off', { enabled: false }), source('bad2')], {
      runSource: async item => ({ ok: item.id === 'good', reason: '测试结果' }),
    });
    const started = await fixture.checks.start();
    const report = await finish(fixture.checks, started.id);
    assert.equal(fixture.saves(), 0);
    assert.equal(report.duplicates[0].keep.id, 'good');
    for (const action of actions) {
      const applied = await fixture.checks.apply(started.id, action);
      assert.ok(applied.items.every(item => !('script' in item)));
      const repeated = await fixture.checks.apply(started.id, action);
      assert.deepEqual(repeated.disabled, []);
      assert.deepEqual(repeated.removed, []);
    }
    assert.deepEqual(fixture.sources().map(item => item.id), ['good', 'off', 'bad2']);
    assert.equal(fixture.sources().find(item => item.id === 'good').enabled, true);
    assert.equal(fixture.sources().find(item => item.id === 'bad2').enabled, false);
    assert.equal(fixture.saves(), 2);
    assert.deepEqual(fixture.checks.get(started.id).applied, { disabled: true, deduplicated: true });
  }
});

test('未完成409、未知action400、整个源列表变化409，失败不保存', async () => {
  const gate = deferred();
  const fixture = setup([source('a')], { runSource: async () => { await gate.promise; return { ok: false }; } });
  const started = await fixture.checks.start();
  await assert.rejects(fixture.checks.apply(started.id, 'disable-unavailable'), { status: 409 });
  await assert.rejects(fixture.checks.apply(started.id, 'other'), { status: 400 });
  gate.resolve();
  await finish(fixture.checks, started.id);
  fixture.replace([source('a'), source('new')]);
  await assert.rejects(fixture.checks.apply(started.id, 'disable-unavailable'), { status: 409 });
  assert.equal(fixture.saves(), 0);
});

test('脚本变动拒绝旧报告删除', async () => {
  const fixture = setup([source('a', { key: 'same' }), source('b', { key: 'same' })]);
  const started = await fixture.checks.start();
  await finish(fixture.checks, started.id);
  fixture.replace([source('a', { key: 'same' }), source('b', { key: 'same', script: '变更脚本' })]);
  await assert.rejects(fixture.checks.apply(started.id, 'remove-duplicates'), { status: 409 });
});

test('保存失败不假成功，队列可继续且可再次确认', async () => {
  let sources = [source('a')], fail = true;
  const checks = createComicSourceChecks({ listSources: async () => sources, runSource: async () => ({ ok: false }), saveSources: async next => { if (fail) throw new Error('磁盘不可写'); sources = next; } });
  const started = await checks.start();
  await finish(checks, started.id);
  await assert.rejects(checks.apply(started.id, 'disable-unavailable'), /磁盘不可写/);
  assert.equal(checks.get(started.id).applied.disabled, false);
  assert.equal(sources[0].enabled, true);
  fail = false;
  const result = await checks.apply(started.id, 'disable-unavailable');
  assert.deepEqual(result.disabled, ['a']);
});

test('报告只保留探测白名单，丢弃脚本及嵌套额外字段', async () => {
  const fixture = setup([source('a')], { runSource: async item => ({
    ...item, ok: false, config: { script: item.script }, extra: item,
    explore: { ok: false, count: 0, reason: '空列表', script: item.script, comics: [item] },
    search: { ok: true, count: 1, reason: '列表可用', config: item },
    partial: true, warning: '仅检测列表',
  }) });
  const started = await fixture.checks.start();
  const report = await finish(fixture.checks, started.id);
  assert.equal(JSON.stringify(report).includes('脚本-a'), false);
  assert.equal('config' in report.results[0], false);
  assert.equal('extra' in report.results[0], false);
  assert.deepEqual(report.results[0].explore, { ok: false, count: 0, reason: '空列表' });
  assert.equal(report.results[0].partial, true);
  const applied = await fixture.checks.apply(started.id, 'disable-unavailable');
  assert.equal(JSON.stringify(applied).includes('脚本-a'), false);
});

test('apply将检测签名传入保存回调，保存时并发变化返回409且不标记成功', async () => {
  let sources = [source('a')];
  const original = signature(sources);
  const checks = createComicSourceChecks({
    listSources: async () => structuredClone(sources),
    runSource: async () => ({ ok: false }),
    saveSources: async (next, options) => {
      assert.deepEqual(options, { expected: original });
      assert.equal(next[0].enabled, false);
      sources = [source('a', { script: '并发更新' })];
      if (signature(sources) !== options.expected) throw Object.assign(new Error('源配置已变化'), { status: 409 });
      sources = next;
    },
  });
  const started = await checks.start();
  await finish(checks, started.id);
  await assert.rejects(checks.apply(started.id, 'disable-unavailable'), { status: 409 });
  assert.equal(sources[0].script, '并发更新');
  assert.equal(sources[0].enabled, true);
  assert.equal(checks.get(started.id).applied.disabled, false);
});

async function persistenceHarness(initial, fs) {
  const code = await readFile(new URL('../backend/lib/comic-sources.mjs', import.meta.url), 'utf8');
  const persist = code.slice(code.indexOf('function persist('), code.indexOf('\nconst publicSource'));
  const context = vm.createContext({ initial: structuredClone(initial), fs, hash: value => crypto.createHash('sha256').update(value).digest('hex'), console: { error() {} } });
  vm.runInContext(`let cache = initial; let writeQueue = Promise.resolve();
    const DATA_DIR = '不访问真实磁盘', FILE = '不访问真实配置';
    const readFile = async () => cache;
    const browsePages = { clear() {} }, searchJobs = { clear() {} }, categories = { clear() {} };
    ${persist}
    globalThis.storage = { persist, current: () => cache };`, context);
  return context.storage;
}

test('持久化在队列执行时再次检查签名，拒绝覆盖排队期间的新配置', async () => {
  const initial = [source('a')], gate = deferred(), entered = deferred();
  let writes = 0;
  const storage = await persistenceHarness(initial, {
    mkdir: async () => {},
    writeFile: async () => { writes++; entered.resolve(); await gate.promise; },
    rename: async () => {},
  });
  const first = storage.persist([source('a', { script: '新配置' })]);
  await entered.promise;
  const second = storage.persist([source('a', { enabled: false })], { expected: signature(initial) });
  const rejection = assert.rejects(second, error => error.status === 409 && error.statusCode === 409);
  gate.resolve();
  await first;
  await rejection;
  assert.equal(writes, 1);
  assert.equal(storage.current()[0].script, '新配置');
  assert.equal(storage.current()[0].enabled, true);
});

test('磁盘写入或替换失败均不污染cache，持久化队列失败后仍能重试', async () => {
  for (const failingStep of ['writeFile', 'rename']) {
    const initial = [source('a')];
    let fail = true;
    const storage = await persistenceHarness(initial, Object.fromEntries(['mkdir', 'writeFile', 'rename'].map(step => [step, async () => {
      if (fail && step === failingStep) throw new Error('磁盘失败');
    }])));
    const next = [source('a', { enabled: false })];
    await assert.rejects(storage.persist(next, { expected: signature(initial) }), /磁盘失败/);
    assert.equal(storage.current()[0].enabled, true);
    assert.equal(signature(storage.current()), signature(initial));
    fail = false;
    await storage.persist(next, { expected: signature(initial) });
    assert.equal(storage.current()[0].enabled, false);
  }
});

test('任务TTL和容量有界，过期与未知任务404', async () => {
  let clock = 0;
  const fixture = setup([source('a')], { now: () => clock, ttlMs: 10, maxJobs: 2 });
  const ids = [];
  for (let index = 0; index < 3; index++) {
    const started = await fixture.checks.start();
    ids.push(started.id);
    await finish(fixture.checks, started.id);
  }
  assert.throws(() => fixture.checks.get(ids[0]), { status: 404 });
  assert.equal(fixture.checks.get(ids[1]).pending, false);
  clock = 11;
  assert.throws(() => fixture.checks.get(ids[2]), { status: 404 });
  await assert.rejects(fixture.checks.apply(ids[2], 'remove-duplicates'), { status: 404 });
  assert.throws(() => fixture.checks.get('unknown'), { status: 404 });
});

async function adminRouteHarness(operations = {}) {
  const [reading, api] = await Promise.all([
    readFile(new URL('../backend/lib/reading-routes.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../backend/lib/api.mjs', import.meta.url), 'utf8'),
  ]);
  const events = [];
  const context = vm.createContext({
    URL,
    currentUser: async req => { events.push(['auth']); return req.user ?? null; },
    handleCatalogRoutes: async () => false,
    json: (res, status, data) => { res.status = status; res.data = structuredClone(data); },
    readBody: async req => { events.push(['body']); return req.body ?? {}; },
    ...Object.fromEntries(['startComicSourceCheck', 'getComicSourceCheck', 'applyComicSourceCheck', 'setComicSourcesEnabled', 'setComicSourceEnabled'].map(name => [name, async (...args) => {
      events.push([name, ...args]);
      assert.ok(operations[name], `未预期调用 ${name}`);
      return operations[name](...args);
    }])),
  });
  const readingFunctions = reading.slice(reading.indexOf('export async function handleReadingRoutes('));
  const apiFunction = api.slice(api.indexOf('export async function handleApi('));
  vm.runInContext(`${readingFunctions.replaceAll('export async function ', 'async function ')}
    ${apiFunction.replace('export async function ', 'async function ')}
    globalThis.routes = { handleApi };`, context);
  return {
    events,
    async request(method, pathname, body, { user = { role: 'admin', mustChangePassword: false } } = {}) {
      const req = { method, url: pathname, body, user }, res = {};
      await context.routes.handleApi(req, res, pathname);
      return res;
    },
  };
}

const comicCheckPath = '/api/admin/comic/sources/check';

test('管理路由start/get/apply透传实际返回值、解码任务ID并只将action传给apply', async () => {
  const started = { id: '任务/一', pending: true, total: 2, completed: 0 };
  const report = { ...started, pending: false, completed: 2, unavailable: [{ id: 'bad' }] };
  const applied = { disabled: ['bad'], removed: [], items: [{ id: 'good' }] };
  const route = await adminRouteHarness({
    startComicSourceCheck: (...args) => { assert.deepEqual(args, []); return started; },
    getComicSourceCheck: id => { assert.equal(id, started.id); return report; },
    applyComicSourceCheck: (id, action) => { assert.equal(id, started.id); assert.equal(action, 'disable-unavailable'); return applied; },
  });
  const taskPath = comicCheckPath + '/' + encodeURIComponent(started.id);
  for (const [method, path, body, expected] of [
    ['POST', comicCheckPath, { action: 'remove-duplicates' }, started],
    ['GET', taskPath, undefined, report],
    ['POST', taskPath + '/apply', { action: 'disable-unavailable', id: '不应覆盖路径ID', extra: true }, applied],
  ]) {
    const response = await route.request(method, path, body);
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, expected);
  }
  assert.deepEqual(route.events.filter(([name]) => name !== 'auth'), [
    ['startComicSourceCheck'], ['getComicSourceCheck', started.id], ['body'],
    ['applyComicSourceCheck', started.id, 'disable-unavailable'],
  ]);
});

test('检测管理路由不会接受错误方法、额外路径或把GET apply当成查询', async () => {
  const route = await adminRouteHarness();
  for (const [method, path] of [
    ['GET', comicCheckPath], ['POST', comicCheckPath + '/job'],
    ['GET', comicCheckPath + '/job/apply'], ['PUT', comicCheckPath + '/job/apply'],
    ['POST', comicCheckPath + '/job/apply/extra'],
  ]) {
    const response = await route.request(method, path);
    assert.equal(response.status, 404);
  }
  assert.ok(route.events.every(([name]) => name === 'auth'));
});

test('start/get/apply的已知错误状态保留，未知错误统一503并保留原因', async () => {
  const cases = [
    ['POST', comicCheckPath, 'startComicSourceCheck'],
    ['GET', comicCheckPath + '/job', 'getComicSourceCheck'],
    ['POST', comicCheckPath + '/job/apply', 'applyComicSourceCheck'],
  ];
  for (const [method, path, operation] of cases) {
    for (const status of [400, 404, 409, 410, 500, undefined]) {
      const error = Object.assign(new Error('隔离故障'), { status });
      const route = await adminRouteHarness({ [operation]: () => { throw error; } });
      const response = await route.request(method, path, { action: 'remove-duplicates' });
      assert.equal(response.status, [400, 404, 409, 410].includes(status) ? status : 503);
      assert.deepEqual(response.data, { error: '隔离故障' });
    }
  }
});

test('未知及过期报告的GET和apply返回404，且不误触发start', async () => {
  const route = await adminRouteHarness(Object.fromEntries(['getComicSourceCheck', 'applyComicSourceCheck'].map(name => [name, id => {
    assert.ok(['unknown', 'expired'].includes(id));
    throw Object.assign(new Error(id === 'expired' ? '检测报告已过期' : '检测报告不存在'), { status: 404 });
  }])));
  for (const id of ['unknown', 'expired']) {
    for (const [method, suffix] of [['GET', ''], ['POST', '/apply']]) {
      const response = await route.request(method, `${comicCheckPath}/${id}${suffix}`, { action: 'remove-duplicates' });
      assert.equal(response.status, 404);
      assert.match(response.data.error, /检测报告/);
    }
  }
  assert.equal(route.events.some(([name]) => name === 'startComicSourceCheck'), false);
});

test('未完成和配置变化apply返回409，写入失败返回503，未提供action不默认执行', async () => {
  for (const [message, status, expected] of [
    ['检测尚未完成', 409, 409], ['源配置已变化', 409, 409], ['磁盘不可写', undefined, 503],
  ]) {
    const route = await adminRouteHarness({ applyComicSourceCheck: (id, action) => {
      assert.equal(id, 'job');
      assert.equal(action, 'remove-duplicates');
      throw Object.assign(new Error(message), { status });
    } });
    const response = await route.request('POST', comicCheckPath + '/job/apply', { action: 'remove-duplicates' });
    assert.equal(response.status, expected);
    assert.deepEqual(response.data, { error: message });
  }
  const route = await adminRouteHarness({ applyComicSourceCheck: (id, action) => {
    assert.equal(action, undefined);
    throw Object.assign(new Error('未知操作'), { status: 400 });
  } });
  assert.equal((await route.request('POST', comicCheckPath + '/job/apply', {})).status, 400);
});

test('未登录、普通用户及必须改密的管理员在start/get/apply调用和读请求体之前被拒绝', async () => {
  for (const user of [null, { role: 'user' }, { role: 'admin', mustChangePassword: true }]) {
    const route = await adminRouteHarness();
    for (const [method, path] of [
      ['POST', comicCheckPath], ['GET', comicCheckPath + '/job'], ['POST', comicCheckPath + '/job/apply'],
    ]) {
      const response = await route.request(method, path, { action: 'remove-duplicates' }, { user });
      assert.equal(response.status, 403);
      assert.match(response.data.error, user?.mustChangePassword ? /先修改默认密码/ : /需要管理员权限/);
    }
    assert.ok(route.events.length > 0);
    assert.ok(route.events.every(([name]) => name === 'auth'));
  }
});

test('有效管理员完成校验后才进入管理路由和读取apply请求体', async () => {
  const route = await adminRouteHarness({ applyComicSourceCheck: () => ({ disabled: [], removed: [] }) });
  const response = await route.request('POST', comicCheckPath + '/job/apply', { action: 'remove-duplicates' });
  assert.equal(response.status, 200);
  assert.deepEqual(route.events, [['auth'], ['auth'], ['body'], ['applyComicSourceCheck', 'job', 'remove-duplicates']]);
});

test('选中启停与启用全部可用源可连续执行，报告各处状态同步且不受全局幂等标记限制', async () => {
  const fixture = setup([source('a', { key: 'same', enabled: false }), source('b', { key: 'same' }), source('bad')], { runSource: async item => ({ ok: item.id !== 'bad' }) });
  const started = await fixture.checks.start();
  const report = await finish(fixture.checks, started.id);
  assert.equal(report.concurrency, 3);
  assert.deepEqual((await fixture.checks.apply(started.id, 'enable-available')).enabled, ['a']);
  let result = await fixture.checks.apply(started.id, 'disable-selected', ['a', 'bad']);
  assert.deepEqual(result.disabled, ['a', 'bad']);
  assert.equal(result.report.results.find(item => item.id === 'a').enabled, false);
  assert.equal(result.report.unavailable[0].enabled, false);
  assert.equal(result.report.duplicates[0].remove.find(item => item.id === 'a').enabled, false);
  await fixture.checks.apply(started.id, 'enable-selected', ['a']);
  result = await fixture.checks.apply(started.id, 'disable-selected', ['a']);
  assert.deepEqual(result.disabled, ['a']);
  assert.deepEqual((await fixture.checks.apply(started.id, 'disable-selected', ['a'])).changed, []);
  assert.equal(fixture.saves(), 4);
});

test('批量报告动作与选中动作交替时重算停用标记，可再次启用或停用', async () => {
  const fixture = setup([source('good', { enabled: false }), source('bad')], { runSource: async item => ({ ok: item.id === 'good' }) });
  const started = await fixture.checks.start();
  await finish(fixture.checks, started.id);
  assert.equal((await fixture.checks.apply(started.id, 'disable-unavailable')).report.applied.disabled, true);
  let result = await fixture.checks.apply(started.id, 'enable-selected', ['bad']);
  assert.equal(result.report.applied.disabled, false);
  assert.equal(result.report.unavailable[0].enabled, true);
  result = await fixture.checks.apply(started.id, 'disable-unavailable');
  assert.deepEqual(result.disabled, ['bad']);
  assert.equal(result.report.applied.disabled, true);
  assert.deepEqual((await fixture.checks.apply(started.id, 'enable-available')).enabled, ['good']);
  await fixture.checks.apply(started.id, 'disable-selected', ['good']);
  assert.deepEqual((await fixture.checks.apply(started.id, 'enable-available')).enabled, ['good']);
  assert.equal(fixture.saves(), 6);
});

test('选中动作严格校验数组、重复和报告范围，已删除项409且整次不保存', async () => {
  const fixture = setup([source('a', { key: 'same' }), source('b', { key: 'same' })]);
  const started = await fixture.checks.start();
  await finish(fixture.checks, started.id);
  for (const ids of [undefined, null, 'a', {}, [], [''], [1], ['a', 'a'], ['a', 'outside']]) {
    await assert.rejects(fixture.checks.apply(started.id, 'disable-selected', ids), { status: 400 });
  }
  assert.equal(fixture.saves(), 0);
  await fixture.checks.apply(started.id, 'remove-duplicates');
  await assert.rejects(fixture.checks.apply(started.id, 'disable-selected', ['a', 'b']), { status: 409 });
  assert.equal(fixture.saves(), 1);
  assert.equal(fixture.sources()[0].enabled, true);
});

test('选中动作保存失败不改变报告状态，可原子重试', async () => {
  let fail = true, items = [source('a'), source('b')];
  const checks = createComicSourceChecks({ listSources: async () => items, runSource: async () => ({ ok: true }), saveSources: async next => { if (fail) throw Error('磁盘失败'); items = next; } });
  const started = await checks.start();
  await finish(checks, started.id);
  await assert.rejects(checks.apply(started.id, 'disable-selected', ['a', 'b']), /磁盘失败/);
  assert.equal(checks.get(started.id).results.every(item => item.enabled), true);
  fail = false;
  assert.deepEqual((await checks.apply(started.id, 'disable-selected', ['a', 'b'])).disabled, ['a', 'b']);
});

async function toggleHarness(initial, storageOptions = {}) {
  const code = await readFile(new URL('../backend/lib/comic-sources.mjs', import.meta.url), 'utf8');
  let items = structuredClone(initial), saves = 0;
  const context = vm.createContext({
    readFile: async () => items,
    publicSource: item => ({ id: item.id, enabled: item.enabled !== false }),
    hash: value => crypto.createHash('sha256').update(value).digest('hex'), now: () => 2,
    persist: async (next, options) => { saves++; await storageOptions.beforeSave?.(); if (signature(items) !== options.expected) throw Object.assign(Error('源配置已变化'), { status: 409 }); if (storageOptions.fail) throw Error('磁盘失败'); items = next; },
  });
  const toggle = code.slice(code.indexOf('export async function setComicSourcesEnabled('), code.indexOf('export async function deleteComicSource('));
  vm.runInContext(`${toggle.replaceAll('export async function ', 'async function ')}; globalThis.toggle = setComicSourcesEnabled;`, context);
  return { toggle: context.toggle, items: () => items, saves: () => saves, replace: next => { items = next; } };
}

test('批量开关严格参数校验、一次原子保存、无变化不写盘', async () => {
  const fixture = await toggleHarness([source('a'), source('b')]);
  for (const [ids, enabled] of [[['a'], 'false'], [[], false], ['a', false], [['a', 'a'], false], [['a', 'missing'], false], [[null], true]]) {
    await assert.rejects(fixture.toggle(ids, enabled), error => error.status === 400);
  }
  assert.equal(fixture.saves(), 0);
  const result = await fixture.toggle(['a', 'b'], false);
  assert.deepEqual(Array.from(result.changed), ['a', 'b']);
  assert.equal(fixture.saves(), 1);
  assert.equal(result.items.every(item => !item.enabled && !('script' in item)), true);
  await fixture.toggle(['a', 'b'], false);
  assert.equal(fixture.saves(), 1);
});

test('批量开关写入失败与排队前配置冲突不部分保存', async () => {
  const failed = await toggleHarness([source('a'), source('b')], { fail: true });
  await assert.rejects(failed.toggle(['a', 'b'], false), /磁盘失败/);
  assert.equal(failed.items().every(item => item.enabled), true);
  let fixture;
  fixture = await toggleHarness([source('a'), source('b')], { beforeSave: () => fixture.replace([source('a', { script: '并发变化' }), source('b')]) });
  await assert.rejects(fixture.toggle(['a', 'b'], false), error => error.status === 409);
  assert.equal(fixture.items().every(item => item.enabled), true);
  assert.equal(fixture.items()[0].script, '并发变化');
});

test('批量路由与报告选中操作透传，保留旧单源响应', async () => {
  const route = await adminRouteHarness({
    setComicSourcesEnabled: (ids, enabled) => { assert.deepEqual(ids, ['a', 'b']); assert.equal(enabled, false); return { items: [], changed: ids }; },
    applyComicSourceCheck: (...args) => { assert.deepEqual(args, ['job', 'enable-selected', ['a']]); return { enabled: ['a'] }; },
    setComicSourceEnabled: (id, enabled) => { assert.equal(id, 'a'); assert.equal(enabled, true); return { id, enabled }; },
  });
  assert.deepEqual((await route.request('POST', '/api/admin/comic/sources/enabled', { ids: ['a', 'b'], enabled: false })).data, { items: [], changed: ['a', 'b'] });
  assert.equal((await route.request('POST', comicCheckPath + '/job/apply', { action: 'enable-selected', ids: ['a'] })).status, 200);
  assert.deepEqual((await route.request('POST', '/api/admin/comic/sources/a/enabled', { enabled: true })).data, { source: { id: 'a', enabled: true } });
});

test('批量开关鉴权发生在读请求体及写配置之前，错误状态不吞掉', async () => {
  for (const user of [null, { role: 'user' }, { role: 'admin', mustChangePassword: true }]) {
    const route = await adminRouteHarness();
    assert.equal((await route.request('POST', '/api/admin/comic/sources/enabled', { ids: ['a'], enabled: true }, { user })).status, 403);
    assert.equal(route.events.every(([name]) => name === 'auth'), true);
  }
  for (const status of [400, 409, undefined]) {
    const route = await adminRouteHarness({ setComicSourcesEnabled: () => { throw Object.assign(Error('保存失败'), { status }); } });
    assert.equal((await route.request('POST', '/api/admin/comic/sources/enabled', {})).status, status || 503);
  }
});
