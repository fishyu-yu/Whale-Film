import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const reading = await fs.readFile(new URL('../frontend/reading.js', import.meta.url), 'utf8');
const app = await fs.readFile(new URL('../frontend/app.js', import.meta.url), 'utf8');
test('saved visits refresh personal lists without interrupting another channel or catalog', () => {
  const source=app.slice(app.indexOf('function refreshPersonalHistory('),app.indexOf('function watchedMap('));
  const context=vm.createContext({routeReady:true,state:{media:'comic',view:'history'},calls:0,isComicHome:()=>false});
  vm.runInContext('function render(){calls++;}\n'+source,context);
  context.refreshPersonalHistory('comic');assert.equal(context.calls,1);
  context.state.view='favorites';context.refreshPersonalHistory('comic');assert.equal(context.calls,2);
  context.state.view='discover';context.refreshPersonalHistory('comic');assert.equal(context.calls,3);
  context.state.view='categories';context.refreshPersonalHistory('comic');assert.equal(context.calls,3);
  context.state.view='history';context.refreshPersonalHistory('movie');assert.equal(context.calls,3);
  context.routeReady=false;context.refreshPersonalHistory('comic');assert.equal(context.calls,3);
});
test('quiet film visits and reading callbacks trigger personal list refresh after save', () => {
  assert.match(app,/if\(quiet\)refreshPersonalHistory\('movie'\)/);
  assert.match(app,/onStateChange:work=>\{[^\n]+if\(work\)refreshPersonalHistory\(work.channel\)/);
  assert.ok(app.indexOf('await loadHistoryCards();',app.indexOf('function changeHistory(')) < app.indexOf("if(quiet)refreshPersonalHistory('movie')"));
});
function setup({user = null, records = {}, request = async () => ({items:[]})} = {}) {
  const storage = new Map([['yingji.reading.v1.' + (user?.id || 'guest'), JSON.stringify(records)]]);
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {value:'', style:{setProperty(){}}, dataset:{}, addEventListener(){}, classList:{toggle(){}}, querySelector(){return null;}});
    return elements.get(id);
  };
  const context = vm.createContext({Intl, Date, Map, Set, Number, String, Object, Array, JSON, URLSearchParams,
    localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},
    document:{getElementById:element,addEventListener(){}}, window:{addEventListener(){}},
    location:{href:'http://localhost/comic/history'}, detailURL:work=>'/comic/detail/'+work.id,
    readPageRoute:()=>({state:{}}), localAsset:value=>value,
  });
  const source = reading.replace(/^import .*;$/m, '').replaceAll('export function ', 'function ');
  vm.runInContext(source + '\nthis.initReading = initReading;', context);
  return {ui:context.initReading({request,getUser:()=>user,toast(){}}), storage, setUser:value=>{user=value;}};
}
const work = {id:'vw-test',title:'测试作品',channel:'comic',genres:[],countries:[]};
test('guest browsing-only history is listed and card escapes title', async () => {
  const {ui} = setup({records:{[work.id]:{work:{...work,title:'<script>作品</script>'},state:{historyAt:100,updatedAt:100}}}});
  const {items} = await ui.getLibrary('comic');
  assert.equal(items.length,1);
  const card = ui.card(items[0],0,true);
  /* 只浏览未阅读：不显示进度条，也不再出现「浏览过作品 · 时间」与移除按钮。 */
  assert.doesNotMatch(card,/浏览过作品/);
  assert.doesNotMatch(card,/reading-progress|data-reading-remove/);
  assert.doesNotMatch(card,/<script>/);
});

test('历史卡片在海报底部显示章节进度条与章数标签', async () => {
  const {ui} = setup();
  const card = ui.card({...work, readingState:{chapterId:'c3', chapterTitle:'第3话', chapterIndex:2, chapterTotal:20, historyAt:100, updatedAt:100}}, 0, true);
  assert.match(card,/class="reading-progress"/);
  assert.match(card,/已看 3 \/ 20 章/);
  assert.match(card,/style="width:15%"/);
  assert.doesNotMatch(card,/data-reading-remove|浏览过作品|movie-time/);
  /* 没有总章数时只显示已看章数，进度条铺满为指示条。 */
  const partial = ui.card({...work, readingState:{chapterId:'c5', chapterIndex:4, historyAt:100, updatedAt:100}}, 0, true);
  assert.match(partial,/已看 5 章/);
  assert.match(partial,/style="width:100%"/);
  const css = await fs.readFile(new URL('../frontend/reading.css', import.meta.url), 'utf8');
  /* 2026-11-01：进度条改成贴海报底边的一条细彩条（用户给的参考样式），不再带文字标签。 */
  assert.match(css,/\.reading-progress\{position:absolute;left:0;right:0;bottom:0;height:4px/);
  assert.match(css,/\.reading-progress-fill\{display:block;height:100%/);
  /* 收藏卡（showHistory=false）同样显示进度条。 */
  const favorite = ui.card({...work, readingState:{chapterId:'c3', chapterIndex:2, chapterTotal:20, historyAt:100, updatedAt:100}}, 0, false);
  assert.match(favorite,/class="reading-progress"/);
  assert.match(favorite,/已看 3 \/ 20 章/);
});
test('阅读卡片不再显示作者与频道 meta 行（2026-10-31 用户要求去掉）', async () => {
  const {ui} = setup();
  const author = '很长的作者与摘要'.repeat(30) + '<script>';
  const card = ui.card({...work, author});
  assert.doesNotMatch(card, /movie-meta|comic-card-meta|很长的作者/);
  assert.doesNotMatch(card, /<script>/);
  assert.doesNotMatch(ui.card({...work, channel:'novel', author}), /movie-meta/);
  const css = await fs.readFile(new URL('../frontend/media.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /comic-card-meta/);
});

test('clearing guest history retains favorites but removes reading position', async () => {
  const {ui,storage} = setup({records:{[work.id]:{work,state:{favorite:true,chapterId:'chapter',historyAt:100,position:.8}},other:{work:{...work,id:'other'},state:{historyAt:100}}}});
  await ui.clearHistory('comic');
  assert.equal((await ui.getLibrary('comic')).items.length,0);
  assert.equal((await ui.getLibrary('comic',{favorite:true})).items.length,1);
  const saved=JSON.parse(storage.get('yingji.reading.v1.guest'));
  assert.equal(saved[work.id].state.chapterId,null);
  assert.equal(saved[work.id].state.position,0);
  assert.equal(saved.other,undefined);
});
test('signed-in history reads server truth, not stale local cache', async () => {
  const calls=[];
  const {ui} = setup({user:{id:'account-a'},records:{old:{work,state:{chapterId:'stale'}}},request:async(url,options)=>{calls.push({url,options});return {items:[]};}});
  assert.equal((await ui.getLibrary('comic')).items.length,0);
  await ui.clearHistory('comic',work.id);
  assert.equal(calls[1].url,'/api/reading/works/vw-test/history');
  assert.equal(calls[1].options.method,'DELETE');
});
test('账号切换后晚到书架响应不写入新账号镜像，访客不读取旧账号状态', async () => {
  let release;
  const {ui,storage,setUser}=setup({user:{id:'a'},request:()=>new Promise(resolve=>{release=resolve;})});
  const pending=ui.getLibrary('comic');setUser({id:'b'});
  release({items:[{...work,readingState:{favorite:true,historyAt:100}}]});
  assert.equal((await pending).items.length,0);
  assert.equal(storage.has('yingji.reading.v1.b'),false);
  setUser(null);assert.equal((await ui.getLibrary('comic')).items.length,0);
  assert.equal(ui.getState(work.id),null);
});

test('影视各视图隐藏胶囊，漫画保持隐藏、小说保持显示', () => {
  const movie = app.slice(app.indexOf('function render(){'), app.indexOf('let mediaHomeData='));
  const movieNavigation = movie.slice(movie.indexOf("$('reading-navigation').hidden="), movie.indexOf(' const isHistory='));
  const media = app.slice(app.indexOf('function renderMedia(){'));
  const mediaNavigation = media.slice(media.indexOf("$('reading-navigation').hidden="), media.indexOf(' const isDiscover='));
  const nav = {hidden:false,querySelector:()=>({}),querySelectorAll:()=>[]};
  const context = vm.createContext({$:id=>id==='reading-navigation'?nav:{setAttribute(){}},state:{},MEDIA_READ_KEYS:['comic','novel']});
  for (const view of ['discover','categories','history','favorites']) {
    context.state.view=view;
    vm.runInContext(movieNavigation,context);assert.equal(nav.hidden,true);
    for (const channel of ['comic','novel']) {
      context.media=channel;vm.runInContext(mediaNavigation,context);
      assert.equal(nav.hidden,channel!=='novel');
    }
  }
  assert.match(app.slice(app.indexOf('function renderComic(){')),/\$\('reading-navigation'\)\.hidden=true/);
  assert.match(movie,/isDiscover=state.view==='discover'&&!state.q.trim\(\)/);
  assert.match(movie,/else loadLibrary\(\)/);
});

function movieHistorySetup(user = null) {
  const host = {innerHTML:''};
  const storage = new Map();
  const calls = [];
  const context = vm.createContext({account:user,KEY:user?'user:'+user.id:'guest',watched:[],historyMovies:[],historyLoadedKey:'',historyVersion:0,watchQueue:Promise.resolve(),grid:null,
    state:{media:'movie',view:'discover'},routeReady:true,homeData:{shelves:[{name:'电影',channel:'movie',items:[]}]},homeError:null,homeLoading:false,
    MOVIE_CHANNELS:['movie','tv','anime'],URLSearchParams,
    $:()=>host,homeObserver:{disconnect(){},observe(){}},isComicHome:()=>false,
    localWrite:(key,value)=>storage.set(key,value),localRead:key=>storage.get(key)||[],localStorage:{removeItem:key=>storage.delete(key)},
    escapeHTML:String,movieCard:m=>'<article>'+m.id+'</article>',toast(){},
    readPageRoute:url=>({state:Object.fromEntries(new URLSearchParams(url.slice(2)))}),pageURL:s=>'/movie/'+s.view,
    request:async(url,options)=>{
      calls.push({url,options});
      if(url==='/api/movies/lookup')return {items:options.body.ids.map(id=>({id,channel:'movie'})).reverse()};
      if(options?.method==='PUT')return {items:[{id:decodeURIComponent(url.split('/').pop()),at:100}]};
      return {items:[]};
    },
  });
  const source=app.slice(app.indexOf('function saveMirror('),app.indexOf('function searchText('));
  const shelves=app.slice(app.indexOf('function renderShelves(){'),app.indexOf('const homeObserver='));
  const refresh=app.slice(app.indexOf('function refreshPersonalHistory('),app.indexOf('function watchedMap('));
  vm.runInContext(source+'\n'+shelves+'\n'+refresh+'\nfunction render(){renderShelves();}',context);
  return {context,host,calls,storage};
}

test('影视历史位于主视觉后分类前，空态及查看全部不依赖分类响应', async () => {
  const {context,host}=movieHistorySetup();
  context.homeData=null;context.renderShelves();
  assert.match(host.innerHTML,/href="\/movie\/history"[^>]*aria-label="查看全部历史记录"/);
  assert.match(host.innerHTML,/还没有浏览记录/);
  context.homeData={shelves:[{name:'电影',channel:'movie',items:[]}]};
  context.watched=[{id:'recent',at:200},{id:'old',at:100}];
  await context.loadHistoryCards();context.renderShelves();
  assert.ok(host.innerHTML.indexOf('<h2 id="shelf-page-0-title">历史记录')<host.innerHTML.indexOf('<h2 id="shelf-page-1-title">电影'));
  assert.ok(host.innerHTML.indexOf('<article>recent')<host.innerHTML.indexOf('<article>old'));
  const html=await fs.readFile(new URL('../frontend/index.html',import.meta.url),'utf8');
  assert.ok(html.indexOf('id="spotlight"')<html.indexOf('id="home-shelves"'));
  assert.match(html,/<footer[^>]*>/);
  assert.match(app,/data-remove=/);
  assert.match(app,/changeHistory\('clear'\)/);
});

for (const user of [null,{id:'account-a'}]) test((user?'账号':'访客')+'影视访问、移除及清空会刷新真实历史货架', async () => {
  const {context,host,calls}=movieHistorySetup(user);
  await context.changeHistory('add','film',{quiet:true});
  assert.match(host.innerHTML,/<article>film/);
  await context.changeHistory('remove','film');
  assert.doesNotMatch(host.innerHTML,/<article>film/);
  assert.match(host.innerHTML,/还没有浏览记录/);
  await context.changeHistory('add','film',{quiet:true});
  await context.changeHistory('clear');
  assert.equal(context.historyMovies.length,0);
  assert.match(host.innerHTML,/还没有浏览记录/);
  assert.match(host.innerHTML,/\/movie\/history/);
  if(user)assert.ok(calls.some(call=>call.url==='/api/watched'&&call.options.method==='DELETE'));
});

test('跨窗口影视历史同步保留storage和账号focus刷新接线', () => {
  assert.match(app,/window.addEventListener\('storage',[^\n]+if\(e.key===KEY\|\|e.key===null\)[^\n]+refreshHistory\(\)/);
  assert.match(app,/window.addEventListener\('focus',[^\n]+if\(account\)[^\n]+refreshHistory\(\)/);
  assert.match(app,/function refreshHistory\(\)[^\n]+await loadHistory\(\);await loadHistoryCards\(\);render\(\)/);
});

test('failed server deletion does not erase the local mirror', async () => {
  const {ui,storage}=setup({user:{id:'account-a'},records:{[work.id]:{work,state:{historyAt:100}}},request:async()=>{throw new Error('offline');}});
  await assert.rejects(ui.clearHistory('comic'),/offline/);
  assert.ok(JSON.parse(storage.get('yingji.reading.v1.account-a'))[work.id]);
});
