import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { pageURL } from '../frontend/page-router.js';

const app = await fs.readFile(new URL('../frontend/app.js', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('let comicSources=null'), app.indexOf('function render(){'));
const works = (prefix, count = 24) => Array.from({ length: count }, (_, i) => ({ id: prefix + i }));
function setup(handler, {getUser = () => null, getLibrary = async () => ({items:[]}), randomHandler = async () => ({items:[],hasMore:false})} = {}) {
  let mutations = 0;
  class Element {
    constructor(tag = 'div', attributes = {}) { this.tag = tag; this.attributes = attributes; this.children = []; this.hidden = Object.hasOwn(attributes, 'hidden'); this.scrollLeft = 0; this.textContent = ''; }
    get className() { return this.attributes.class || ''; }
    set className(value) { this.setAttribute('class', value); }
    get dataset() { return Object.fromEntries(Object.entries(this.attributes).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value])); }
    setAttribute(key, value) { mutations++; this.attributes[key] = String(value); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    get innerHTML() { return this.children.map(child => typeof child === 'string' ? child : `<${child.tag}${Object.entries(child.attributes).map(([key, value]) => ` ${key}="${value}"`).join('')}>${child.innerHTML}</${child.tag}>`).join(''); }
    set innerHTML(html) { mutations++; this.children = []; this.appendHTML(html); }
    insertAdjacentHTML(position, html) { assert.equal(position, 'beforeend'); mutations++; this.appendHTML(html); }
    appendHTML(html) {
      const stack = [this];
      for (const token of html.match(/<[^>]+>|[^<]+/g) || []) {
        if (token.startsWith('</')) { stack.pop(); continue; }
        const match = token.match(/^<([\w-]+)([^>]*)>/);
        if (!match) { stack.at(-1).children.push(token); continue; }
        const attrs = Object.fromEntries(Array.from(match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g), item => [item[1], item[2] || '']));
        const child = new Element(match[1], attrs); stack.at(-1).children.push(child);
        if (!['img', 'input', 'br'].includes(child.tag)) stack.push(child);
      }
    }
    querySelectorAll(selector) {
      const matches = child => selector.startsWith('.') ? child.className.split(' ').includes(selector.slice(1)) : selector.startsWith('[') ? Object.hasOwn(child.attributes, selector.slice(1, -1)) : child.tag === selector;
      return this.children.flatMap(child => typeof child === 'string' ? [] : [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const elements = Object.fromEntries(['comic-results', 'comic-result-title', 'comic-search-note', 'comic-browse-sentinel', 'comic-browse-message', 'comic-browse-more', 'comic-home-retry'].map(id => [id, new Element()]));
  const randomHost=elements['comic-random']=new Element();
  randomHost.innerHTML='<div class="poster-row"></div><div data-comic-random-status></div><button data-comic-random-next></button>';
  const calls = [], randomCalls = [], timers = new Map(), observers = []; let timerId = 0;
  const state = { media: 'comic', view: 'discover', q: '', genre: '', source: '' };
  const context = vm.createContext({
    state, filtersOpen: false, AbortController, AbortSignal, URLSearchParams, pageURL, getUser, readingUI:{getLibrary},
    $: id => elements[id], document: { activeElement: null },
    escapeHTML: value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    movieCard: work => `<article>${work.id}</article>`, localAsset: value => value, detailURL: work => '/comic/' + work.id,
    window: { scrollY: 0, scrollTo() {} },
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      disconnect() {} observe() {}
    },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; }, clearTimeout: id => timers.delete(id),
    request: async (url, options) => {
      if(url.startsWith('/api/comic/random')) {randomCalls.push({url,options});return randomHandler(url,options);}
      if(url.startsWith('/api/comic/browse?')&&!new URL(url,'http://localhost').searchParams.has('genre')&&state.view==='discover') {randomCalls.push({url,options});return randomHandler(url,options);}
      calls.push({ url, options }); return handler(url, options);
    },
  });
  vm.runInContext(code, context);
  const run = text => vm.runInContext(text, context);
  const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
  const tick = async () => { const [id, fn] = timers.entries().next().value; timers.delete(id); await fn(); await flush(); };
  return { run, flush, tick, state, calls, randomCalls, timers, elements, observers, get mutations() { return mutations; } };
}
function motionSetup({count=10,visible=400,reduced=false}={}){
  class Target {
    constructor(){this.listeners=new Map();this.style={};this.children=[];this.scrollLeft=0;this.clientWidth=visible;this.scrollWidth=count*120;this.attributes={};this.classes=new Set();this.classList={add:name=>this.classes.add(name),remove:name=>this.classes.delete(name)};}
    addEventListener(type,fn){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(fn);}
    removeEventListener(type,fn){this.listeners.get(type)?.delete(fn);}
    emit(type,event={}){for(const fn of [...(this.listeners.get(type)||[])])fn(event);}
    getBoundingClientRect(){return {width:100};}
    setAttribute(key,value){this.attributes[key]=value;}
    contains(target){return target===this||this.children.includes(target);}
  }
  const row=new Target(),button=new Target(),host={querySelector:()=>button},window=new Target(),document=new Target(),media=new Target();
  row.children=Array.from({length:count},()=>new Target());media.matches=reduced;window.matchMedia=()=>media;
  const frames=new Map(),observers=[];let id=0,reads=0;
  const context=vm.createContext({window,document,requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:id=>frames.delete(id),getComputedStyle:()=>{reads++;return {columnGap:'20',paddingLeft:'0',paddingRight:'0'};},ResizeObserver:class{constructor(fn){this.callback=fn;this.disconnected=false;observers.push(this);}observe(){}disconnect(){this.disconnected=true;}}});
  vm.runInContext('let comicRandomMotion=null;'+app.slice(app.indexOf('function initComicRandomMotion('),app.indexOf('function paintComicRandom(')),context);
  context.host=host;context.row=row;
  const run=code=>vm.runInContext(code,context),start=()=>run('initComicRandomMotion(host,row)');
  const step=time=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn(time));};
  return {row,button,host,window,document,media,frames,observers,run,start,step,get reads(){return reads;},get listenerCount(){return [row,window,document,media].reduce((sum,target)=>sum+[...target.listeners.values()].reduce((n,set)=>n+set.size,0),0);}};
}
test('影视漫画横向货架按实际内容估高，不继承屏外卡片380px占位且不改虚拟网格', async () => {
  const cinema = await fs.readFile(new URL('../frontend/cinema.css', import.meta.url), 'utf8');
  const catalog = await fs.readFile(new URL('../frontend/catalog.css', import.meta.url), 'utf8');
  const html = await fs.readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  assert.match(cinema, /\.poster-row \.movie-card\{[^}]*content-visibility:visible;contain-intrinsic-size:none\}/);
  assert.match(cinema, /\.poster-row\{align-items:flex-start\}/);
  assert.match(cinema, /\.home-shelves \.shelf-section\{content-visibility:visible;contain-intrinsic-size:none\}/);
  assert.doesNotMatch(cinema, /\.poster-row(?: \.movie-card)?\{[^}]*(?:min-height|height):/);
  assert.match(cinema, /\.poster-row \.poster-link\{[^}]*aspect-ratio:2\/3/);
  assert.match(cinema, /\.poster-row \.movie-card:not\(\.reading-card\) \.movie-meta>span\{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
  assert.match(catalog, /\.virtual-grid \.movie-card\{animation:none;height:100%;min-width:0;content-visibility:visible;contain-intrinsic-size:none\}/);
  assert.ok(html.includes('/cinema.css?v=20261031nomusic'));
  /* media.css 只断言带版本号：具体值每次改样式都会变，写死等于每次都要改测试。 */
  assert.match(html, /\/media\.css\?v=[\w.-]+/);
  /* 版本号只断言「index.html 与 app.js 内部 import 一致」，不再写死某个值：
     否则每次升版本都要同步改测试，容易漏改。 */
  const assetVersion = (html.match(/\/app\.js\?v=([\w.-]+)/) || [])[1];
  assert.ok(assetVersion, 'index.html 的 app.js 必须带 ?v= 版本号');
  assert.match(app, new RegExp('reading\\.js\\?v=' + assetVersion.replace(/\./g, '\\.')));
});

const categories = count => Array.from({ length: count }, (_, i) => ({ id: '题材' + i, name: '题材' + i, sources: ['a'] }));

test('漫画首页顶部普通随机货架，无hero及巨大留白规则，个人货架在题材前且胶囊隐藏', async () => {
  const html = await fs.readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../frontend/media.css', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /comic-spotlight|comic-hero/);
  assert.doesNotMatch(css, /comic-featured|comic-spotlight|body\.comic-home main\{padding-top:0/);
  assert.match(css, /body\.media-page main\{padding-top:calc\(var\(--site-header-height\) \+ 34px\)/);
  const cinema=await fs.readFile(new URL('../frontend/cinema.css',import.meta.url),'utf8');
  assert.match(cinema,/\.poster-row\{display:flex;[^}]*overflow-x:auto/);
  const render = app.slice(app.indexOf('function renderComic(){'), app.indexOf('function loadComicSources(){'));
  assert.match(render, /\$\('reading-navigation'\)\.hidden=true/);
  assert.match(render, /classList.remove\('cinema-home'\)/);
  assert.ok(render.indexOf('id="comic-random"') < render.indexOf('id="comic-personal"'));
  assert.ok(render.indexOf('id="comic-personal"') < render.indexOf('id="comic-result-title"'));
  assert.doesNotMatch(render, /<section id="comic-hero"/);
  assert.match(app, /hidden=media==='comic'\|\|!MEDIA_READ_KEYS.includes\(media\)/);
});

test('漫画顶部按header留安全间距，手机至少88px加22px，动画仅transform',async()=>{
 const css=await fs.readFile(new URL('../frontend/media.css',import.meta.url),'utf8');
 assert.match(css,/body\.media-page\.comic-home main\{padding-top:calc\(var\(--site-header-height,78px\) \+ 34px \+ env\(safe-area-inset-top,0px\)\)/);
 assert.match(css,/max\(88px,var\(--site-header-height,88px\)\) \+ 22px \+ env\(safe-area-inset-top,0px\)/);
 assert.match(css,/@media\(prefers-reduced-motion:reduce\).*#comic-random \.poster-row\{overflow-x:auto/);
 assert.doesNotMatch(app.slice(app.indexOf('function initComicRandomMotion('),app.indexOf('function paintComicRandom(')),/cloneNode|innerHTML|setInterval/);
});

test('十部原卡片无复制无缝左移，帧内不读布局，重复初始化只有一个动画',()=>{
 const ui=motionSetup();ui.start();const cards=[...ui.row.children];assert.equal(ui.frames.size,1);
 ui.step(0);const initial=cards.map(card=>card.style.transform),reads=ui.reads;
 let wraps=0;
 const x=(card,index)=>index*120+Number(card.style.transform.match(/translate3d\(([-.\d]+)px/)[1]);
 let previous=cards.map(x);
 for(let i=1;i<=700;i++){
  ui.step(i*64);const current=cards.map(x);
  current.forEach((value,index)=>{if(value-previous[index]>1000){wraps++;assert.ok(previous[index]+100<=0);assert.ok(value>=400);}});
  previous=current;
 }
 assert.ok(wraps>=10);
 assert.equal(ui.reads,reads);assert.equal(ui.row.children.length,10);assert.deepEqual(ui.row.children,cards);
 assert.notDeepEqual(cards.map(card=>card.style.transform),initial);
 const listeners=ui.listenerCount;ui.start();assert.equal(ui.frames.size,1);assert.equal(ui.observers.length,1);assert.equal(ui.listenerCount,listeners);
 ui.button.onclick();assert.equal(ui.frames.size,0);assert.equal(ui.button.textContent,'继续');
 ui.button.onclick();assert.equal(ui.frames.size,1);
 ui.run('comicRandomMotion.destroy()');assert.equal(ui.frames.size,0);assert.equal(ui.listenerCount,0);assert.ok(ui.observers[0].disconnected);
 assert.ok(cards.every(card=>card.style.transform===''));
});

test('悬停焦点触摸拖动和后台暂停，恢复不换卡片，pagehide清理',()=>{
 const ui=motionSetup();ui.start();ui.step(0);ui.step(64);const cards=[...ui.row.children];
 ui.row.emit('pointerenter',{pointerType:'mouse'});assert.equal(ui.frames.size,0);
 ui.row.emit('pointerleave');assert.equal(ui.frames.size,1);
 ui.row.emit('focusin');assert.equal(ui.frames.size,0);
 ui.row.emit('focusout',{relatedTarget:null});assert.equal(ui.frames.size,1);
 ui.row.emit('pointerdown',{pointerId:1,clientX:200,clientY:100});assert.equal(ui.frames.size,0);
 const before=cards[0].style.transform;
 ui.window.emit('pointermove',{pointerId:1,clientX:140,clientY:102});assert.notEqual(cards[0].style.transform,before);
 ui.window.emit('pointerup');assert.equal(ui.frames.size,1);
 let prevented=false;ui.row.emit('click',{detail:1,preventDefault(){prevented=true;},stopImmediatePropagation(){}});assert.ok(prevented);
 ui.document.hidden=true;ui.document.emit('visibilitychange');assert.equal(ui.frames.size,0);
 ui.document.hidden=false;ui.document.emit('visibilitychange');assert.equal(ui.frames.size,1);
 assert.deepEqual(ui.row.children,cards);
 ui.window.emit('pagehide');assert.equal(ui.frames.size,0);assert.equal(ui.listenerCount,0);
});

test('减少动态效果与短货架默认静止，偏好变化及换批销毁不泄漏',()=>{
 const ui=motionSetup({reduced:true});ui.start();assert.equal(ui.frames.size,0);assert.ok(ui.button.disabled);
 assert.ok(ui.row.children.every(card=>!card.style.transform));assert.ok(!ui.row.classes.has('is-moving'));
 ui.row.scrollLeft=120;ui.media.matches=false;ui.media.emit('change');assert.equal(ui.frames.size,1);
 ui.media.matches=true;ui.media.emit('change');assert.equal(ui.frames.size,0);assert.ok(!ui.row.classes.has('is-moving'));
 ui.run('comicRandomMotion.destroy()');ui.start();assert.equal(ui.listenerCount,15);assert.ok(ui.observers[0].disconnected);
 ui.run('comicRandomMotion.destroy()');assert.equal(ui.listenerCount,0);
 const short=motionSetup({count:3,visible:600});short.start();assert.equal(short.frames.size,0);assert.equal(short.button.textContent,'无需滚动');
 assert.match(app,/comicRandomMotion\?\.destroy\(\);row.innerHTML=html/);
 assert.match(app,/function cancelComicSearch\(\)\{\s*comicRandomMotion\?\.destroy\(\)/);
});

test('个人历史收藏使用独立真实数据请求，错误不阻塞题材，稳定响应不重建卡片', async () => {
  let fail = true;
  const calls = [];
  const ui = setup(async () => ({items:[]}), {getUser:()=>({id:'a'}), getLibrary:async (kind, options) => {
    calls.push({kind,...options});
    if (options.favorite && fail) throw new Error('收藏断线');
    return {items:[{id:options.favorite?'favorite':'history',channel:'comic'},{id:'novel',channel:'novel'}]};
  }});
  const host=ui.elements['comic-personal']=new ui.elements['comic-results'].constructor();
  ui.run('loadComicPersonal()');await ui.flush();
  assert.deepEqual(calls,[{kind:'comic',favorite:false},{kind:'comic',favorite:true}]);
  assert.match(host.innerHTML,/history/);assert.doesNotMatch(host.innerHTML,/<article>novel/);
  assert.match(host.innerHTML,/收藏断线/);assert.match(host.innerHTML,/\/comic\/history/);assert.match(host.innerHTML,/\/comic\/favorites/);
  const row=host.querySelector('.poster-row'),card=row.querySelector('article');row.scrollLeft=94;
  fail=false;host.querySelector('[data-personal-retry]').onclick();await ui.flush();
  assert.equal(calls.length,3);assert.match(host.innerHTML,/<article>favorite/);
  ui.run('refreshComicPersonal()');await ui.flush();
  assert.equal(host.querySelector('.poster-row'),row);assert.equal(row.querySelector('article'),card);assert.equal(row.scrollLeft,94);
});

test('个人货架账号切换清除旧数据，旧账号晚响应不会写入新货架', async () => {
  let user={id:'a'}, release;
  const old=new Promise(resolve=>{release=resolve;});
  const ui=setup(async()=>({items:[]}),{getUser:()=>user,getLibrary:async()=>user.id==='a'?old:{items:[{id:'new-account',channel:'comic'}]}});
  const host=ui.elements['comic-personal']=new ui.elements['comic-results'].constructor();
  ui.run('loadComicPersonal()');user={id:'b'};ui.run('loadComicPersonal()');await ui.flush();
  release({items:[{id:'old-account',channel:'comic'}]});await ui.flush();
  assert.match(host.innerHTML,/new-account/);assert.doesNotMatch(host.innerHTML,/old-account/);
});

test('访客个人货架提供本地保存与登录提示，不伪造推荐作为记录', async()=>{
  const ui=setup(async()=>({items:[]}));const host=ui.elements['comic-personal']=new ui.elements['comic-results'].constructor();
  ui.run('loadComicPersonal()');await ui.flush();
  assert.match(host.innerHTML,/当前为访客/);assert.match(host.innerHTML,/登录后/);assert.doesNotMatch(host.innerHTML,/<article>/);
});

test('首页题材货架只读数据库快照，按快照顺序渲染且不再逐题材实时抓取', async () => {
  const ui = setup(async url => {
    if (url === '/api/comic/shelves') return { shelves: [{ genre: '冒险', name: '冒险', count: 12 }, { genre: '恋爱', name: '恋爱', count: 12 }] };
    const genre = new URL(url, 'http://localhost').searchParams.get('genre');
    return { genre, name: genre, items: works(genre, 12) };
  });
  ui.run('scheduleComicHome()'); await ui.flush();
  const box = ui.elements['comic-results'], sections = box.querySelectorAll('.shelf-section');
  assert.equal(sections.length, 2);
  assert.match(sections[0].innerHTML, /<h2>冒险<\/h2>/);
  assert.match(sections[1].innerHTML, /<h2>恋爱<\/h2>/);
  assert.deepEqual(sections[0].querySelectorAll('article').map(card => card.innerHTML), works('冒险', 12).map(work => work.id));
  assert.equal(sections[0].hidden, false);
  assert.equal(box.hidden, false);
  assert.doesNotMatch(box.innerHTML, /正在挑选|正在加载/);
  assert.equal(ui.calls[0].url, '/api/comic/shelves');
  assert.ok(ui.calls.slice(1).every(call => call.url.startsWith('/api/comic/shelves?genre=')));
  assert.equal(ui.calls.filter(call => call.url.includes('/api/comic/browse')).length, 0);
  assert.equal(ui.calls.filter(call => call.url.includes('/api/comic/categories')).length, 0);
});

test('重复进入首页命中当天快照缓存，不重复请求也不重建货架节点', async () => {
  const ui = setup(async url => url === '/api/comic/shelves'
    ? { shelves: [{ genre: '冒险', name: '冒险', count: 12 }] }
    : { items: works('stable', 12) });
  ui.run('scheduleComicHome()'); await ui.flush();
  const box = ui.elements['comic-results'], section = box.querySelector('.shelf-section'), row = section.querySelector('.poster-row'), cards = row.querySelectorAll('article');
  const count = ui.calls.length;
  ui.run('scheduleComicHome()'); await ui.flush();
  assert.equal(ui.calls.length, count);
  assert.equal(box.querySelector('.shelf-section'), section);
  assert.equal(section.querySelector('.poster-row'), row);
  assert.deepEqual(row.querySelectorAll('article'), cards);
});

test('货架索引失败时给出重试，恢复后渲染数据库内容', async () => {
  let fail = true;
  const ui = setup(async url => {
    if (url === '/api/comic/shelves') {
      if (fail) throw new Error('货架读取失败');
      return { shelves: [{ genre: '冒险', name: '冒险', count: 12 }] };
    }
    return { items: works('retry', 12) };
  });
  ui.run('scheduleComicHome()'); await ui.flush();
  const box = ui.elements['comic-results'];
  assert.match(box.innerHTML, /货架读取失败/);
  assert.match(box.innerHTML, /重试加载/);
  fail = false;
  box.querySelector('[data-comic-home-retry]').onclick(); await ui.flush();
  assert.equal(box.querySelectorAll('.shelf-section').length, 1);
  assert.match(box.innerHTML, /<article>retry0/);
  assert.doesNotMatch(box.innerHTML, /货架读取失败/);
});

test('选源时索引按源过滤，空货架隐藏且查看全部保留源参数', async () => {
  const ui = setup(async url => {
    if (url.startsWith('/api/comic/shelves?source=')) return { shelves: [{ genre: '冒险', name: '冒险', count: 12 }, { genre: '恋爱', name: '恋爱', count: 12 }] };
    if (url.startsWith('/api/comic/shelves?genre=')) {
      const genre = new URL(url, 'http://localhost').searchParams.get('genre');
      return { genre, name: genre, items: genre === '冒险' ? works('src', 12) : [] };
    }
    return { shelves: [] };
  });
  ui.run('comicSourceId="a";state.source="a";scheduleComicHome()'); await ui.flush();
  assert.equal(ui.calls.filter(call => call.url === '/api/comic/shelves?source=a').length, 1);
  const box = ui.elements['comic-results'], sections = box.querySelectorAll('.shelf-section');
  assert.equal(sections.length, 2);
  assert.equal(sections[0].hidden, false);
  assert.equal(sections[1].hidden, true);
  assert.match(box.innerHTML, /genre=.*&amp;source=a/);
  assert.doesNotMatch(box.innerHTML, /pageSize|cursor=/);
});

test('单个货架读取失败不影响其他货架，重试后补上内容', async () => {
  let fail = true;
  const ui = setup(async url => {
    if (url === '/api/comic/shelves') return { shelves: [{ genre: '冒险', name: '冒险', count: 12 }, { genre: '恋爱', name: '恋爱', count: 12 }] };
    const genre = new URL(url, 'http://localhost').searchParams.get('genre');
    if (genre === '恋爱' && fail) throw new Error('源超时');
    return { genre, name: genre, items: works(genre, 12) };
  });
  ui.run('scheduleComicHome()'); await ui.flush();
  const box = ui.elements['comic-results'], sections = box.querySelectorAll('.shelf-section');
  assert.equal(sections[0].hidden, false);
  assert.equal(sections[0].querySelectorAll('article').length, 12);
  assert.equal(sections[1].hidden, true);
  assert.match(sections[1].innerHTML, /源超时/);
  fail = false;
  sections[1].querySelector('[data-shelf-retry]').onclick(); await ui.flush();
  assert.equal(sections[1].hidden, false);
  assert.equal(sections[1].querySelectorAll('article').length, 12);
});

test('切页取消货架请求，迟到响应不写首页缓存', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const ui = setup(async url => url === '/api/comic/shelves' ? { shelves: [{ genre: '冒险', name: '冒险', count: 12 }] } : pending);
  ui.run('scheduleComicHome()'); await ui.flush();
  assert.equal(ui.calls.length, 2);
  ui.run('state.view="categories"; cancelComicSearch()');
  assert.ok(ui.calls.slice(1).every(call => call.options.signal.aborted));
  ui.elements['comic-results'].innerHTML = '完整列表';
  release({ items: works('old', 12) }); await ui.flush();
  assert.equal(ui.elements['comic-results'].innerHTML, '完整列表');
  assert.equal(ui.run('comicHomeCache.get("").shelves[0].items.length'), 0);
});

test('没有已发布货架时提示准备中，不显示空白或旧文案', async () => {
  const ui = setup(async () => ({ shelves: [] }));
  ui.run('scheduleComicHome()'); await ui.flush();
  const box = ui.elements['comic-results'];
  assert.equal(box.hidden, false);
  assert.match(box.innerHTML, /题材货架正在准备中/);
  assert.doesNotMatch(box.innerHTML, /shelf-section|查看全部/);
  assert.equal(ui.timers.size, 0);
});

test('选了源后漫画首页不再渲染历史记录与收藏货架', () => {
  assert.match(app, /\$\{home&&!comicSourceId\?'<div id="comic-personal"><\/div>':''\}/);
  assert.match(app, /if\(home&&!comicSourceId\)loadComicPersonal\(\)/);
  assert.match(app, /if\(state\.media==='comic'&&isComicHome\(\)&&!comicSourceId\)loadComicPersonal\(\)/);
  assert.match(app, /if\(!host\|\|state\.media!=='comic'\|\|!isComicHome\(\)\|\|comicSourceId\)return/);
});

test('全部漫画使用原24部分页，首页样本不进入完整缓存；view参与面板键', async () => {
  const ui = setup(async url => {
    if (url === '/api/comic/categories') return { items: categories(1) };
    const params = new URL(url, 'http://localhost').searchParams;
    return { items: works(params.has('cursor') ? 'second' : 'first'), hasMore: !params.has('cursor'), nextCursor: params.has('cursor') ? null : 'second-page' };
  });
  ui.run('scheduleComicHome()'); await ui.flush();
  ui.state.view = 'categories'; ui.run('scheduleComicBrowse()'); await ui.tick();
  assert.equal(ui.elements['comic-result-title'].textContent, '全部漫画');
  assert.equal((ui.elements['comic-results'].innerHTML.match(/<article>/g) || []).length, 24);
  ui.observers.at(-1).callback([{ isIntersecting: true }]); await ui.flush();
  assert.equal((ui.elements['comic-results'].innerHTML.match(/<article>/g) || []).length, 48);
  assert.match(ui.calls.at(-1).url, /cursor=second-page/);
  assert.match(app, /const panelKey=JSON.stringify\(\[state.view,comicSourceId/);
  assert.match(app, /else if\(isComicHome\(\)\)scheduleComicHome\(\);else scheduleComicBrowse\(\)/);
  ui.state.view = 'home'; assert.equal(ui.run('isComicHome()'), true);
  ui.state.genre = '题材'; assert.equal(ui.run('isComicHome()'), false);
});

test('历史/收藏卡片自带章节信息，作品快照丢失时仍能看出是哪部作品', async () => {
  const reading = await fs.readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../frontend/reading.css', import.meta.url), 'utf8');
  const routes = await fs.readFile(new URL('../backend/lib/reading-routes.mjs', import.meta.url), 'utf8');
  /* 卡片补一行「第 N 话 · 章节名」和来源失效标签 */
  assert.match(reading, /reading-chapter-line/);
  assert.match(reading, /reading-stale-badge/);
  assert.match(css, /\.reading-chapter-line\{/);
  assert.match(css, /\.reading-stale-badge\{/);
  /* 历史查询用 LEFT JOIN：快照丢了记录也不能整条消失 */
  assert.match(routes, /LEFT JOIN reading_virtual_works/);
  assert.match(routes, /st\.work_title/);
  /* 写入状态时同步存作品标题、来源、频道 */
  assert.match(routes, /work_snapshot|workSnapshotOf/);
});

test('换源改成浮窗：自动按书名搜索，两个阅读器都有入口', async () => {
  const reading = await fs.readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
  const html = await fs.readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  /* 浮窗结构：标题 + 提示 + 列表 */
  /* 浮窗必须是 dialog：详情本身是 showModal 的 dialog，普通 div 压不过它 */
  assert.match(html, /<dialog id="source-picker" class="source-picker"/);
  assert.match(html, /id="source-picker-hint"/);
  assert.match(html, /id="source-picker-list"/);
  /* 两个阅读器的底栏入口都指向浮窗 */
  assert.match(html, /id="reader-tool-source"[\s\S]{0,80}换源/);
  assert.match(reading, /id="detail-tool-source"[\s\S]{0,80}换源/);
  /* 打开即按书名搜索：POST /sources/search，q 取当前作品标题 */
  assert.match(reading, /async function openSourcePicker\(mode = 'detail'\)/);
  assert.match(reading, /'\/sources\/search', \{ method: 'POST', body: \{ q: work\.title \} \}/);
  assert.match(reading, /data-picker-entry/);
});

test('续读落点的图立即加载，后续章节预取清单与图片', async () => {
  const reading = await fs.readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
  /* 续读落点 ±2 页改 eager，落点最高优先级（内嵌 + 全屏两处） */
  assert.match(reading, /img\.loading = 'eager'; if \(i === index\) img\.fetchPriority = 'high';/);
  assert.match(reading, /img\.loading = 'eager'; if \(i === current\.restoreAnchor\.page\) img\.fetchPriority = 'high';/);
  /* 下一话预取内容清单时顺带预热图片 */
  assert.match(reading, /function preloadChapterImages\(pages, count = 3\)/);
  assert.match(reading, /fetchChapterContent\(next\)\.then\(response => preloadChapterImages\(response\?\.content\?\.pages, 3\)\)/);
  /* 全屏阅读器统一走 readerFetchContent（小说正文与漫画图片共用同一份缓存/预取） */
  assert.match(reading, /readerFetchContent\(next\)\.then\(response => preloadChapterImages\(response\?\.content\?\.pages, 2\)\)/);
});

test('目录抽屉用图钉固定：未固定随底栏收起（大小屏一致），固定后保持', async () => {
  const reading = await fs.readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../frontend/reading.css', import.meta.url), 'utf8');
  const html = await fs.readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  /* 两个目录头部的按钮都是图钉 */
  assert.match(reading, /id="detail-directory-close"[\s\S]{0,120}push_pin/);
  assert.match(html, /id="reader-directory-close"[\s\S]{0,120}push_pin/);
  /* 收底栏时：未固定才收目录（大小屏一致） */
  assert.match(reading, /!visible && !detail\?\.directoryPinned\) document\.getElementById\('detail-directory'\)\.hidden = true/);
  assert.match(reading, /!visible && !reader\?\.directoryPinned\) document\.getElementById\('reader-directory'\)\.hidden = true/);
  /* 图钉切换与样式 */
  assert.match(reading, /function syncPinButtons\(/);
  assert.match(css, /\.reader-directory-close\.is-pinned/);
  assert.doesNotMatch(reading, /compactViewport/);
});
