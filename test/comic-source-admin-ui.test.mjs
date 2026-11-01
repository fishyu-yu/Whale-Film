import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../frontend/admin.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../frontend/admin.html', import.meta.url), 'utf8');
const batchScript = script.slice(script.indexOf('let comicSourceList = []'), script.indexOf('function openComicSourceDialog()'));
const source = { id: 'bad', name: '<img src=x onerror=alert(1)>', key: '<key>', enabled: true, ok: false, reason: '<script>错误</script>' };
const report = (extra = {}) => ({ id: 'r1', pending: false, completed: 3, total: 3, unavailable: [source], results: [source], duplicates: [{ keep: { id: 'keep', name: '保留源', key: 'same' }, remove: [{ id: 'copy', name: '<副本>', key: 'same' }], reason: '<相同>' }], applied: { disabled: false, deduplicated: false }, ...extra });

function setup(responses = []) {
  const elements = new Map(), requests = [], timers = new Map(), confirmations = [];
  let timerId = 0, confirmResult = true;
  const decode = value => value.replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[entity]));
  function node(attributes = '') {
    const attributesMap = Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, decode(value || '')]));
    return {
      hidden: false, disabled: Object.hasOwn(attributesMap, 'disabled'), checked: Object.hasOwn(attributesMap, 'checked'), indeterminate: false,
      textContent: '', open: false, events: {}, children: [], htmlWrites: [],
      dataset: Object.fromEntries(Object.entries(attributesMap).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value])),
      closest(selector) { return Object.hasOwn(attributesMap, selector.slice(1, -1)) ? this : null; },
      get innerHTML() { return this.htmlWrites.at(-1) || ''; },
      set innerHTML(value) {
        this.htmlWrites.push(value);
        this.children = [...value.matchAll(/<(?:input|button)\b([^>]*)>/g)].map(([, attrs]) => node(attrs));
      },
      addEventListener(type, handler) { this.events[type] = handler; },
      showModal() { this.open = true; this.openCount = (this.openCount || 0) + 1; },
      close() { this.open = false; }
    };
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  }
  const querySelectorAll = selector => [...elements.values()].flatMap(item => item.children).filter(item => item.closest(selector));
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll }, window: { addEventListener() {} },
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
    toast() {},
    showErr(id, message) { element(id).textContent = message; element(id).hidden = false; },
    encodeURIComponent
  });
  vm.runInContext(`${script.split('\n')[0]}\nconst $ = id => document.getElementById(id);\n${batchScript}`, context);
  vm.runInContext(`comicSourceList = ${JSON.stringify([source, { id: 'keep', name: '保留源', enabled: true }, { id: 'copy', name: '副本', enabled: true }])}; renderComicSources()`, context);
  return {
    element, requests, timers, confirmations, context, querySelectorAll,
    change(id, checked) { element(id).checked = checked; return element(id).events.change({ target: element(id) }); },
    select(container, attribute, id, checked) {
      const input = querySelectorAll(`[${attribute}]`).find(item => item.dataset.id === id);
      assert.ok(input, `缺少选择框 ${id}`);
      input.checked = checked;
      return element(container).events.change({ target: input });
    },
    async toggleResult(id) {
      const button = querySelectorAll('[data-comic-check-toggle]').find(item => item.dataset.id === id);
      assert.ok(button, `缺少结果操作 ${id}`);
      element('comic-check-results').events.click({ target: button });
      await vm.runInContext('Promise.resolve()', context);
    },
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
  const renders = ui.element('comic-sources-wrap').htmlWrites;
  assert.equal(renders.length, 7); // 初始渲染一次，每次成功操作分别渲染锁定、返回数据和解锁状态。
  assert.match(renders[1], /data-act="cs-toggle"[^>]*disabled/);
  assert.match(renders[3], /停用/);
  assert.match(renders[6], /还没有导入漫画源/);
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

test('列表勾选支持全选、取消、半选和反选，并同步真实选择框', async () => {
  const ui = setup();
  assert.equal(ui.element('btn-comic-sources-disable').disabled, true);
  ui.select('comic-sources-wrap', 'data-comic-source-select', 'bad', true);
  assert.equal(ui.element('comic-sources-all').indeterminate, true);
  assert.equal(ui.element('comic-sources-all').checked, false);
  assert.equal(ui.element('comic-sources-selected').textContent, '已选 1 / 3');
  assert.equal(ui.element('btn-comic-sources-disable').disabled, false);
  ui.change('comic-sources-all', true);
  assert.equal(ui.element('comic-sources-all').checked, true);
  assert.equal(ui.element('comic-sources-all').indeterminate, false);
  assert.ok(ui.querySelectorAll('[data-comic-source-select]').every(input => input.checked));
  ui.select('comic-sources-wrap', 'data-comic-source-select', 'copy', false);
  assert.equal(ui.element('comic-sources-all').indeterminate, true);
  await ui.click('btn-comic-sources-invert');
  assert.equal(ui.run('JSON.stringify([...comicSourceSelected])'), '["copy"]');
  ui.change('comic-sources-all', false);
  assert.equal(ui.element('comic-sources-selected').textContent, '已选 0 / 3');
  assert.ok(ui.querySelectorAll('[data-comic-source-select]').every(input => !input.checked));
  assert.equal(ui.requests.length, 0);
});

test('空列表禁用选择与批量按钮，不发送空批量请求', async () => {
  const ui = setup();
  ui.run('comicSourceList = []; renderComicSources()');
  for (const id of ['comic-sources-all', 'btn-comic-sources-invert', 'btn-comic-sources-enable', 'btn-comic-sources-disable']) assert.equal(ui.element(id).disabled, true);
  assert.equal(ui.element('comic-sources-all').checked, false);
  assert.equal(ui.element('comic-sources-all').indeterminate, false);
  assert.equal(ui.element('comic-sources-selected').textContent, '已选 0 / 0');
  await ui.click('btn-comic-sources-enable');
  await ui.click('btn-comic-sources-disable');
  assert.equal(ui.requests.length, 0);
});

test('列表批量关闭只发送一次包含全部所选ids的请求，并使旧报告失效', async () => {
  const items = [{ ...source, enabled: false }, { id: 'keep', name: '保留源', enabled: true }, { id: 'copy', name: '副本', enabled: false }];
  const ui = setup([ok(report()), ok({ items })]);
  await ui.click('btn-check-comic-sources');
  ui.select('comic-check-results', 'data-comic-check-select', 'bad', true);
  ui.select('comic-sources-wrap', 'data-comic-source-select', 'bad', true);
  ui.select('comic-sources-wrap', 'data-comic-source-select', 'copy', true);
  await ui.click('btn-comic-sources-disable');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].url, '/api/admin/comic/sources/enabled');
  assert.equal(JSON.stringify(ui.requests[1].body), '{"ids":["bad","copy"],"enabled":false}');
  assert.equal(ui.run('comicCheckReport'), null);
  assert.equal(ui.run('comicCheckSelected.size'), 0);
  assert.equal(ui.element('comic-check-dialog').open, false);
  assert.equal(ui.element('btn-comic-check-results').hidden, true);
  assert.match(ui.element('comic-check-progress').textContent, /源配置已更新/);
  assert.match(ui.element('comic-sources-wrap').innerHTML, /停用/);
  assert.equal(ui.element('btn-comic-sources-enable').disabled, false);
  assert.equal(ui.element('btn-comic-sources-disable').disabled, true);
  const writes = ui.element('comic-sources-wrap').htmlWrites;
  assert.equal(writes.length, 3); // 初始列表、请求锁定、成功刷新解锁。
  assert.match(writes[1], /data-comic-source-select[^>]*disabled/);
  await ui.click('btn-comic-check-results');
  assert.equal(ui.element('comic-check-dialog').open, false);
});

test('列表批量启用发送enabled true，刷新后更新真实行状态', async () => {
  const ui = setup([ok({ items: [{ ...source, enabled: true }] })]);
  ui.run(`comicSourceList = ${JSON.stringify([{ ...source, enabled: false }])}; renderComicSources()`);
  ui.change('comic-sources-all', true);
  assert.equal(ui.element('btn-comic-sources-enable').disabled, false);
  await ui.click('btn-comic-sources-enable');
  assert.equal(JSON.stringify(ui.requests[0].body), '{"ids":["bad"],"enabled":true}');
  assert.match(ui.element('comic-sources-wrap').innerHTML, /role-badge admin/);
  assert.equal(ui.element('btn-comic-sources-enable').disabled, true);
  assert.equal(ui.element('btn-comic-sources-disable').disabled, false);
});

test('列表批量请求锁阻止重复、检测及报告操作，失败保留选择和原状态', async () => {
  let resolve;
  const ui = setup([ok(report()), () => new Promise(done => { resolve = done; })]);
  await ui.click('btn-check-comic-sources');
  ui.select('comic-sources-wrap', 'data-comic-source-select', 'bad', true);
  const applying = ui.click('btn-comic-sources-disable');
  await ui.click('btn-comic-sources-disable');
  await ui.click('btn-comic-sources-enable');
  await ui.click('btn-check-comic-sources');
  await ui.click('btn-comic-check-disable');
  await ui.click('btn-comic-sources-invert');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.element('comic-sources-all').disabled, true);
  assert.ok(ui.querySelectorAll('[data-comic-source-select]').every(input => input.disabled));
  resolve({ ok: false, data: { error: '没有操作权限' } });
  await applying;
  assert.equal(ui.element('comic-source-bulk-error').textContent, '没有操作权限');
  assert.equal(ui.run('JSON.stringify([...comicSourceSelected])'), '["bad"]');
  assert.equal(ui.run('comicSourceList[0].enabled'), true);
  assert.equal(ui.run('comicCheckReport.id'), 'r1');
  assert.equal(ui.element('comic-check-dialog').open, true);
  assert.equal(ui.element('btn-comic-sources-disable').disabled, false);
  assert.equal(ui.element('comic-sources-all').disabled, false);
  assert.equal(ui.element('comic-sources-all').indeterminate, true);
});

const mixedResults = [
  { id: 'keep', name: '正常源', key: 'good', enabled: false, ok: true, reason: '完整可用', elapsedMs: 1200 },
  { id: 'copy', name: '部分源', key: 'partial', enabled: true, ok: true, partial: true, reason: '搜索可用，推荐失败' },
  source
];
const mixedReport = () => report({ results: mixedResults });
function mixedSetup(responses = []) {
  const ui = setup([ok(mixedReport()), ...responses]);
  ui.run(`comicSourceList = ${JSON.stringify(mixedResults)}; renderComicSources()`);
  return ui;
}

test('报告完整展示可用、部分可用、失败及当前启停状态，并转义全部结果', async () => {
  const ui = mixedSetup();
  await ui.click('btn-check-comic-sources');
  const markup = ui.element('comic-check-results').innerHTML;
  assert.match(markup, /正常源[\s\S]*可用 · 已关闭/);
  assert.match(markup, /部分源[\s\S]*部分可用 · 已启用/);
  assert.match(markup, /不可用 · 已启用/);
  assert.match(markup, /1\.2 秒/);
  assert.match(markup, /搜索可用，推荐失败/);
  assert.match(markup, /&lt;img/);
  assert.match(markup, /&lt;script&gt;/);
  assert.doesNotMatch(markup, /<img|<script>/);
  assert.equal(ui.querySelectorAll('[data-comic-check-select]').length, 3);
  assert.equal(ui.element('btn-comic-check-enable').disabled, false);
});

test('报告勾选支持半选、取消、全选和反选，选中动作仅提交所选ids', async () => {
  const items = mixedResults.map(item => ({ ...item, enabled: false }));
  const ui = mixedSetup([ok({ items, report: mixedReport() })]);
  await ui.click('btn-check-comic-sources');
  ui.select('comic-check-results', 'data-comic-check-select', 'bad', true);
  assert.equal(ui.element('comic-check-all').indeterminate, true);
  assert.equal(ui.element('comic-check-selected').textContent, '已选 1 / 3');
  ui.change('comic-check-all', true);
  assert.equal(ui.element('comic-check-all').checked, true);
  assert.ok(ui.querySelectorAll('[data-comic-check-select]').every(input => input.checked));
  ui.select('comic-check-results', 'data-comic-check-select', 'copy', false);
  await ui.click('btn-comic-check-invert');
  assert.equal(ui.run('JSON.stringify([...comicCheckSelected])'), '["copy"]');
  await ui.click('btn-comic-check-disable-selected');
  assert.equal(ui.requests[1].url, '/api/admin/comic/sources/check/r1/apply');
  assert.equal(JSON.stringify(ui.requests[1].body), '{"action":"disable-selected","ids":["copy"]}');
  assert.equal(ui.element('btn-comic-check-disable-selected').disabled, true);
  assert.equal(ui.element('btn-comic-check-enable-selected').disabled, false);
  assert.match(ui.element('comic-check-results').innerHTML, /部分源[\s\S]*部分可用 · 已关闭/);
  ui.change('comic-check-all', false);
  assert.equal(ui.element('comic-check-selected').textContent, '已选 0 / 3');
  assert.equal(ui.element('comic-check-all').indeterminate, false);
});

test('报告选中启用保留ids且成功刷新列表和报告当前状态', async () => {
  const items = mixedResults.map(item => ({ ...item, enabled: true }));
  const ui = mixedSetup([ok({ items, report: mixedReport() })]);
  await ui.click('btn-check-comic-sources');
  ui.select('comic-check-results', 'data-comic-check-select', 'keep', true);
  await ui.click('btn-comic-check-enable-selected');
  assert.equal(JSON.stringify(ui.requests[1].body), '{"action":"enable-selected","ids":["keep"]}');
  assert.equal(ui.element('btn-comic-check-enable-selected').disabled, true);
  assert.match(ui.element('comic-check-results').innerHTML, /正常源[\s\S]*可用 · 已启用/);
  assert.equal(ui.element('comic-check-all').indeterminate, true);
});

for (const [id, action] of [['keep', 'enable-selected'], ['bad', 'disable-selected']]) {
  test(`报告单行${action}动作只包含本行id，不依赖已勾选项`, async () => {
    const items = mixedResults.map(item => ({ ...item, enabled: item.id === id ? action === 'enable-selected' : item.enabled }));
    const ui = mixedSetup([ok({ items, report: mixedReport() })]);
    await ui.click('btn-check-comic-sources');
    ui.select('comic-check-results', 'data-comic-check-select', 'copy', true);
    await ui.toggleResult(id);
    assert.equal(JSON.stringify(ui.requests[1].body), JSON.stringify({ action, ids: [id] }));
    assert.equal(ui.run('JSON.stringify([...comicCheckSelected])'), '["copy"]');
    assert.equal(ui.run(`comicSourceList.find(source => source.id === '${id}').enabled`), action === 'enable-selected');
  });
}

test('报告启用可用源不传ids，包含部分可用源而不改变失败源', async () => {
  const items = mixedResults.map(item => ({ ...item, enabled: item.ok }));
  const ui = mixedSetup([ok({ items, report: mixedReport() })]);
  ui.run('comicSourceList = comicSourceList.map(source => ({ ...source, enabled: false })); renderComicSources()');
  await ui.click('btn-check-comic-sources');
  await ui.click('btn-comic-check-enable');
  assert.equal(JSON.stringify(ui.requests[1].body), '{"action":"enable-available"}');
  assert.equal(Object.hasOwn(ui.requests[1].body, 'ids'), false);
  assert.equal(ui.element('btn-comic-check-enable').disabled, true);
  assert.match(ui.element('comic-check-results').innerHTML, /部分源[\s\S]*部分可用 · 已启用/);
  assert.match(ui.element('comic-check-results').innerHTML, /不可用 · 已关闭/);
});

test('报告操作请求锁覆盖选中、可用、单行及列表批量操作，失败恢复结果与选择', async () => {
  let reject;
  const ui = mixedSetup([() => new Promise((_, fail) => { reject = fail; })]);
  await ui.click('btn-check-comic-sources');
  ui.select('comic-check-results', 'data-comic-check-select', 'keep', true);
  const applying = ui.click('btn-comic-check-enable-selected');
  for (const id of ['btn-comic-check-enable-selected', 'btn-comic-check-disable-selected', 'btn-comic-check-enable', 'btn-comic-check-disable', 'btn-comic-check-remove', 'btn-comic-sources-enable', 'btn-comic-sources-disable', 'btn-check-comic-sources']) await ui.click(id);
  await ui.toggleResult('bad');
  await ui.click('btn-comic-check-invert');
  ui.change('comic-check-all', false);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.run('JSON.stringify([...comicCheckSelected])'), '["keep"]');
  assert.equal(ui.element('comic-check-all').disabled, true);
  assert.ok(ui.querySelectorAll('[data-comic-check-toggle]').every(button => button.disabled));
  assert.ok(ui.querySelectorAll('[data-comic-check-select]').every(input => input.disabled));
  reject(new Error('网络断开'));
  await applying;
  assert.equal(ui.element('comic-check-error').textContent, '网络断开');
  assert.equal(ui.element('comic-check-dialog').open, true);
  assert.equal(ui.run('comicSourceList.find(source => source.id === "keep").enabled'), false);
  assert.equal(ui.element('btn-comic-check-enable-selected').disabled, false);
  assert.equal(ui.element('btn-comic-check-enable').disabled, false);
  assert.equal(ui.element('btn-check-comic-sources').disabled, false);
  assert.equal(ui.element('comic-check-all').indeterminate, true);
  assert.ok(ui.querySelectorAll('[data-comic-check-select]').find(input => input.dataset.id === 'keep').checked);
  assert.match(ui.element('comic-check-results').innerHTML, /正常源[\s\S]*可用 · 已关闭/);
});

test('空报告禁用全选反选及所有选中操作，动作不发请求', async () => {
  const ui = setup([ok(report({ total: 0, completed: 0, results: [], unavailable: [], duplicates: [] }))]);
  ui.run('comicSourceList = []; renderComicSources()');
  await ui.click('btn-check-comic-sources');
  for (const id of ['comic-check-all', 'btn-comic-check-invert', 'btn-comic-check-enable', 'btn-comic-check-enable-selected', 'btn-comic-check-disable-selected']) assert.equal(ui.element(id).disabled, true);
  await ui.click('btn-comic-check-enable');
  await ui.click('btn-comic-check-enable-selected');
  await ui.click('btn-comic-check-disable-selected');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.element('comic-check-selected').textContent, '已选 0 / 0');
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

test('列表批量更新后忽略迟到的检测启动响应', async () => {
  let resolve;
  const ui = setup([() => new Promise(done => { resolve = done; }), ok({ items: [{ ...source, enabled: false }], changed: ['bad'] })]);
  const starting = ui.click('btn-check-comic-sources');
  ui.change('comic-sources-all', true);
  await ui.click('btn-comic-sources-disable');
  resolve(ok(report({ pending: true })));
  await starting;
  assert.equal(ui.run('comicCheckReport'), null);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.element('btn-comic-check-results').hidden, true);
});

test('列表批量更新后忽略迟到的轮询响应', async () => {
  let resolve;
  const ui = setup([ok(report({ pending: true })), () => new Promise(done => { resolve = done; }), ok({ items: [{ ...source, enabled: false }], changed: ['bad'] })]);
  await ui.click('btn-check-comic-sources');
  const polling = ui.tick();
  ui.change('comic-sources-all', true);
  await ui.click('btn-comic-sources-disable');
  resolve(ok(report()));
  await polling;
  assert.equal(ui.run('comicCheckReport'), null);
  assert.equal(ui.element('comic-check-dialog').open, false);
  assert.equal(ui.timers.size, 0);
});

test('单源测试防重复请求并在失败后恢复按钮', async () => {
  let reject;
  const ui = setup([() => new Promise((_, fail) => { reject = fail; })]);
  vm.runInContext(script.slice(script.indexOf('async function testComicSource('), script.indexOf('async function toggleComicSource(')), ui.context);
  const first = ui.run(`testComicSource(${JSON.stringify(source)})`);
  await ui.run(`testComicSource(${JSON.stringify(source)})`);
  assert.equal(ui.requests.length, 1);
  assert.match(ui.element('comic-sources-wrap').innerHTML, /测试中…/);
  reject(new Error('断网'));
  await first;
  assert.equal(ui.run('comicSourceTests.size'), 0);
  assert.doesNotMatch(ui.element('comic-sources-wrap').innerHTML, /测试中…/);
});

test('弹窗标签、进度播报和独立操作按钮已接线', () => {
  assert.match(html, /id="comic-check-dialog" aria-labelledby="comic-check-title"/);
  assert.match(html, /id="comic-check-progress"[^>]*aria-live="polite"/);
  for (const id of ['btn-check-comic-sources', 'comic-sources-all', 'btn-comic-sources-invert', 'btn-comic-sources-enable', 'btn-comic-sources-disable', 'comic-check-results', 'comic-check-all', 'btn-comic-check-invert', 'btn-comic-check-enable', 'btn-comic-check-enable-selected', 'btn-comic-check-disable-selected', 'btn-comic-check-disable', 'btn-comic-check-remove']) assert.ok(html.includes(`id="${id}"`), `缺少控件 ${id}`);
});
