import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const adminScript = readFileSync(new URL('../frontend/admin.js', import.meta.url), 'utf8');
const adminHtml = readFileSync(new URL('../frontend/admin.html', import.meta.url), 'utf8');
const appScript = readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');
const indexHtml = readFileSync(new URL('../frontend/index.html', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../backend/lib/reading-routes.mjs', import.meta.url), 'utf8');

const start = adminScript.indexOf('/* ---------- 小说源（Legado JSON，写入数据库） ---------- */');
const end = adminScript.indexOf('/* 批量检测只读');
assert.ok(start > 0 && end > start, '找不到小说源后台代码段');
const block = adminScript.slice(start, end);

function setup(responses = [], deletes = []) {
  const elements = new Map(), requests = [], deletions = [], toasts = [], confirmations = [];
  let confirmResult = true;
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, open: false, events: {},
        addEventListener(type, handler) { this.events[type] = handler; },
        reset() {
          this.value = '';
          if (id === 'novel-source-form') for (const field of ['ns-json', 'ns-url', 'ns-file']) element(field).value = '';
        },
        showModal() { this.open = true; },
        close() { this.open = false; },
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    document: { getElementById: element, querySelectorAll: () => [] },
    setTimeout, clearTimeout, URL,
    confirm(message) { confirmations.push(message); return confirmResult; },
    async api(url, body) {
      requests.push({ url, body });
      const next = responses.shift();
      if (!next) throw new Error('意外请求 ' + url);
      if (next instanceof Error) throw next;
      return next;
    },
    async apiDelete(url) {
      deletions.push(url);
      const next = deletes.shift();
      if (!next) throw new Error('意外删除请求 ' + url);
      return next;
    },
    toast(message) { toasts.push(message); },
    showErr(id, message) { element(id).textContent = message; element(id).hidden = false; },
    encodeURIComponent,
  });
  vm.runInContext(`
    const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const $ = id => document.getElementById(id);
    ${block}
  `, context);
  return {
    element, requests, deletions, toasts, confirmations, context,
    run: code => vm.runInContext(code, context),
    submitForm: async () => {
      await element('novel-source-form').events.submit({ preventDefault() {} });
    },
    importFile: async (text, size = Buffer.byteLength(text)) => {
      element('ns-file').files = [{ size, text: async () => text }];
      await element('ns-file').events.change({ target: element('ns-file') });
    },
    confirm(value) { confirmResult = value; },
  };
}

const ok = data => ({ ok: true, data });
const novelSource = {
  id: 'legado-1', name: '小说测试源', kind: 'novel', engine: 'legado', enabled: true,
  config: { rule: { bookSourceUrl: 'https://novel.example' } },
};
const comicSource = { id: 'comic-1', name: '漫画源', kind: 'comic', engine: 'venera', enabled: true, config: {} };

test('后台小说源面板、导入弹窗与标签入口存在，且和漫画源分开', () => {
  assert.match(adminHtml, /data-tab="novel-sources"[^>]*>小说源</);
  assert.match(adminHtml, /id="tab-novel-sources"/);
  assert.match(adminHtml, /id="novel-sources-wrap"/);
  assert.match(adminHtml, /id="novel-source-dialog"/);
  assert.match(adminHtml, /id="ns-json"/);
  assert.match(adminHtml, /id="ns-file"/);
  assert.match(adminHtml, /id="ns-url"/);
  assert.match(adminHtml, /id="novel-source-import-summary"[^>]*role="status"/);
  assert.match(adminHtml, /数组合集/);
  assert.match(adminHtml, /最多 2 MiB/);
  assert.match(adminHtml, /id="btn-new-novel-source"/);
  assert.match(adminHtml, /admin\.js\?v=[\w-]+/);
  assert.match(adminScript, /\['movies','comic-sources','novel-sources','users'\]/);
  assert.match(adminScript, /loadNovelSourcesAdmin\(\)/);
  assert.match(adminScript, /data-act="ns-delete"/);
});

test('小说源列表只显示小说来源，并按接口返回渲染状态', async () => {
  const ui = setup([ok({ items: [comicSource, novelSource] })]);
  await ui.run('loadNovelSourcesAdmin()');
  const html = ui.element('novel-sources-wrap').innerHTML;
  assert.match(html, /小说测试源/);
  assert.match(html, /https:\/\/novel\.example/);
  assert.match(html, /legado/);
  assert.match(html, /启用/);
  assert.doesNotMatch(html, /漫画源/);
});

test('导入小说源提交 Legado JSON，成功后关闭弹窗并刷新列表', async () => {
  const ui = setup([
    ok({ items: [] }),
    ok({ source: novelSource }),
    ok({ items: [novelSource] }),
  ]);
  await ui.run('loadNovelSourcesAdmin()');
  ui.run('openNovelSourceDialog()');
  await ui.importFile('{"bookSourceName":"测试"}');
  assert.equal(ui.element('ns-json').value, '{"bookSourceName":"测试"}');
  ui.element('ns-json').value = '{"bookSourceName":"测试"}';
  await ui.submitForm();
  assert.equal(ui.requests[1].url, '/api/admin/reading/sources');
  assert.equal(ui.requests[1].body.legado, '{"bookSourceName":"测试"}');
  assert.equal(ui.element('novel-source-dialog').open, false);
  assert.match(ui.toasts.at(-1), /已导入「小说测试源」/);
  assert.match(ui.element('novel-sources-wrap').innerHTML, /小说测试源/);
});

test('导入失败在弹窗内报错且不关闭', async () => {
  const ui = setup([ok({ items: [] }), { ok: false, data: { error: '尚未安全实现的书源能力：loginUrl' } }]);
  await ui.run('loadNovelSourcesAdmin()');
  ui.run('openNovelSourceDialog()');
  ui.element('ns-json').value = '{"loginUrl":"/login"}';
  await ui.submitForm();
  assert.equal(ui.element('novel-source-form-error').hidden, false);
  assert.match(ui.element('novel-source-form-error').textContent, /loginUrl/);
  assert.equal(ui.element('novel-source-dialog').open, true);
  assert.equal(ui.element('novel-source-save').disabled, false);
});

test('JSON 地址只提交 legadoUrl 给后端，全成功后按数量提示并关闭', async () => {
  const ui = setup([
    ok({ sources: [novelSource], errors: [], total: 1, imported: 1, disabled: 0 }),
    ok({ items: [novelSource] }),
  ]);
  ui.run('openNovelSourceDialog()');
  ui.element('ns-url').value = '  https://example.com/shuyuan  ';
  await ui.submitForm();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[0].url, '/api/admin/reading/sources');
  assert.deepEqual(Object.keys(ui.requests[0].body), ['legadoUrl']);
  assert.equal(ui.requests[0].body.legadoUrl, 'https://example.com/shuyuan');
  assert.equal(ui.element('novel-source-dialog').open, false);
  assert.match(ui.toasts.at(-1), /已导入 1 个书源/);
  assert.match(ui.toasts.at(-1), /未验证可读/);
});

test('数组 JSON 部分失败保留逐项摘要与停用原因，刷新列表但不宣称可用', async () => {
  const disabledSource = {
    ...novelSource, id: 'disabled', name: '<停用源>', enabled: false,
    config: { importError: '不支持 <script>alert("x")</script> & JS' },
  };
  const ui = setup([
    ok({
      sources: [novelSource, disabledSource],
      errors: [{ index: 2, name: '<失败源>', error: '缺少 <ruleContent> & 正文规则' }],
      total: 3, imported: 2, disabled: 1,
    }),
    ok({ items: [novelSource, disabledSource] }),
  ]);
  ui.run('openNovelSourceDialog()');
  const text = '[{"bookSourceName":"测试"},{"bookSourceName":"停用"},{}]';
  ui.element('ns-json').value = text;
  await ui.submitForm();
  assert.equal(ui.requests[0].body.legado, text);
  assert.equal(ui.requests[0].body.legadoUrl, undefined);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.element('novel-source-dialog').open, true);
  assert.equal(ui.element('novel-source-save').disabled, false);
  const summary = ui.element('novel-source-import-summary');
  assert.equal(summary.hidden, false);
  assert.match(summary.innerHTML, /共 3 项，已导入 2 项，停用 1 项，失败 1 项/);
  assert.match(summary.innerHTML, /第 3 项「&lt;失败源&gt;」导入失败/);
  assert.match(summary.innerHTML, /缺少 &lt;ruleContent&gt; &amp; 正文规则/);
  assert.match(summary.innerHTML, /「&lt;停用源&gt;」已保存但停用/);
  assert.match(summary.innerHTML, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; JS/);
  assert.doesNotMatch(summary.innerHTML, /<script>|<失败源>|<ruleContent>/);
  assert.match(ui.element('novel-sources-wrap').innerHTML, /小说测试源/);
  assert.equal(ui.toasts.length, 0);
});

test('停用源导入错误经过转义且启用被阻止，不能靠开关伪造兼容', async () => {
  const ui = setup([ok({ items: [{
    ...novelSource, enabled: false,
    config: { importError: '<img src=x onerror="alert(1)"> & 不支持 JS' },
  }] })]);
  await ui.run('loadNovelSourcesAdmin()');
  const html = ui.element('novel-sources-wrap').innerHTML;
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; 不支持 JS/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /data-act="ns-toggle"[^>]*disabled[^>]*>需重新导入/);
  assert.match(html, /停用（规则不受支持）/);
  await ui.run('toggleNovelSource(novelSourceList[0])');
  assert.equal(ui.requests.length, 1);
  assert.match(ui.toasts.at(-1), /修正规则后重新导入/);
});

test('仅有停用项也保持摘要，旧式单项返回仍显示具体不兼容原因', async () => {
  const disabledSource = { ...novelSource, enabled: false, config: { importError: 'WebView 不受支持' } };
  const ui = setup([ok({ source: disabledSource }), ok({ items: [disabledSource] })]);
  ui.run('openNovelSourceDialog()');
  ui.element('ns-json').value = '{}';
  await ui.submitForm();
  assert.equal(ui.element('novel-source-dialog').open, true);
  assert.match(ui.element('novel-source-import-summary').innerHTML, /停用 1 项，失败 0 项/);
  assert.match(ui.element('novel-source-import-summary').innerHTML, /WebView 不受支持/);
  assert.equal(ui.toasts.length, 0);
});

test('批次全部失败仍展示每项错误且刷新列表，不被 HTTP 错误吞掉', async () => {
  const ui = setup([
    { ok: false, data: {
      sources: [], errors: [{ index: 0, name: '失败源', error: '正文规则不受支持' }],
      total: 1, imported: 0, disabled: 0,
    } },
    ok({ items: [] }),
  ]);
  ui.run('openNovelSourceDialog()');
  ui.element('ns-json').value = '[{}]';
  await ui.submitForm();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.element('novel-source-dialog').open, true);
  assert.match(ui.element('novel-source-import-summary').innerHTML, /正文规则不受支持/);
  assert.match(ui.element('novel-source-import-summary').innerHTML, /已导入 0 项/);
});

test('空输入、JSON 与 URL 同填、无效 URL 不会提交请求', async () => {
  const ui = setup();
  ui.run('openNovelSourceDialog()');
  await ui.submitForm();
  assert.match(ui.element('novel-source-form-error').textContent, /填写 JSON 地址/);
  ui.element('ns-json').value = '[{}]';
  ui.element('ns-url').value = 'https://example.com/sources';
  await ui.submitForm();
  assert.match(ui.element('novel-source-form-error').textContent, /二选一/);
  ui.element('ns-json').value = '';
  for (const url of ['javascript:alert(1)', 'file:///tmp/source.json', 'not a url']) {
    ui.element('ns-url').value = url;
    await ui.submitForm();
    assert.match(ui.element('novel-source-form-error').textContent, /HTTP \/ HTTPS/);
  }
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.element('novel-source-save').disabled, false);
});

test('文件超过 2 MiB 时不读取，边界文件允许，文件与 URL 冲突明确报错', async () => {
  const ui = setup();
  ui.run('openNovelSourceDialog()');
  let reads = 0;
  ui.element('ns-json').value = '{"old":true}';
  ui.element('ns-file').files = [{ size: 2 * 1024 * 1024 + 1, text: async () => { reads++; return '[]'; } }];
  await ui.element('ns-file').events.change({ target: ui.element('ns-file') });
  assert.equal(reads, 0);
  assert.equal(ui.element('ns-json').value, '');
  assert.match(ui.element('novel-source-form-error').textContent, /超过 2 MiB/);
  await ui.importFile('[{}]', 2 * 1024 * 1024);
  assert.equal(ui.element('ns-json').value, '[{}]');
  ui.element('ns-url').value = 'https://example.com/sources';
  await ui.submitForm();
  assert.match(ui.element('novel-source-form-error').textContent, /二选一/);
  assert.equal(ui.requests.length, 0);
});

test('读取中的文件不能提交，关闭后重开不会被迟到的文件内容覆盖', async () => {
  const ui = setup();
  ui.run('openNovelSourceDialog()');
  let finishRead;
  ui.element('ns-file').files = [{ size: 10, text: () => new Promise(resolve => { finishRead = resolve; }) }];
  const pending = ui.element('ns-file').events.change({ target: ui.element('ns-file') });
  await ui.submitForm();
  assert.match(ui.element('novel-source-form-error').textContent, /文件读取中/);
  assert.equal(ui.requests.length, 0);
  ui.run('openNovelSourceDialog()');
  finishRead('[{}]');
  await pending;
  assert.equal(ui.element('ns-json').value, '');
});

test('小说规则校验的 validationOnly 成功不能表述为已联网可用', async () => {
  const ui = setup([ok({ validationOnly: true })]);
  await ui.run('testNovelSource({ id: "legado-1", name: "测试源" })');
  assert.match(ui.toasts.at(-1), /规则校验通过（未联网测试）/);
  assert.doesNotMatch(ui.toasts.at(-1), /可用/);
});

test('启停与删除调用小说源接口并刷新，取消删除不发请求', async () => {
  const ui = setup([
    ok({ items: [novelSource] }),
    ok({ ok: true }),
    ok({ items: [{ ...novelSource, enabled: false }] }),
    ok({ items: [] }),
  ], [ok({ ok: true })]);
  await ui.run('loadNovelSourcesAdmin()');
  await ui.run('toggleNovelSource(novelSourceList[0])');
  assert.match(ui.requests[1].url, /\/api\/admin\/reading\/sources\/legado-1\/enabled$/);
  assert.equal(ui.requests[1].body.enabled, false);
  assert.match(ui.element('novel-sources-wrap').innerHTML, /停用/);

  ui.confirm(false);
  await ui.run('deleteNovelSource(novelSourceList[0])');
  assert.equal(ui.deletions.length, 0);
  assert.match(ui.confirmations.at(-1), /确认删除小说源/);

  ui.confirm(true);
  await ui.run('deleteNovelSource(novelSourceList[0])');
  assert.equal(ui.deletions.length, 1);
  assert.match(ui.deletions[0], /\/api\/admin\/reading\/sources\/legado-1$/);
  assert.match(ui.element('novel-sources-wrap').innerHTML, /还没有导入小说源/);
});

test('已保存停用的规则错误不重复计成导入失败', async () => {
  const disabledSource = { ...novelSource, enabled: false, config: { importError: '脚本规则不支持' } };
  const ui = setup([
    ok({ sources: [disabledSource], errors: [{ index: 0, name: novelSource.name, error: '脚本规则不支持', disabled: true }], total: 1, imported: 1, disabled: 1 }),
    ok({ items: [disabledSource] }),
  ]);
  ui.run('openNovelSourceDialog()');
  ui.element('ns-json').value = '[{}]';
  await ui.submitForm();
  const html = ui.element('novel-source-import-summary').innerHTML;
  assert.match(html, /共 1 项，已导入 1 项，停用 1 项，失败 0 项/);
  assert.match(html, /已保存但停用/);
  assert.doesNotMatch(html, /导入失败/);
});

test('前台小说沿用漫画来源筛选与跨源搜索，不再只查本地作品库', () => {
  assert.match(appScript, /data-novel-source/);
  assert.match(appScript, /\/api\/novel\/search\?/);
  assert.match(appScript, /novelSourceId/);
  assert.match(appScript, /按小说源筛选/);
  assert.match(appScript, /filters\.media==='novel'&&filters\.q\.trim\(\)/);
  assert.match(indexHtml, /app\.js\?v=[\w.-]+/);
  const searchIndex = appScript.indexOf("filters.media==='novel'&&filters.q.trim()");
  const catalogIndex = appScript.indexOf('const data=await request(\'/api/reading/catalog?\'+p,{signal})');
  assert.ok(searchIndex > 0 && catalogIndex > searchIndex, '小说搜索必须在作品库回退之前');
});

test('小说搜索按书名与作者合并同书，来源计数按阅读类型统计', () => {
  assert.match(routes, /同一本书跨源合并成一个作品/);
  assert.match(routes, /hash\(\[title\.toLowerCase\(\), author\.toLowerCase\(\)\]\.join\('\|'\)\)/);
  assert.match(routes, /known\.sourceCount = Number\(known\.sourceCount \|\| 1\) \+ 1/);
  assert.match(routes, /reading_sources WHERE enabled AND kind=\?/);
  assert.match(appScript, /filters\.media==='novel'&&filters\.source\)p\.set\('source',filters\.source\)/);
  /* 迁移 010 后漫画/小说不再落库：作品库不再按来源过滤（目录恒空），
     来源计数仍按阅读类型统计，历史与收藏改由阅读条目聚合；
     迁移 015 起改用 LEFT JOIN，条目被删时仍用 reading_states 里存的作品标题兜底。 */
  assert.doesNotMatch(routes, /FROM comics|FROM novels|FROM music/);
  assert.match(routes, /FROM reading_states st LEFT JOIN reading_entries e ON e\.work_id = st\.work_id/);
  assert.match(routes, /st\.work_title/);
});
