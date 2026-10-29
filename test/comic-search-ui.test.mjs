import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const app = await fs.readFile(new URL('../dist/app.js', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('let comicSources=null'), app.indexOf('function render(){'));
function setup(responses, { observer = true, hero = false } = {}) {
  let clock = 1000000;
  const elements = Object.fromEntries(['comic-results', 'comic-result-title', 'comic-search-note', 'comic-browse-sentinel', 'comic-browse-message', 'comic-browse-more', 'comic-source-chips', ...(hero ? ['comic-hero', 'comic-hero-next', 'comic-hero-poster', 'comic-hero-backdrop'] : [])].map(id => [id, {
    innerHTML: '', textContent: '', hidden: false, attributes: {}, top: 1000,
    setAttribute(key, value) { this.attributes[key] = value; },
    insertAdjacentHTML(position, html) { assert.equal(position, 'beforeend'); this.innerHTML += html; },
    getBoundingClientRect() { return { top: this.top }; },
  }]));
  const timers = new Map(), calls = [], observers = [], listeners = new Map(); let id = 0;
  const window = { scrollY: 0, innerHeight: 800, scrollTo({ top }) { this.scrollY = top; }, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) };
  const context = vm.createContext({
    state: { media: 'comic', q: '边缘' }, AbortController, AbortSignal, URLSearchParams,
    Date: class extends Date { static now() { return clock; } },
    readPageRoute: () => ({ state: { media: 'comic', view: 'discover', source: '', q: '' } }),
    $: key => elements[key], escapeHTML: value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    localAsset: value => String(value).startsWith('assets/') ? '/' + value : value,
    detailURL: work => '/comic/detail/' + encodeURIComponent(work.id),
    movieCard: movie => `<article>${movie.id}</article>`,
    window,
    ...(observer ? { IntersectionObserver: class {
      constructor(callback, options) { this.callback = callback; this.options = options; this.targets = new Set(); observers.push(this); }
      observe(target) { this.targets.add(target); }
      disconnect() { this.targets.clear(); }
    } } : {}),
    setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: key => timers.delete(key),
    request: async (url, options) => { calls.push({ url, options }); const next = responses.shift(); if (next instanceof Error) throw next; return typeof next === 'function' ? next(url, options) : next; },
  });
  vm.runInContext(code, context);
  const run = text => vm.runInContext(text, context);
  const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  const tick = async () => { const [key, fn] = timers.entries().next().value; timers.delete(key); await fn(); await flush(); };
  const intersect = async () => { observers.at(-1).callback([{ isIntersecting: true }]); await flush(); };
  return { elements, timers, calls, observers, listeners, window, run, flush, tick, intersect, advance: ms => { clock += ms; } };
}

test('首批结果立即显示，轮询补充且完成后停止', async () => {
  const ui = setup([
    { items: [{ id: 'fast' }], pending: true, completed: 1, total: 2 },
    { items: [{ id: 'fast' }, { id: 'slow' }], pending: false, completed: 2, total: 2 },
  ]);
  ui.run('scheduleComicSearch()'); await ui.flush();
  assert.equal(ui.calls.length, 1);
  assert.match(ui.calls[0].url, /progressive=1/);
  assert.match(ui.elements['comic-results'].innerHTML, /fast/);
  assert.match(ui.elements['comic-search-note'].textContent, /1\/2/);
  await ui.tick();
  assert.match(ui.elements['comic-results'].innerHTML, /slow/);
  assert.equal(ui.timers.size, 0);
});

test('换词取消旧请求，过期响应不覆盖新结果', async () => {
  const ui = setup([{ items: [{ id: 'old' }], pending: true }, { items: [{ id: 'new' }], pending: false }]);
  ui.run('scheduleComicSearch(); state.q="新词"; scheduleComicSearch()'); await ui.flush();
  assert.equal(ui.calls[0].options.signal.aborted, true);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>new</article>');
  assert.equal(ui.timers.size, 0);
});

test('取消搜索会终止轮询与请求', async () => {
  const ui = setup([{ items: [], pending: true }]);
  ui.run('scheduleComicSearch()'); await ui.flush();
  ui.run('cancelComicSearch()');
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.calls[0].options.signal.aborted, true);
});

test('部分源故障不清空已显示结果', async () => {
  const ui = setup([{ items: [{ id: 'fast' }], pending: true }, new Error('断线')]);
  ui.run('scheduleComicSearch()'); await ui.flush(); await ui.tick();
  assert.match(ui.elements['comic-results'].innerHTML, /fast/);
  assert.match(ui.elements['comic-search-note'].textContent, /已保留当前结果/);
});

test('所有源完成且无结果后才显示空状态', async () => {
  const ui = setup([{ items: [], pending: true }, { items: [], pending: false, errors: ['来源超时'] }]);
  ui.run('scheduleComicSearch()'); await ui.flush();
  assert.doesNotMatch(ui.elements['comic-results'].innerHTML, /没有搜到/);
  await ui.tick();
  assert.match(ui.elements['comic-results'].innerHTML, /没有搜到结果：来源超时/);
});

const browsePage = (ids, nextCursor = null, errors = []) => ({ items: ids.map(id => ({ id })), hasMore: nextCursor !== null, nextCursor, errors });

test('推荐首次只读取一页，接近底部才追加下一页并在末页停止', async () => {
  const ui = setup([browsePage(['first'], 'page-2'), browsePage(['second'])]);
  ui.run('scheduleComicBrowse()');
  assert.equal(ui.calls.length, 0);
  assert.match(ui.elements['comic-results'].innerHTML, /comic-loading-card/);
  await ui.tick();
  assert.equal(ui.calls.length, 1);
  assert.equal(new URL(ui.calls[0].url, 'http://localhost').searchParams.get('pageSize'), '24');
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  assert.equal(ui.elements['comic-results'].attributes['aria-busy'], 'false');
  assert.equal(ui.observers[0].targets.size, 1);
  await ui.flush();
  assert.equal(ui.calls.length, 1);
  await ui.intersect();
  assert.equal(ui.calls.length, 2);
  assert.match(ui.calls[1].url, /cursor=page-2/);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article><article>second</article>');
  assert.match(ui.elements['comic-browse-message'].textContent, /全部推荐已加载完/);
  assert.equal(ui.observers[0].targets.size, 0);
  await ui.intersect();
  assert.equal(ui.calls.length, 2);
});

test('触底重复回调只发一个请求，并按作品 ID 去重追加', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const ui = setup([browsePage(['first'], 'page-2'), () => pending]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  await ui.intersect(); await ui.intersect(); await ui.intersect();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.elements['comic-results'].attributes['aria-busy'], 'true');
  resolve(browsePage(['first', 'second', 'second'])); await ui.flush();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article><article>second</article>');
});

test('后续页失败保留作品并暂停自动请求，点击重试读取同一游标', async () => {
  const ui = setup([browsePage(['first'], 'page-2'), new Error('网络断开'), browsePage(['second'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick(); await ui.intersect();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  assert.match(ui.elements['comic-browse-message'].textContent, /已保留当前漫画.*网络断开/);
  assert.equal(ui.elements['comic-browse-more'].textContent, '重试加载');
  await ui.intersect(); assert.equal(ui.calls.length, 2);
  ui.elements['comic-browse-more'].onclick(); await ui.flush();
  assert.equal(ui.calls.length, 3);
  assert.equal(ui.calls[1].url, ui.calls[2].url);
  assert.match(ui.elements['comic-results'].innerHTML, /second/);
});

test('首屏失败可重试，部分源不可用不会清空可用推荐', async () => {
  const ui = setup([new Error('读取超时'), browsePage(['first'], null, ['来源甲暂不可用'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  assert.match(ui.elements['comic-results'].innerHTML, /推荐暂时无法加载/);
  ui.elements['comic-browse-more'].onclick(); await ui.flush();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  assert.match(ui.elements['comic-search-note'].textContent, /1 个源暂不可用/);
  assert.match(ui.elements['comic-browse-message'].textContent, /部分漫画源暂不可用/);
  assert.equal(ui.elements['comic-browse-more'].hidden, false);
});

test('切源断开旧观察器，迟到请求只写其缓存不污染新列表', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const ui = setup([() => pending, browsePage(['new'])]);
  ui.run('scheduleComicBrowse()');
  const first = ui.tick(); await ui.flush();
  ui.run('comicSourceId="source-b"; scheduleComicBrowse()'); await ui.tick();
  assert.equal(ui.calls[0].options.signal.aborted, false);
  assert.match(ui.calls[1].url, /source=source-b/);
  resolve(browsePage(['old'], 'old-page')); await first;
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>new</article>');
  assert.equal(ui.observers[0].targets.size, 0);
  ui.run('comicSourceId=""; scheduleComicBrowse()');
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>old</article>');
  assert.equal(ui.calls.length, 2);
});

test('离开漫画页取消待执行加载，观察器旧回调不再发请求', async () => {
  const ui = setup([browsePage(['first'], 'page-2')]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  ui.run('state.media="movie"; cancelComicSearch()');
  await ui.intersect();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.observers[0].targets.size, 0);
  assert.equal(ui.timers.size, 0);
});

test('无自动观察能力时以滚动事件续载，取消时移除监听', async () => {
  const ui = setup([browsePage(['first'], 'page-2'), browsePage(['second'])], { observer: false });
  ui.run('scheduleComicBrowse()'); await ui.tick();
  assert.equal(ui.calls.length, 1);
  ui.elements['comic-browse-sentinel'].top = 100;
  ui.listeners.get('scroll')(); await ui.flush();
  assert.equal(ui.calls.length, 2);
  ui.run('cancelComicSearch()'); assert.equal(ui.listeners.size, 0);
});

test('源游标不前进时停止请求，过期恢复时保留现有作品不清屏', async () => {
  const expired = Object.assign(new Error('推荐已过期'), { status: 410 });
  const ui = setup([browsePage(['first'], 'same'), browsePage(['bad'], 'same'), expired, browsePage(['first', 'fresh'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick(); await ui.intersect();
  assert.match(ui.elements['comic-browse-message'].textContent, /分页信息无效/);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  ui.elements['comic-browse-more'].onclick(); await ui.flush();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  await ui.tick();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article><article>fresh</article>');
  assert.equal(new URL(ui.calls.at(-1).url, 'http://localhost').searchParams.has('cursor'), false);
});

const progressivePage = (ids, pollCursor, completed = 1, total = 2) => ({ ...browsePage(ids), hasMore: true, nextCursor: null, pending: true, pollCursor, completed, total });

test('快源首批立即显示，同页轮询不翻页，完成后才触底续页', async () => {
  const ui = setup([
    progressivePage(['fast'], 'current-page'),
    progressivePage(['fast', 'middle'], 'current-page'),
    { ...browsePage(['fast', 'middle', 'slow'], 'page-2'), pending: false },
    browsePage(['tail']),
  ]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  assert.match(ui.calls[0].url, /progressive=1/);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>fast</article>');
  assert.match(ui.elements['comic-search-note'].textContent, /其余来源加载中/);
  assert.equal(ui.observers[0].targets.size, 0);
  await ui.intersect(); assert.equal(ui.calls.length, 1);
  await ui.tick();
  assert.match(ui.calls[1].url, /cursor=current-page/);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>fast</article><article>middle</article>');
  await ui.tick();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>fast</article><article>middle</article><article>slow</article>');
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.observers[0].targets.size, 1);
  await ui.intersect();
  assert.match(ui.calls[3].url, /cursor=page-2/);
  assert.match(ui.elements['comic-results'].innerHTML, /tail/);
});

test('空增量快照保留加载状态，不提前显示无结果', async () => {
  const ui = setup([progressivePage([], 'poll', 0), { ...browsePage(['ready']), pending: false }]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  assert.match(ui.elements['comic-results'].innerHTML, /comic-loading-card/);
  assert.doesNotMatch(ui.elements['comic-results'].innerHTML, /没有提供/);
  await ui.tick();
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>ready</article>');
});

test('影视往返即时恢复两页结果与滚动位置，不重复请求首页', async () => {
  const ui = setup([browsePage(['first'], 'page-2'), browsePage(['second'], 'page-3'), browsePage(['third'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick(); await ui.intersect();
  ui.window.scrollY = 1300;
  ui.run('state.media="movie"; cancelComicSearch()');
  ui.window.scrollY = 0;
  ui.run('state.media="comic"; scheduleComicBrowse()');
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article><article>second</article>');
  assert.equal(ui.window.scrollY, 1300);
  await ui.intersect();
  assert.match(ui.calls[2].url, /cursor=page-3/);
  assert.match(ui.elements['comic-results'].innerHTML, /third/);
});

test('首屏未返回时切走再回来复用在途请求，不中断或双发', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const ui = setup([() => pending]);
  ui.run('scheduleComicBrowse()');
  const first = ui.tick(); await ui.flush();
  ui.run('state.media="movie"; cancelComicSearch(); state.media="comic"; scheduleComicBrowse()');
  const restored = ui.tick(); await ui.flush();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].options.signal.aborted, false);
  resolve(browsePage(['ready'])); await first; await restored;
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>ready</article>');
});

test('离开后后台返回仅落缓存，回来直接呈现且继续同页poll', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const ui = setup([() => pending, { ...browsePage(['fast', 'slow']), pending: false }]);
  ui.run('scheduleComicBrowse()'); const first = ui.tick(); await ui.flush();
  ui.run('state.media="movie"; cancelComicSearch()');
  resolve(progressivePage(['fast'], 'poll')); await first;
  ui.run('state.media="comic"; scheduleComicBrowse()');
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>fast</article>');
  assert.equal(ui.calls.length, 1);
  await ui.tick();
  assert.match(ui.calls[1].url, /cursor=poll/);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>fast</article><article>slow</article>');
});

test('返回缓存列表无需重建相同卡片DOM，末页不会重新加载', async () => {
  const ui = setup([browsePage(['first'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  let writes = 0, html = ui.elements['comic-results'].innerHTML;
  Object.defineProperty(ui.elements['comic-results'], 'innerHTML', { get: () => html, set: value => { html = value; writes++; } });
  ui.run('cancelComicSearch(); scheduleComicBrowse()');
  assert.equal(writes, 0);
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.timers.size, 0);
});

test('缓存按源隔离且数量有界，源切回来不重复抓取', async () => {
  const ui = setup([browsePage(['a']), browsePage(['b'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  ui.run('comicSourceId="source-b"; scheduleComicBrowse()'); await ui.tick();
  ui.run('comicSourceId=""; scheduleComicBrowse()');
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>a</article>');
  assert.equal(ui.calls.length, 2);
  ui.run('for(let i=0;i<20;i++)comicBrowseEntry("source-"+i)');
  assert.equal(ui.run('comicBrowseCache.size'), 8);
});

test('频道选择记住漫画页来源与搜索条件，不总回到默认列表', () => {
  const ui = setup([]);
  ui.run('state.view="categories"; state.source="source-b"; state.q="作品"; rememberComicPage(); state.media="movie";');
  const restored = ui.run('comicChannelPage()');
  assert.equal(restored.media, 'comic');
  assert.equal(restored.source, 'source-b');
  assert.equal(restored.q, '作品');
  assert.match(app, /navigatePage\(key==='comic'\?comicChannelPage\(\)/);
});

test('推荐游标过期仍先展示缓存，再按需续载；缓存长期不用才淘汰', async () => {
  const ui = setup([browsePage(['first'], 'old'), browsePage(['first', 'fresh'])]);
  ui.run('scheduleComicBrowse()'); await ui.tick();
  ui.run('state.media="movie"; cancelComicSearch()');
  ui.advance(5*60*1000);
  ui.run('state.media="comic"; scheduleComicBrowse()');
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.elements['comic-results'].innerHTML, '<article>first</article>');
  await ui.intersect();
  assert.equal(new URL(ui.calls[1].url, 'http://localhost').searchParams.has('cursor'), false);
  assert.match(ui.elements['comic-results'].innerHTML, /fresh/);
  ui.run('cancelComicSearch()');ui.advance(31*60*1000);
  ui.run('scheduleComicBrowse()');
  assert.match(ui.elements['comic-results'].innerHTML, /comic-loading-card/);
});

const heroItems = [
  { id: 'hero-a', title: '作品甲', poster: 'assets/comic-a.webp', author: '作者甲', sourceName: '来源甲' },
  { id: 'hero-b', title: '作品乙', poster: 'assets/comic-b.webp' },
];

test('推荐和搜索均以24张同网格骨架铺满首批，固定频道横幅已移除', () => {
  const ui = setup([() => new Promise(() => {})]);
  ui.run('scheduleComicBrowse()');
  assert.equal((ui.elements['comic-results'].innerHTML.match(/class="comic-loading-card"/g) || []).length, 24);
  ui.run('state.q="搜索"; scheduleComicSearch()');
  assert.equal((ui.elements['comic-results'].innerHTML.match(/class="comic-loading-card"/g) || []).length, 24);
  const render = code.slice(code.indexOf('function renderComic(){'), code.indexOf('function loadComicSources(){'));
  assert.doesNotMatch(render, /media-hero-icon|lib\.tagline/);
  assert.match(render, /id="comic-hero"/);
});

test('漫画源列表异步返回只更新按钮，不重新初始化结果或推荐请求', async () => {
  const ui = setup([{ items: [{ id: 'source-a', name: '来源甲' }] }]);
  ui.run('scheduleComicBrowse()');
  const before = ui.elements['comic-results'].innerHTML;
  await ui.run('loadComicSources()');
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.elements['comic-results'].innerHTML, before);
  assert.match(ui.elements['comic-source-chips'].innerHTML, /source-a/);
  assert.equal(ui.timers.size, 1);
});

test('随机海报使用真实作品及名字，过滤默认图与不安全图片地址并转义', () => {
  const ui = setup([], { hero: true });
  ui.run(`paintComicHero(${JSON.stringify([
    { id: 'default', title: '默认', poster: 'assets/reading-cover.svg' },
    { id: 'unsafe', title: '危险', poster: 'javascript:alert(1)' },
    { ...heroItems[0], title: '<测试> & "标题"' },
  ])})`);
  const html = ui.elements['comic-hero'].innerHTML;
  assert.match(html, /data-movie="hero-a"/);
  assert.match(html, /src="\/assets\/comic-a\.webp"/);
  assert.match(html, /&lt;测试&gt; &amp; &quot;标题&quot;/);
  assert.doesNotMatch(html, /javascript:|reading-cover\.svg/);
  assert.equal(ui.elements['comic-hero-next'].disabled, true);
  assert.match(html, /id="comic-hero-next"[^>]*disabled/);
});

test('渐进结果和翻页不重建已选横幅，换一部才选择不同作品', () => {
  const ui = setup([], { hero: true });
  ui.run(`paintComicHero(${JSON.stringify(heroItems.slice(0, 1))})`);
  const host = ui.elements['comic-hero'];
  let html = host.innerHTML, writes = 0;
  Object.defineProperty(host, 'innerHTML', { get: () => html, set: value => { html = value; writes++; } });
  ui.run(`paintComicHero(${JSON.stringify(heroItems)})`);
  assert.equal(writes, 0);
  assert.equal(ui.elements['comic-hero-next'].disabled, false);
  ui.elements['comic-hero-next'].onclick();
  assert.equal(writes, 1);
  assert.match(host.innerHTML, /data-movie="hero-b"/);
});

test('横幅按来源与搜索词分别记忆，回到原视图不重新随机', () => {
  const ui = setup([], { hero: true });
  ui.run(`state.q=""; paintComicHero(${JSON.stringify(heroItems)})`);
  const first = ui.elements['comic-hero'].innerHTML;
  ui.run(`comicSourceId="source-b";paintComicHero(${JSON.stringify([{ ...heroItems[0], id: 'other' }])})`);
  assert.match(ui.elements['comic-hero'].innerHTML, /data-movie="other"/);
  ui.run(`comicSourceId="";state.q="词";paintComicHero(${JSON.stringify([{ ...heroItems[0], id: 'search' }])})`);
  assert.match(ui.elements['comic-hero'].innerHTML, /data-movie="search"/);
  ui.run(`state.q="";paintComicHero(${JSON.stringify(heroItems)})`);
  assert.equal(ui.elements['comic-hero'].innerHTML, first);
});

test('海报加载失败自动换到其他真实海报，均失败时稳定回退不无限请求', () => {
  const ui = setup([], { hero: true });
  ui.run(`paintComicHero(${JSON.stringify(heroItems)})`);
  ui.elements['comic-hero-poster'].onerror();
  assert.doesNotMatch(ui.elements['comic-hero'].innerHTML, /暂时没有/);
  ui.elements['comic-hero-poster'].onerror();
  assert.match(ui.elements['comic-hero'].innerHTML, /暂时没有可展示的海报/);
  assert.equal(ui.run('Array.from(comicHeroCache.values())[0].failed.size'), 2);
});

test('搜索结果可更新随机海报，旧关键词迟到响应不能污染横幅', async () => {
  let resolve;
  const ui = setup([() => new Promise(done => { resolve = done; }), { items: [heroItems[1]], pending: false }], { hero: true });
  ui.run('scheduleComicSearch()'); await ui.flush();
  ui.run('state.q="新词";scheduleComicSearch()');await ui.flush();
  const html = ui.elements['comic-hero'].innerHTML;
  assert.match(html, /作品乙/);
  resolve({ items: [heroItems[0]], pending: false });await ui.flush();
  assert.equal(ui.elements['comic-hero'].innerHTML, html);
});

test('海报加载前后结构尺寸稳定，空列表不会无休止显示加载', async () => {
  const ui = setup([{ ...browsePage([]), pending: false }], { hero: true });
  ui.run('scheduleComicBrowse()');
  assert.match(ui.elements['comic-hero'].className, /is-loading/);
  await ui.tick();
  assert.match(ui.elements['comic-hero'].className, /is-empty/);
  assert.equal(ui.elements['comic-hero'].attributes['aria-busy'], 'false');
  const css = await fs.readFile(new URL('../dist/media.css', import.meta.url), 'utf8');
  assert.match(css, /\.comic-result-grid \.movie-card,\.comic-result-grid \.comic-loading-card\{width:100%;min-width:0\}/);
  assert.match(css, /\.comic-result-grid \.poster-link,\.comic-loading-card>div\{width:100%;aspect-ratio:2\/3\}/);
  assert.match(css, /height:clamp\(280px,24vw,390px\)/);
});
