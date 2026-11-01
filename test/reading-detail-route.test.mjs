import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readPageRoute } from '../frontend/page-router.js';

const app = readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('async function openDetail('), app.indexOf('function closeDetail('));

function setup(path, handler) {
  const elements = new Map(), calls = [], mounted = [], rendered = [], histories = [];
  const element = id => {
    if (!elements.has(id)) elements.set(id, { open: false, innerHTML: '', scrollTop: 0, showModal() { this.open = true; } });
    return elements.get(id);
  };
  const context = vm.createContext({
    location: { href: 'http://localhost' + path }, readPageRoute,
    document: { activeElement: null, body: { style: {} }, title: '' },
    $: element, encodeURIComponent,
    escapeHTML: value => String(value).replace(/</g, '&lt;'),
    readingUI: { unmountDetail() {}, isReading: work => ['comic', 'novel'].includes(work?.channel), mountDetail: work => mounted.push(work) },
    scheduleHero() {}, renderDetail: work => rendered.push(work),
    changeHistory: (...args) => histories.push(args),
    MOVIE_CHANNELS: ['movie', 'tv', 'anime'], relatedLists: new Map(),
    request: async url => { calls.push(url); return handler(url); },
  });
  vm.runInContext('let detailId=null,detailVersion=0,detailMovie=null,detailHint=null,lastFocus=null;\n' + code, context);
  return { calls, mounted, rendered, histories, elements, context, open: (id, hint = null) => { context.id = id; context.hint = hint; return vm.runInContext('openDetail(id,hint)', context); } };
}

for (const channel of ['novel', 'comic']) {
  test(channel + ' 详情深链无列表缓存时读取阅读接口而非影视接口', async () => {
    const work = { id: channel + '-fixture', title: '原创作品', channel };
    const ui = setup('/' + channel + '/detail/' + work.id, async () => ({ work }));
    await ui.open(work.id);
    assert.deepEqual(ui.calls, ['/api/reading/works/' + work.id]);
    assert.deepEqual(ui.mounted, [work]);
    assert.equal(ui.rendered.length, 0);
    assert.equal(ui.elements.get('detail-dialog').open, true);
    assert.equal(ui.context.document.title, '原创作品 · 映集');
  });
}

test('影视详情仍加载影视资料与相关推荐，不改写历史行为', async () => {
  const movie = { id: 'movie-fixture', title: '原创影片', channel: 'movie' };
  const ui = setup('/movie/detail/movie-fixture', async url => url.endsWith('/related') ? { items: [] } : { movie });
  await ui.open(movie.id);
  assert.deepEqual(ui.calls, ['/api/movies/movie-fixture', '/api/movies/movie-fixture/related']);
  assert.deepEqual(ui.rendered, [movie]);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.histories)), [['add', movie.id, { quiet: true }]]);
  assert.equal(ui.mounted.length, 0);
});

test('已有阅读作品提示时仍立即打开，不额外请求详情', async () => {
  const work = { id: 'novel-fixture', title: '原创作品', channel: 'novel' };
  const ui = setup('/novel/detail/novel-fixture', async () => { throw new Error('不应请求'); });
  await ui.open(work.id, work);
  assert.deepEqual(ui.calls, []);
  assert.deepEqual(ui.mounted, [work]);
});

test('阅读深链失败使用作品错误文案并转义源错误', async () => {
  const ui = setup('/novel/detail/novel-missing', async () => { throw new Error('<失效>'); });
  await ui.open('novel-missing');
  assert.match(ui.elements.get('detail-body').innerHTML, /作品详情加载失败/);
  assert.match(ui.elements.get('detail-body').innerHTML, /&lt;失效>/);
  assert.doesNotMatch(ui.elements.get('detail-body').innerHTML, /影片详情加载失败/);
});
