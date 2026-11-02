/* 漫画筛选面板「题材」可见性回归：
   1) 货架接口只回 __all__（分类接口挂掉的源）时，用该源分类兜底，题材行不能空；
   2) 浏览器缓存命中时第一帧就有 chips，不再先闪一次「题材读取中」；
   3) 全部失败时给「题材读取失败，点击重试」，而不是只剩「不限类型」。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const app = await fs.readFile(new URL('../frontend/app.js', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('let comicSources=null'), app.indexOf('function render(){'));

function makeStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    clear: () => map.clear(),
    get size() { return map.size; }
  };
}

function setup(responses, { storage = makeStorage(), filters = true } = {}) {
  const elements = Object.fromEntries(['comic-filters', 'filter-toggle', 'comic-results'].map(id => [id, {
    innerHTML: '', textContent: '', hidden: false, attributes: {}, dataset: {},
    classList: { toggle() {}, remove() {} },
    setAttribute(key, value) { this.attributes[key] = value; },
    querySelectorAll: () => [],
    contains: () => false
  }]));
  const calls = [];
  const context = vm.createContext({
    state: { media: 'comic', view: 'categories', q: '' },
    filtersOpen: true,
    AbortController, AbortSignal, URLSearchParams, Date,
    localStorage: storage,
    $: key => elements[key],
    escapeHTML: value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    document: { activeElement: null },
    window: { scrollY: 0, scrollTo() {} },
    setTimeout: () => 0, clearTimeout: () => {},
    request: async (url, options) => { calls.push({ url, options }); const next = responses.shift(); if (next instanceof Error) throw next; return typeof next === 'function' ? next(url, options) : next; }
  });
  vm.runInContext(code, context);
  const run = text => vm.runInContext(text, context);
  const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  return { elements, calls, context, run, flush, storage };
}

test('货架只回 __all__ 时用该源分类兜底，题材行不留空', async () => {
  const ui = setup([
    { batch: 7, shelves: [{ genre: '__all__', name: '全部作品', count: 0 }] },
    { items: [{ id: '奇幻', name: '奇幻', sources: ['src-a'] }, { id: '校园', name: '校园', sources: ['src-b'] }] }
  ]);
  ui.run('comicSourceId="src-a";renderComicFilters()');
  await ui.flush();
  const html = ui.elements['comic-filters'].innerHTML;
  assert.match(html, /data-comic-genre="奇幻"/);
  assert.doesNotMatch(html, /data-comic-genre="校园"/, '不属于该源的题材不该出现');
  assert.doesNotMatch(html, /题材读取中|题材读取失败/);
  assert.deepEqual(ui.calls.map(call => new URL(call.url, 'http://local').pathname), ['/api/comic/shelves', '/api/comic/categories']);
});

test('题材缓存命中时首帧即出 chips，不发请求', async () => {
  const storage = makeStorage();
  storage.setItem('yingji.comicGenres.v3', JSON.stringify({
    '': { at: Date.now(), batch: 3, items: [{ genre: '冒险', name: '冒险', count: 12 }] }
  }));
  const ui = setup([], { storage });
  ui.run('renderComicFilters()');
  assert.match(ui.elements['comic-filters'].innerHTML, /data-comic-genre="冒险"/);
  assert.equal(ui.calls.length, 0);
});

test('换源后按源各存一份缓存，切回来不再请求', async () => {
  const storage = makeStorage();
  const ui = setup([
    { batch: 9, shelves: [{ genre: '冒险', name: '冒险', count: 12 }] },
    { batch: 9, shelves: [{ genre: '日常', name: '日常', count: 8 }] }
  ], { storage });
  ui.run('comicSourceId="src-a";renderComicFilters()');
  await ui.flush();
  ui.run('comicSourceId="src-b";renderComicFilters()');
  await ui.flush();
  assert.equal(ui.calls.length, 2);
  ui.run('comicSourceId="src-a";renderComicFilters()');
  await ui.flush();
  assert.equal(ui.calls.length, 2, '切回已缓存的源不该再请求');
  assert.match(ui.elements['comic-filters'].innerHTML, /data-comic-genre="冒险"/);
});

test('三层兜底都失败时给出重试提示，冷却内不重复请求', async () => {
  const ui = setup([new Error('网络断开'), { items: [] }, new Error('仍失败')]);
  ui.run('comicSourceId="src-a";renderComicFilters()');
  await ui.flush();
  const html = ui.elements['comic-filters'].innerHTML;
  assert.match(html, /题材读取失败，点击重试/);
  assert.equal(ui.calls.length, 3, '货架 + 源分类 + 全源并集各一次');
  ui.run('renderComicFilters()');
  await ui.flush();
  assert.equal(ui.calls.length, 3, '冷却期内不再自动请求');
});
