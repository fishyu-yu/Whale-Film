import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../dist/admin.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../dist/admin.html', import.meta.url), 'utf8');
const batchScript = script.slice(script.indexOf('/* 批量检测只读'), script.indexOf('function openComicSourceDialog()'));
const source = { id: 'bad', name: '<img src=x onerror=alert(1)>', key: '<key>', enabled: true, ok: false, reason: '<script>错误</script>' };
const report = (extra = {}) => ({ id: 'r1', pending: false, completed: 3, total: 3, unavailable: [source], results: [source], duplicates: [{ keep: { id: 'keep', name: '保留源', key: 'same' }, remove: [{ id: 'copy', name: '<副本>', key: 'same' }], reason: '<相同>' }], applied: { disabled: false, deduplicated: false }, ...extra });

function setup(responses = []) {
  const elements = new Map(), requests = [], timers = new Map(), confirmations = [];
  let timerId = 0, confirmResult = true;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, disabled: false, textContent: '', innerHTML: '', open: false, events: {},
      addEventListener(type, handler) { this.events[type] = handler; },
      showModal() { this.open = true; this.openCount = (this.openCount || 0) + 1; },
      close() { this.open = false; }
    });
    return elements.get(id);
  }
  const context = vm.createContext({
    document: { getElementById: element }, window: { addEventListener() {} },
    setTimeout(handler) { timers.set(++timerId, handler); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    confirm(message) { confirmations.push(message); return confirmResult; },
    async api(url, body) {
      requests.push({ url, body });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next();
      assert.ok(next, `意外请求 ${url}`);
      return next;
    },
    toast() {}, renderComicSources() { context.renderCount = (context.renderCount || 0) + 1; },
    showErr(id, message) { element(id).textContent = message; element(id).hidden = false; },
    encodeURIComponent
  });
  vm.runInContext(`${script.split('\n')[0]}\nconst $ = id => document.getElementById(id); let comicSourceList = [];\n${batchScript}`, context);
  vm.runInContext(`comicSourceList = ${JSON.stringify([source, { id: 'keep', enabled: true }, { id: 'copy', enabled: true }])}`, context);
  return {
    element, requests, timers, confirmations, context,
    run(code) { return vm.runInContext(code, context); },
    async tick() { const [id, handler] = timers.entries().next().value; timers.delete(id); await handler(); },
    confirm(value) { confirmResult = value; },
    click(id) { return element(id).events.click(); }
  };
}
const ok = data => ({ ok: true, data });

test('一键检测进度轮询、双击锁与完成弹窗，检测和关闭均不应用配置', async () => {
  const ui = setup([ok(report({ pending: true, completed: 0 })), ok(report({ pending: true, completed: 2 })), ok(report())]);
  const first = ui.click('btn-check-comic-sources');
  await ui.click('btn-check-comic-sources');
  await first;
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.element('btn-check-comic-sources').disabled, true);
  assert.match(ui.element('comic-check-progress').textContent, /0 \/ 3/);
  await ui.tick();
  assert.match(ui.element('comic-check-progress').textContent, /2 \/ 3/);
  await ui.tick();
  assert.equal(ui.element('comic-check-dialog').open, true);
  assert.equal(ui.element('btn-check-comic-sources').disabled, false);
  assert.equal(ui.timers.size, 0);
  ui.element('comic-check-dialog').events.click({ target: ui.element('comic-check-dialog') });
  assert.equal(ui.element('comic-check-dialog').open, false);
  assert.equal(ui.requests.some(request => request.url.endsWith('/apply')), false);
});

test('不可用和重复源分区分别转义，正常源不混入不可用结果', async () => {
  const ui = setup([ok(report())]);
  await ui.run('startComicSourceCheck()');
  const unavailable = ui.element('comic-check-unavailable').innerHTML;
  assert.match(unavailable, /&lt;img/);
  assert.match(unavailable, /&lt;script&gt;/);
  assert.doesNotMatch(unavailable, /<script>|保留源/);
  const duplicates = ui.element('comic-check-duplicates').innerHTML;
  assert.match(duplicates, /保留：/);
  assert.match(duplicates, /将去掉：/);
  assert.match(duplicates, /&lt;副本&gt;/);
  assert.match(duplicates, /&lt;相同&gt;/);
});

test('不启用仅发送对应动作，两种操作可以依次应用并刷新列表', async () => {
  const disabledReport = report({ applied: { disabled: true, deduplicated: false } });
  const finalReport = report({ applied: { disabled: true, deduplicated: true } });
  const ui = setup([ok(report()), ok({ items: [{ ...source, enabled: false }], report: disabledReport }), ok({ items: [], report: finalReport })]);
  await ui.run('startComicSourceCheck()');
  await ui.click('btn-comic-check-disable');
  assert.equal(ui.requests[1].body.action, 'disable-unavailable');
  assert.equal(ui.confirmations.length, 0);
  assert.equal(ui.element('btn-comic-check-disable').disabled, true);
  assert.equal(ui.element('btn-comic-check-remove').disabled, false);
  await ui.click('btn-comic-check-remove');
  assert.equal(ui.requests[2].body.action, 'remove-duplicates');
  assert.equal(ui.confirmations.length, 1);
  assert.match(ui.confirmations[0], /不删除作品或阅读记录/);
  assert.equal(ui.element('btn-comic-check-remove').disabled, true);
  assert.equal(ui.context.renderCount, 2);
});

test('取消移除确认不发送写请求', async () => {
  const ui = setup([ok(report())]);
  await ui.run('startComicSourceCheck()');
  ui.confirm(false);
  await ui.click('btn-comic-check-remove');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.element('btn-comic-check-remove').disabled, false);
});

test('应用期间锁定两个操作，失败保留结果并恢复按钮', async () => {
  let resolve;
  const ui = setup([ok(report()), () => new Promise(done => { resolve = done; })]);
  await ui.run('startComicSourceCheck()');
  const applying = ui.click('btn-comic-check-disable');
  await ui.click('btn-comic-check-disable');
  await ui.click('btn-comic-check-remove');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.element('btn-comic-check-remove').disabled, true);
  assert.equal(ui.element('btn-check-comic-sources').disabled, true);
  resolve({ ok: false, data: { error: '<保存失败>' } });
  await applying;
  assert.equal(ui.element('comic-check-error').textContent, '<保存失败>');
  assert.equal(ui.element('comic-check-dialog').open, true);
  assert.match(ui.element('comic-check-unavailable').innerHTML, /&lt;img/);
  assert.equal(ui.element('btn-comic-check-disable').disabled, false);
  assert.equal(ui.element('btn-comic-check-remove').disabled, false);
});

test('轮询失败清理定时器并允许继续当前报告', async () => {
  const ui = setup([ok(report({ pending: true, completed: 1 })), new Error('离线'), ok(report())]);
  await ui.run('startComicSourceCheck()');
  await ui.tick();
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.element('btn-check-comic-sources').disabled, false);
  assert.equal(ui.element('btn-check-comic-sources').textContent, '重试检测');
  assert.match(ui.element('comic-check-progress').textContent, /离线/);
  await ui.click('btn-check-comic-sources');
  assert.equal(ui.requests[2].body, undefined);
  assert.equal(ui.element('comic-check-dialog').open, true);
});

for (const total of [0, 3]) {
  test(total ? '全部正常时不提供任何配置操作' : '空源列表明确提示且不提供配置操作', async () => {
    const ui = setup([ok(report({ total, completed: total, unavailable: [], duplicates: [] }))]);
    await ui.run('startComicSourceCheck()');
    assert.equal(ui.element('comic-check-dialog').open, true);
    assert.equal(ui.element('btn-comic-check-disable').disabled, true);
    assert.equal(ui.element('btn-comic-check-remove').disabled, true);
    if (!total) assert.match(ui.element('comic-check-summary').textContent, /暂无漫画源/);
    else assert.match(ui.element('comic-check-summary').textContent, /0 个不可用，0 组重复/);
    await ui.click('btn-comic-check-disable');
    await ui.click('btn-comic-check-remove');
    assert.equal(ui.requests.length, 1);
  });
}

test('报告失败源已停用或已移除时，不启用按钮不可执行', async () => {
  const ui = setup([ok(report())]);
  ui.run('comicSourceList = []');
  await ui.run('startComicSourceCheck()');
  assert.equal(ui.element('btn-comic-check-disable').disabled, true);
  await ui.click('btn-comic-check-disable');
  assert.equal(ui.requests.length, 1);
});

test('启动失败恢复按钮且重试可重新启动检测', async () => {
  const ui = setup([{ ok: false, data: { error: '暂时不可用' } }, ok(report())]);
  await ui.run('startComicSourceCheck()');
  assert.equal(ui.element('btn-check-comic-sources').disabled, false);
  assert.equal(ui.timers.size, 0);
  assert.match(ui.element('comic-check-progress').textContent, /暂时不可用/);
  await ui.click('btn-check-comic-sources');
  assert.equal(ui.requests[1].url, '/api/admin/comic/sources/check');
  assert.equal(ui.element('comic-check-dialog').open, true);
});

test('单个测试使用真实结果标识并展示失败原因', async () => {
  const ui = setup([ok({ ok: false, reason: '搜索不可用' })]);
  const toasts = [];
  ui.context.toast = message => toasts.push(message);
  vm.runInContext(script.slice(script.indexOf('async function testComicSource('), script.indexOf('async function toggleComicSource(')), ui.context);
  await ui.run(`testComicSource(${JSON.stringify(source)})`);
  assert.equal(toasts.at(-1), '搜索不可用');
});

test('单个测试部分可用展示原因，不误标为不可用', async () => {
  const ui = setup([ok({ ok: true, partial: true, reason: '推荐失败，搜索可用' })]);
  const toasts = [];
  ui.context.toast = message => toasts.push(message);
  vm.runInContext(script.slice(script.indexOf('async function testComicSource('), script.indexOf('async function toggleComicSource(')), ui.context);
  await ui.run(`testComicSource(${JSON.stringify(source)})`);
  assert.match(toasts.at(-1), /部分可用 · 推荐失败，搜索可用/);
});

test('弹窗标签、进度播报和独立操作按钮已接线', () => {
  assert.match(html, /id="comic-check-dialog" aria-labelledby="comic-check-title"/);
  assert.match(html, /id="comic-check-progress"[^>]*aria-live="polite"/);
  for (const id of ['btn-check-comic-sources', 'btn-comic-check-disable', 'btn-comic-check-remove']) assert.ok(html.includes(`id="${id}"`));
});
