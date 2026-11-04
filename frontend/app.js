import './drag-scroll.js';
import {readPageRoute,pageURL,detailURL,localAsset,isPagePath,PAGE_KEYS} from './page-router.js';
import {VirtualGrid} from './virtual-grid.js';
import {libraryQuery} from './query-cache.js';
import { initAuthUI, getUser, authHeaders } from './auth-ui.js';
import { initMediaWheel } from './media-wheel.js';
import { initReading } from './reading.js?v=20261102genres5';
const $=id=>document.getElementById(id);
/* 已揭示过的封面：虚拟列表重绘时直接显示，不重播揭示动画。 */
const revealedCovers=new Set();
/* 图片加载完成的先后不可控，统一进队列按 DOM 顺序逐张揭示，避免同时弹出。 */
const revealQueue=[];
let revealTimer=null;
const revealOrder=(a,b)=>a===b?0:(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
function flushReveal(){
 revealTimer=null;
 for(let i=revealQueue.length-1;i>=0;i--)if(!revealQueue[i].isConnected)revealQueue.splice(i,1);
 if(!revealQueue.length)return;
 revealQueue.sort(revealOrder);
 const img=revealQueue.shift();
 const seen=revealedCovers.has(img.src);
 img.classList.add('card-img-loaded');
 if(seen)img.classList.add('card-img-noanim');
 else{
  revealedCovers.add(img.src);
  while(revealedCovers.size>4000)revealedCovers.delete(revealedCovers.values().next().value);
 }
 if(revealQueue.length)revealTimer=setTimeout(flushReveal,50);
}
function revealCover(img){
 if(!img.getAttribute('src')||img.classList.contains('card-img-loaded')||revealQueue.includes(img))return;
 if(revealedCovers.has(img.src)){img.classList.add('card-img-loaded','card-img-noanim');return;}
 revealQueue.push(img);
 if(!revealTimer)revealTimer=setTimeout(flushReveal,0);
}
const isCardCover=img=>img.tagName==='IMG'&&!!img.closest('.movie-card')&&!!(img.closest('.poster-link')||img.closest('.reading-cover'));
function markCardImage(img){if(img.complete&&img.naturalWidth>0)revealCover(img);}
function markCardImages(root){root.querySelectorAll('.movie-card img').forEach(markCardImage);}
/* 图片加载完成才加类，逐张从左上角翻开；失败则隐藏图片露出占位。 */
document.addEventListener('load',event=>{const img=event.target;if(isCardCover(img))revealCover(img);},true);
document.addEventListener('error',event=>{const img=event.target;if(isCardCover(img))img.hidden=true;},true);
/* 揭示动画播完一次就标记 noanim：虚拟列表显隐切换不会让同一张封面重播。 */
document.addEventListener('animationend',event=>{const img=event.target;if(img.tagName==='IMG'&&isCardCover(img)&&event.animationName==='card-image-in')img.classList.add('card-img-noanim');},true);
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const account=getUser();
const LEGACY_KEY='yingji.watched.v1', GUEST_KEY='yingji.watched.v2.guest';
const KEY=account?'yingji.watched.v2.user.'+account.id:GUEST_KEY;
function localRead(key){try{const v=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(v)?v.filter(x=>typeof x.id==='string'&&Number.isFinite(x.at)).slice(0,500):[]}catch{return []}}
function localWrite(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
let watched=localRead(KEY), historyMovies=[],historyLoadedKey='',historyVersion=0,watchQueue=Promise.resolve();
const MEDIA_KEYS=['movie','comic','novel'];
const MEDIA_LIBS={movie:{name:'影视',icon:'movie',count:'54 部作品',accent:'#4c7dd0',tagline:'光影之间，总有一个属于你的故事。'},comic:{name:'漫画',icon:'auto_stories',count:'100 部作品',accent:'#a06ad8',tagline:'每一话，都值得追更。'},novel:{name:'小说',icon:'menu_book',count:'100 部作品',accent:'#d09a4c',tagline:'文字的世界，比想象更深。'}};
const MEDIA_SHELVES={comic:[['继续阅读','history_edu'],['最近更新','update'],['全部漫画','collections_bookmark']],novel:[['继续阅读','history_edu'],['最近加入','fiber_new'],['全部小说','local_library']]};
const initialRoute=readPageRoute(location.href);
const state={...initialRoute.state};
let routeReady=false,restoringRoute=false,searchRouteEditing=false;
// 旧地址只在启动时规范化，不用本地频道偏好覆盖明确的页面地址。
history.replaceState({...history.state,yingjiPage:true},'',pageURL(state,{detailId:initialRoute.detailId}));
const channelNames={movie:'电影',anime:'动漫',tv:'电视剧',comic:'漫画',novel:'小说'};
/* 漫画/小说各自独立的筛选词表 */
const MEDIA_FILTERS={
 comic:{genres:['耽美','恋爱','校园','霸总','都市','穿越','古风','玄幻','奇幻','科幻','灵异','动作','悬疑','冒险','搞笑','热血','恐怖','系统','逆袭','脑洞','复仇','真人','其它'],areas:['大陆','欧美','港台','日韩','国漫']},
 novel:{genres:['玄幻','仙侠','武侠','都市','历史','军事','悬疑','科幻','游戏','灵异','言情','古风','奇幻','现实','其它'],areas:['大陆','港台','日韩','欧美']},
};
const MOVIE_CHANNELS=['movie','tv','anime'];
let filterData={genres:[],regions:[],languages:[],total:0},heroList=[],heroIndex=0,homeData=null,homeOffset=0;
let heroTimer,heroPaused=matchMedia('(prefers-reduced-motion: reduce)').matches,lastFocus=null,detailId=null,detailMovie=null,detailVersion=0,detailHint=null,toastTimer,filtersOpen=false;
let libraryKey='',loading=false,homeLoading=false,homeError=null;
let grid;
const relatedLists=new Map();
let mediaWheel=null;
let readingCatalogWarnings=[],readingSourceCount=null;
const readingUI=initReading({request,getUser,toast,onStateChange:work=>{mediaHomeData=null;libraryKey='';grid?.cache.invalidate('reading:');if(work)refreshPersonalHistory(work.channel);else if(state.media==='comic'&&isComicHome())refreshComicPersonal();}});
function refreshPersonalHistory(media){
 if(!routeReady||state.media!==media||!['discover','history','favorites'].includes(state.view))return;
 if(media==='comic'&&isComicHome()){refreshComicPersonal();return;}
 render();
}
function watchedMap(){return new Map(watched.map(w=>[w.id,w]))}
function toast(message){const element=$('toast'),parent=$('detail-dialog').open?$('detail-dialog'):document.body;if(element.parentElement!==parent)parent.append(element);element.textContent=message;element.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>element.classList.remove('visible'),3000)}
async function request(url,{method='GET',body,signal,keepalive=false}={}){
 const response=await apiFetch(url,{method,signal,keepalive,headers:authHeaders(body===undefined?{'Accept':'application/json'}:{'Content-Type':'application/json'}),body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(data.error||'加载失败，请稍后重试'),{status:response.status,data});return data;
}
function syncURL({replace=false}={}){
 if(restoringRoute)return;
 const current=readPageRoute(location.href),url=pageURL(state,{detailId:current.detailId});
 if(url===location.pathname+location.search)return;
 const method=!routeReady||replace?'replaceState':'pushState';
 history[method]({...history.state,yingjiPage:true},'',url);
}
function navigatePage(next,{replace=false}={}){
 clearTimeout(searchTimer);searchRouteEditing=false;
 if($('detail-dialog').open)closeDetail();
 rememberComicPage();cancelComicSearch();
 Object.assign(state,next);comicSourceId=state.source||'';novelSourceId=state.media==='novel'?(state.source||''):'';novelSearchKey='';novelSearchResult=null;$('search').value=state.q;
 const url=pageURL(state);if(url!==location.pathname+location.search)history[replace?'replaceState':'pushState']({yingjiPage:true},'',url);
 window.scrollTo({top:0,behavior:'instant'});render();
}
function saveMirror(items){
 const changed=JSON.stringify(watched)!==JSON.stringify(items);watched=items;localWrite(KEY,items);
 if(changed){historyVersion++;historyLoadedKey='';grid?.cache.invalidate('history:');grid?.refresh();}
}
async function loadHistory(importLocal=false){
 if(!account){
  if(!watched.length&&!localStorage.getItem(LEGACY_KEY+'.claimed')){
   watched=localRead(LEGACY_KEY);if(watched.length){localWrite(KEY,watched);localWrite('yingji.guest.pending',watched);localStorage.setItem(LEGACY_KEY+'.claimed','guest');}
  }
  return;
 }
 let remote=await request('/api/watched');
 if(importLocal){
  let pending=localRead('yingji.guest.pending');
  if(!localStorage.getItem(LEGACY_KEY+'.claimed')){pending=[...pending,...localRead(LEGACY_KEY)].slice(0,500);localStorage.setItem(LEGACY_KEY+'.claimed',account.id);localWrite('yingji.guest.pending',pending);}
  if(pending.length){
   let batch=localStorage.getItem('yingji.guest.importId');if(!batch){batch=crypto.randomUUID();localStorage.setItem('yingji.guest.importId',batch);}
   remote=await request('/api/watched/import',{method:'POST',body:{items:pending,importId:batch}});
   localStorage.removeItem('yingji.guest.pending');localStorage.removeItem('yingji.guest.importId');
  }
 }
 saveMirror(remote.items);
}
function changeHistory(action,id,{quiet=false}={}){
 const operation=watchQueue.then(async()=>{
  if(account){const url=action==='clear'?'/api/watched':'/api/watched/'+encodeURIComponent(id);const data=await request(url,{method:action==='add'?'PUT':'DELETE'});saveMirror(data.items);}
  else{
   const next=action==='clear'?[]:action==='remove'?watched.filter(w=>w.id!==id):[{id,at:Date.now()},...watched.filter(w=>w.id!==id)].slice(0,500);
   if(!localWrite(KEY,next))throw new Error('浏览器未允许保存记录');
   let pending=localRead('yingji.guest.pending');pending=action==='clear'?[]:action==='remove'?pending.filter(w=>w.id!==id):[{id,at:Date.now()},...pending.filter(w=>w.id!==id)].slice(0,500);
   localWrite('yingji.guest.pending',pending);localStorage.removeItem('yingji.guest.importId');saveMirror(next);
  }
  await loadHistoryCards();
  if(quiet)refreshPersonalHistory('movie');
  else{render();toast(action==='clear'?'历史记录已清空':action==='remove'?'已移除历史记录':'已加入历史记录');}
 });
 watchQueue=operation.catch(()=>{});return operation.catch(error=>{toast('同步失败：'+error.message);return false});
}
async function loadHistoryCards(){
 const key=watched.map(w=>w.id).join('|');if(!key){historyMovies=[];historyLoadedKey='';return;}if(key===historyLoadedKey)return;
 const data=key?await request('/api/movies/lookup',{method:'POST',body:{ids:watched.map(w=>w.id)}}):{items:[]};
 if(key!==watched.map(w=>w.id).join('|'))return;
 const byId=new Map(data.items.map(m=>[m.id,m]));historyMovies=watched.map(w=>byId.get(w.id)).filter(Boolean);historyLoadedKey=key;
}
function searchText(m){return [m.title,m.originalTitle,m.director,m.language,...m.genres,...m.countries,m.year,m.py,m.pyAb].join(' ').normalize('NFKC').toLowerCase()}
function historyFiltered(filters=state){const words=filters.q.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);const allowed=filters.media==='comic'?['comic']:filters.media==='novel'?['novel']:MOVIE_CHANNELS;return historyMovies.filter(m=>allowed.includes(m.channel)&&words.every(w=>searchText(m).includes(w))&&(!filters.channel||filters.channel===m.channel)&&(!filters.genre||m.genres.includes(filters.genre))&&(!filters.region||m.countries.includes(filters.region))&&(!filters.language||m.language===filters.language)&&(!filters.year||m.year<Number(filters.year)))}
function chips(values,key){return ['',...values].map(v=>`<button class="filter-chip" data-${key}="${escapeHTML(v)}" aria-pressed="false">${escapeHTML(v||'全部')}</button>`).join('')}
function buildFilters(){
 const order=(values,preferred)=>values.slice().sort((a,b)=>(preferred.indexOf(a)<0?99:preferred.indexOf(a))-(preferred.indexOf(b)<0?99:preferred.indexOf(b))||a.localeCompare(b,'zh-CN'));
 const regions=order(filterData.regions,['中国大陆','中国香港','美国','日本','韩国','英国','法国']);
 const languages=order(filterData.languages,['普通话','粤语','英语','日语','韩语','法语','德语','西班牙语']);
 $('region-options').innerHTML=chips(regions,'region');$('genre-options').innerHTML=chips(filterData.genres,'genre');$('language-options').innerHTML=chips(languages,'language');
 $('region').innerHTML='<option value="">全部国家</option>'+regions.map(v=>`<option>${escapeHTML(v)}</option>`).join('');
 $('language').innerHTML='<option value="">全部语言</option>'+languages.map(v=>`<option>${escapeHTML(v)}</option>`).join('');
 $('year-presets').innerHTML=chips(['2026','2025','2024','2023','2022','2020','2015','2010','2000','1990'],'year');
}
function renderFilterState(){
 for(const key of ['channel','region','genre','year','language','sort'])document.querySelectorAll(`[data-${key}]`).forEach(el=>{const selected=el.dataset[key]===state[key];el.classList.toggle(key==='sort'?'active':'selected',selected);el.setAttribute('aria-pressed',String(selected))});
 $('sort-tabs').hidden=state.view==='history';$('active-filters').textContent=[channelNames[state.channel],state.region,state.genre,state.year?state.year+' 年之前':'',state.language].filter(Boolean).join(' / ')||'不设限制，发现更多可能。';
 if(document.activeElement!==$('custom-year'))$('custom-year').value=state.year;
}
let comicSources=null,comicSourceId=state.source||'',comicSearchVersion=0,comicSearchTimer=null,comicSearchController=null,comicBrowseSession=null;
let comicSourcesPromise=null,comicSourcesAt=0,comicPanelKey='',comicLastPage=null;
/* 小说沿用漫画的来源筛选与卡片网格；搜索改走 /api/novel/search 跨源查找。 */
let novelSources=null,novelSourcesPromise=null,novelSourcesAt=0,novelSearchKey='',novelSearchResult=null,novelSourceId=state.media==='novel'?(state.source||''):'';
/* 小说源同样缓存到浏览器：书源几乎不变，没必要每次进页面都读一次。 */
const NOVEL_SOURCES_CACHE='yingji.novelSources.v2',NOVEL_SOURCES_TTL=30*60*1000,NOVEL_SOURCES_FRESH=5*60*1000;
function primeNovelSources(){
 if(novelSources!==null||typeof localStorage==='undefined')return;
 try{const row=JSON.parse(localStorage.getItem(NOVEL_SOURCES_CACHE)||'null');if(row&&Array.isArray(row.items)&&Date.now()-Number(row.t||0)<NOVEL_SOURCES_TTL){novelSources=row.items;novelSourcesAt=Number(row.t)||0;}}catch{}
}
function loadNovelSources({force=false}={}){
 primeNovelSources();
 if(novelSourcesPromise)return novelSourcesPromise;
 if(!force&&novelSources&&Date.now()-novelSourcesAt<NOVEL_SOURCES_FRESH)return Promise.resolve();
 novelSourcesPromise=(async()=>{
  try{
   const data=await request('/api/novel/sources');novelSources=Array.isArray(data.items)?data.items:[];novelSourcesAt=Date.now();
   try{localStorage.setItem(NOVEL_SOURCES_CACHE,JSON.stringify({t:novelSourcesAt,items:novelSources}))}catch{}
  }
  catch{novelSources=novelSources||[];}
  finally{novelSourcesPromise=null;}
  if(state.media==='novel')renderNovelFilters();
 })();return novelSourcesPromise;
}
let comicShelfGenres=null,comicShelfGenresPromise=null,comicShelfGenresSource=null,comicShelfGenresError='',comicShelfGenresAt=0,comicShelfGenresBatch=0,comicShelfGenresFallback=false,comicShelfGenresLoading=false;
const COMIC_GENRE_RETRY_MS=10*1000;
/* 题材浏览器缓存：按源各存一份，命中就同步预填，面板第一帧就有 chips。
   货架题材一周才变，给 6 小时 TTL；源分类兜底变化快，单独给 10 分钟。 */
const COMIC_GENRE_CACHE_KEY='yingji.comicGenres.v3',COMIC_GENRE_CACHE_TTL=6*60*60*1000,COMIC_GENRE_FALLBACK_TTL=10*60*1000;
function comicBrowseKey(source,genre=state.genre||''){return genre?JSON.stringify([source,genre]):source;}
/* 题材归一键：与后端 comicGenreMatchKey 同规则（繁简归一 + 去开头符号），
   让「爱情 / 愛情 / #爱情」在筛选高亮与换源校验上行为一致。 */
const COMIC_GENRE_TRAD='愛戀後宮園學戰爭歷術動劇偵醫藥時間異靈劍龍貓殺藝鬥長門風雲電腦緣謎驚廚館鄉鎮萬與為獸惡純韓國華語說讀繪畫輕競勵機懸險癒';
const COMIC_GENRE_SIMP='爱恋后宫园学战争历术动剧侦医药时间异灵剑龙猫杀艺斗长门风云电脑缘谜惊厨馆乡镇万与为兽恶纯韩国华语说读绘画轻竞励机悬险愈';
function comicGenreKey(name){return [...String(name||'').trim().toLowerCase().replace(/\s+/g,'')].map(char=>{const at=COMIC_GENRE_TRAD.indexOf(char);return at<0?char:COMIC_GENRE_SIMP[at];}).join('').replace(/^[^\p{L}\p{N}]+/u,'');}
function comicShelfGenreList(){return comicShelfGenresSource===(comicSourceId||'')&&Array.isArray(comicShelfGenres)?comicShelfGenres:[];}
const comicShelfGenreReady=()=>comicShelfGenresSource===(comicSourceId||'')&&Array.isArray(comicShelfGenres)&&comicShelfGenres.length>0;
/* 「已经有结论」：成功拿到列表，或明确失败在冷却里。空数组也算已加载，
   避免每次面板重绘都重新打一遍接口。 */
const comicShelfGenreLoaded=()=>comicShelfGenresSource===(comicSourceId||'')&&Array.isArray(comicShelfGenres)&&!comicShelfGenresError;
const normalizeComicGenres=list=>(Array.isArray(list)?list:[]).filter(item=>item&&item.genre&&item.genre!=='__all__').map(item=>({genre:String(item.genre),name:String(item.name||item.genre),count:Number(item.count)||0}));
function comicGenreCacheRow(source){
 if(typeof localStorage==='undefined')return null;
 try{
  const all=JSON.parse(localStorage.getItem(COMIC_GENRE_CACHE_KEY)||'{}'),row=all&&all[source||''];
  if(!row||!Array.isArray(row.items)||!row.items.length)return null;
  return Date.now()-Number(row.at||0)<(row.fallback?COMIC_GENRE_FALLBACK_TTL:COMIC_GENRE_CACHE_TTL)?row:null;
 }catch{return null;}
}
function comicGenreCacheSave(source,items,batch,fallback){
 if(!items.length||typeof localStorage==='undefined')return;
 try{
  const all=JSON.parse(localStorage.getItem(COMIC_GENRE_CACHE_KEY)||'{}')||{};
  all[source||'']={at:Date.now(),batch:Number(batch)||0,fallback:!!fallback,items:items.slice(0,200)};
  localStorage.setItem(COMIC_GENRE_CACHE_KEY,JSON.stringify(all));
 }catch{}
}
/* 渲染前同步预填：命中缓存时不再先给一帧空题材。 */
function primeComicShelfGenres(){
 const source=comicSourceId||'';
 if(comicShelfGenresSource===source&&(comicShelfGenreReady()||comicShelfGenresError))return;
 const row=comicGenreCacheRow(source);
 if(!row)return;
 comicShelfGenres=normalizeComicGenres(row.items);comicShelfGenresSource=source;comicShelfGenresBatch=Number(row.batch)||0;comicShelfGenresFallback=!!row.fallback;
}
/* 三级兜底：数据库货架 → 该源源站分类 → 全源题材并集。
   有些源（拷贝漫画多账号、优酷）分类接口本来就挂，货架只有 __all__ 占位；
   以前这里会被前端过滤成空数组，题材行就只剩「不限类型」，看着像没加载出来。 */
async function fetchComicShelfGenres(source){
 const readShelfIndex=async url=>{
  const data=await request(url,{signal:AbortSignal.timeout(20000)});
  return {items:normalizeComicGenres(data&&data.shelves),batch:Number(data&&data.batch)||0};
 };
 let failure=null;
 try{
  const shelf=await readShelfIndex('/api/comic/shelves'+(source?'?source='+encodeURIComponent(source):''));
  if(shelf.items.length)return {...shelf,fallback:false};
 }catch(error){failure=error;}
 /* 该源分类接口兜底：源站自己的题材清单，至少能点。 */
 try{
  const data=await request('/api/comic/categories',{signal:AbortSignal.timeout(15000)});
  const items=normalizeComicGenres((Array.isArray(data&&data.items)?data.items:[]).filter(item=>item&&item.name&&(!source||(Array.isArray(item.sources)&&item.sources.includes(source)))).map(item=>({genre:item.name,name:item.name})));
  if(items.length)return {items:items.slice(0,160),batch:0,fallback:true};
 }catch{}
 /* 最后退回全源并集：选题材照样能跨源搜索，总比空行好。 */
 if(source){
  try{
   const shelf=await readShelfIndex('/api/comic/shelves');
   if(shelf.items.length)return {...shelf,fallback:true};
  }catch(error){failure=error||failure;}
 }
 throw failure||Object.assign(new Error('题材列表为空'),{name:'EmptyError'});
}
function loadComicShelfGenres({force=false}={}){
 const source=comicSourceId||'';
 if(comicShelfGenresPromise&&comicShelfGenresSource===source)return comicShelfGenresPromise;
 if(!force&&comicShelfGenreLoaded())return Promise.resolve();
 /* 失败后进入冷却：冷却内不重复请求，冷却过后任何一次面板重绘都会自动重试，
   不再把面板永久锁死在空题材（服务重启窗口打开页面时出现过）。 */
 if(!force&&comicShelfGenresError&&Date.now()-comicShelfGenresAt<COMIC_GENRE_RETRY_MS)return comicShelfGenresPromise||Promise.resolve();
 comicShelfGenresError='';comicShelfGenresSource=source;comicShelfGenresLoading=true;
 comicShelfGenresPromise=(async()=>{
  try{
   const result=await fetchComicShelfGenres(source);
   comicShelfGenres=result.items;comicShelfGenresBatch=result.batch;comicShelfGenresFallback=!!result.fallback;comicShelfGenresAt=Date.now();
   comicGenreCacheSave(source,result.items,result.batch,result.fallback);
  }
  catch(error){
   comicShelfGenresError=error&&error.name==='TimeoutError'?'题材读取超时，请重试。':'题材读取失败：'+((error&&error.message)||'请重试。');
   comicShelfGenres=null;comicShelfGenresSource=null;comicShelfGenresAt=Date.now();
  }
  finally{comicShelfGenresLoading=false;comicShelfGenresPromise=null;if(state.media==='comic')renderComicFilters();}
 })();return comicShelfGenresPromise;
}
function renderComicFilters(){
 const panel=$('comic-filters');if(!panel)return;
 const active=state.media==='comic'&&!['history','favorites'].includes(state.view);
 panel.hidden=!active||!filtersOpen;
 if(!active)return;
 /* 先把浏览器缓存同步填进来再拼 HTML，避免每次打开下拉都先闪一帧「正在读取源…」/空题材。 */
 primeComicSources();primeComicShelfGenres();
 const button=$('filter-toggle');button.hidden=false;button.setAttribute('aria-controls','comic-filters');button.setAttribute('aria-expanded',String(filtersOpen));button.classList.toggle('open',filtersOpen);button.classList.toggle('has-selection',!!state.genre||!!comicSourceId);
 const focused=typeof document!=='undefined'&&panel.contains?.(document.activeElement)?document.activeElement:null;
 const focusGenre=focused?.dataset?.comicGenre,focusSource=focused?.dataset?.comicSource;
 /* 题材 chips 用数据库货架题材（每周归并好的跨源题材），
   与首页货架「查看全部」带的是同一套题材名：进来即高亮，两边打开同一份内容。 */
 const selected=state.genre||'',selectedKey=selected?comicGenreKey(selected):'';
 const chip=(id,name,title='')=>{const on=!!selectedKey&&comicGenreKey(id)===selectedKey;return `<button type="button" class="filter-chip ${on?'selected':''}" data-comic-genre="${escapeHTML(id)}" aria-pressed="${on}"${title?` title="${escapeHTML(title)}"`:''}>${escapeHTML(name)}</button>`;};
 const genres=comicShelfGenreList();
 let options=chip('','不限类型')+genres.map(item=>chip(item.genre,item.genre,item.name&&item.name!==item.genre?item.name:'')).join('');
 /* 读不到题材时给明确状态：正在读是「题材读取中」，失败是「点击重试」，不再只留一个「不限类型」。 */
 if(!genres.length)options+=comicShelfGenresError
  ?'<button type="button" class="filter-chip filter-chip-retry" data-comic-genre-retry aria-pressed="false">题材读取失败，点击重试</button>'
  :'<span class="filter-chip filter-chip-loading" role="status"><span class="motion-dot" aria-hidden="true"></span>题材读取中…</span>';
 panel.innerHTML=`<div class="filter-row"><span class="filter-label">来源</span><div class="filter-options comic-category-options" role="group" aria-label="按漫画源筛选">${comicSourceMarkup()}</div></div><div class="filter-row"><span class="filter-label">题材</span><div class="filter-options comic-category-options" role="group" aria-label="按漫画题材筛选">${options}</div></div>`;
 if(focused&&!panel.hidden){const sourceFocused=focusSource!==undefined;const replacement=Array.from(panel.querySelectorAll(sourceFocused?'[data-comic-source]':'[data-comic-genre]')).find(chip=>sourceFocused?chip.dataset.comicSource===focusSource:chip.dataset.comicGenre===focusGenre);(replacement&&!replacement.disabled?replacement:button).focus({preventScroll:true});}
 if(filtersOpen&&!comicShelfGenresPromise&&!comicShelfGenreLoaded())loadComicShelfGenres();
}
const comicBrowseCache=new Map(),COMIC_CACHE_TTL=30*60*1000,COMIC_CURSOR_TTL=4*60*1000;
const COMIC_BROWSE_STORAGE='yingji.comicBrowse.v1',COMIC_SNAPSHOT_TTL=24*60*60*1000,COMIC_SNAPSHOT_ITEMS=240;
function readComicBrowseSnapshots(){
 try{
  const saved=JSON.parse(localStorage.getItem(COMIC_BROWSE_STORAGE)||'[]'),now=Date.now();
  return Array.isArray(saved)?saved.filter(row=>typeof row?.key==='string'&&Array.isArray(row.items)&&Number(row.at)>0&&now-Number(row.at)>=0&&now-Number(row.at)<COMIC_SNAPSHOT_TTL).slice(0,8):[];
 }catch{return [];}
}
function saveComicBrowseSnapshot(entry){
 if(!entry.items.length)return;
 const key=comicBrowseKey(entry.source,entry.genre);
 const items=entry.items.slice(0,COMIC_SNAPSHOT_ITEMS).map(work=>{
  const {id,title,originalTitle,poster,author,director,year,genres,sourceId,sourceName,recovery,summary}=work;
  return {id,title,originalTitle,channel:'comic',poster,author,director,year,genres:Array.isArray(genres)?genres.slice(0,8):[],sourceId,sourceName,recovery,summary:String(summary||'').slice(0,320)};
 });
 const saved=[{key,at:Date.now(),items,scrollY:entry.items.length<=COMIC_SNAPSHOT_ITEMS?Math.max(0,Number(entry.scrollY)||0):0},...readComicBrowseSnapshots().filter(row=>row.key!==key)].slice(0,8);
 try{
  let payload=JSON.stringify(saved);
  while(payload.length>1500000){
   if(saved.length>1)saved.pop();
   else if(saved[0].items.length>24)saved[0].items.length=Math.max(24,Math.floor(saved[0].items.length*.7));
   else return;
   payload=JSON.stringify(saved);
  }
  localStorage.setItem(COMIC_BROWSE_STORAGE,payload);
 }catch{}
}
/* 提前预取的距离：离底部还有这么远就开始读下一页，别等滚到底再等网络。
   2400 约等于 5–6 行卡片，实际会一次补到 3 页（约 72 部）再停。 */
const COMIC_PREFETCH_PX=2400;
function rememberComicPage(){
 if(state.media==='comic'&&!['history','favorites'].includes(state.view))comicLastPage={...state};
}
function comicChannelPage(){return comicLastPage?{...comicLastPage}:readPageRoute('/comic').state;}
let comicRandomMotion=null;
function cancelComicSearch(){
 comicRandomMotion?.destroy();
 clearTimeout(comicSearchTimer);comicSearchVersion++;comicSearchController?.abort();comicSearchController=null;
 if(comicBrowseSession){const session=comicBrowseSession;session.entry.scrollY=window.scrollY||0;saveComicBrowseSnapshot(session.entry);session.observer?.disconnect();session.cleanup?.();comicBrowseSession=null;}
}
function comicBrowseEntry(source,{fresh=false}={}){
 const genre=state.genre||'',key=comicBrowseKey(source,genre),now=Date.now();
 for(const [id,cached] of comicBrowseCache)if(now-cached.touched>COMIC_CACHE_TTL){cached.controller?.abort();comicBrowseCache.delete(id);}
 let entry=!fresh&&comicBrowseCache.get(key);
 if(!entry){
  comicBrowseCache.get(key)?.controller?.abort();
  const saved=!fresh?readComicBrowseSnapshots().find(row=>row.key===key):null;
  const active=Array.isArray(comicSources)?new Set(comicSources.filter(item=>item.enabled!==false).map(item=>item.id)):null;
  const items=(saved?.items||[]).filter(item=>item&&typeof item.id==='string'&&item.channel==='comic'&&(!active||active.has(item.sourceId))).slice(0,COMIC_SNAPSHOT_ITEMS);
  entry={source,genre,fresh:!!fresh,items,ids:new Set(items.map(item=>item.id)),cursors:new Set(),warnings:new Set(),cursor:null,pollCursor:null,pending:false,hasMore:true,error:null,restart:false,recoveryAttempted:false,needsSync:!!items.length,completed:0,total:0,scrollY:items.length?Math.max(0,Number(saved.scrollY)||0):0,started:items.length?0:now,touched:now,promise:null,controller:null,box:null,rendered:0};
 }
 entry.touched=now;comicBrowseCache.delete(key);comicBrowseCache.set(key,entry);
 while(comicBrowseCache.size>8){const oldest=comicBrowseCache.keys().next().value;comicBrowseCache.get(oldest).controller?.abort();comicBrowseCache.delete(oldest);}
 return entry;
}
function resetComicBrowseCursor(entry){
 entry.cursor=null;entry.pollCursor=null;entry.pending=false;entry.hasMore=true;entry.cursors.clear();entry.warnings.clear();entry.error=null;entry.restart=false;entry.started=Date.now();
}
function fetchComicBrowsePage(entry){
 if(entry.promise)return entry.promise;
 const controller=entry.controller=new AbortController();
 const cursor=entry.pollCursor||entry.cursor;
 const params=new URLSearchParams({pageSize:'24',progressive:'1',...(entry.source?{source:entry.source}:{}),...(entry.genre?{genre:entry.genre}:{all:'1'}),...(cursor?{cursor}:{}),...(entry.fresh&&!cursor?{fresh:'1'}:{})});
 const operation=(async()=>{
  try{
   const data=await request('/api/comic/browse?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
   const pending=data.pending===true;
   if(!Array.isArray(data.items)||typeof data.hasMore!=='boolean'||(pending?(typeof data.pollCursor!=='string'||!data.pollCursor):(data.hasMore&&(typeof data.nextCursor!=='string'||!data.nextCursor||entry.cursors.has(data.nextCursor)))))throw new Error('推荐分页信息无效，请重试。');
   let refreshed=false,added=false;
   for(const item of data.items){
    if(!item?.id)continue;
    if(entry.ids.has(item.id)){
     if(entry.needsSync){const i=entry.items.findIndex(work=>work.id===item.id);if(i>=0&&(entry.items[i].poster!==item.poster||entry.items[i].title!==item.title)){entry.items[i]=item;refreshed=true;}}
     continue;
    }
    entry.ids.add(item.id);entry.items.push(item);added=true;
   }
   if(refreshed)entry.window=null;
   if(added)entry.needsSync=false;
   entry.pending=pending;entry.completed=data.completed||0;entry.total=data.total||0;
   entry.mode=data.mode||entry.mode;entry.note=data.note||'';
   if(pending){entry.pollCursor=data.pollCursor;entry.hasMore=true;}
   else{entry.pollCursor=null;entry.hasMore=data.hasMore;entry.cursor=data.nextCursor||null;if(entry.cursor)entry.cursors.add(entry.cursor);}
   for(const warning of data.errors||[])entry.warnings.add(warning);
   entry.error=null;entry.restart=false;entry.fresh=false;entry.touched=Date.now();
   if(!pending&&entry.items.length){if(comicBrowseSession?.entry===entry)entry.scrollY=window.scrollY||0;saveComicBrowseSnapshot(entry);}
  }catch(error){
   if(controller.signal.aborted)return;
   // Rebuild one expired session automatically; preserve visible works while paging restarts.
   if(!entry.recoveryAttempted&&error.status===410&&!cursor&&/已过期|配置已变更/.test(error.message||'')){
    entry.recoveryAttempted=true;entry.fresh=true;entry.pending=true;entry.error=null;entry.started=Date.now();
   }else if(!entry.recoveryAttempted&&(error.status===400||error.status===410)&&entry.items.length&&cursor){
    entry.recoveryAttempted=true;resetComicBrowseCursor(entry);entry.fresh=true;entry.pending=true;
   }else{entry.pending=false;entry.error=(entry.items.length?'已保留当前漫画。':'')+(error.name==='TimeoutError'?'加载超时，请重试。':error.message||'读取推荐失败，请重试。');entry.restart=error.status===400||error.status===410;}
  }
 })();
 entry.promise=operation.finally(()=>{entry.promise=null;entry.controller=null;});return entry.promise;
}
let comicPersonal=null;
function refreshComicPersonal(){
 comicPersonal=comicPersonal?{owner:comicPersonal.owner,shelves:comicPersonal.shelves.map(shelf=>({...shelf,loaded:false,loading:false,error:null}))}:null;
 /* 选了源就只看该源内容，不再展示跨源的历史/收藏。 */
 if(state.media==='comic'&&isComicHome()&&!comicSourceId)loadComicPersonal();
}
function loadComicPersonal(){
 const host=$('comic-personal');if(!host||state.media!=='comic'||!isComicHome()||comicSourceId)return;
 const owner=getUser()?.id||'guest';
 if(!comicPersonal||comicPersonal.owner!==owner)comicPersonal={owner,shelves:[{view:'history',name:'历史记录'},{view:'favorites',name:'我的收藏'}]};
 const entry=comicPersonal;
 if(host.comicPersonalOwner!==owner){
  host.innerHTML=entry.shelves.map(shelf=>`<section class="shelf-section" aria-label="${shelf.name}"><div class="shelf-heading"><h2>${shelf.name}</h2><a class="shelf-view-all" href="${escapeHTML(pageURL({...state,view:shelf.view,q:'',genre:'',source:''}))}" data-reading-view="${shelf.view}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${shelf.name}"></div><div class="comic-personal-status" role="status"></div></section>`).join('');
  host.comicPersonalOwner=owner;
 }
 const sections=host.querySelectorAll('.shelf-section');
 const current=()=>comicPersonal===entry&&(getUser()?.id||'guest')===owner&&state.media==='comic'&&isComicHome()&&$('comic-personal')===host;
 const paint=(shelf,index)=>{
  if(!current())return;
  const section=sections[index],row=section.querySelector('.poster-row'),status=section.querySelector('.comic-personal-status');
  const html=(shelf.items||[]).map((work,i)=>movieCard(work,i,shelf.view==='history')).join('');
  if(row.comicPersonalHTML!==html){row.innerHTML=html;row.comicPersonalHTML=html;}
  row.setAttribute('aria-busy',String(!!shelf.loading));
  const note=shelf.error?`<p class="reading-home-empty">${escapeHTML(shelf.error)}</p><button class="filter-chip" type="button" data-personal-retry>重试加载</button>`:shelf.loading&&!shelf.items?'<p class="reading-home-empty motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在加载…</p>':!shelf.items?.length?`<p class="reading-home-empty">${shelf.view==='history'?'还没有历史记录，打开漫画详情后会自动记录。':'还没有收藏，喜欢的漫画可以在详情中收藏。'}${owner==='guest'?'当前为访客，记录仅保存在此浏览器；登录后可随账号保存。':''}</p>`:'';
  if(status.comicPersonalHTML!==note){status.innerHTML=note;status.comicPersonalHTML=note;const retry=status.querySelector('[data-personal-retry]');if(retry)retry.onclick=()=>{shelf.error=null;shelf.loaded=false;loadComicPersonal();};}
 };
 entry.shelves.forEach((shelf,index)=>{
  if(!shelf.loaded&&!shelf.loading&&!shelf.error){
   shelf.loading=true;shelf.error=null;
   readingUI.getLibrary('comic',{favorite:shelf.view==='favorites'}).then(data=>{
    if(comicPersonal!==entry||(getUser()?.id||'guest')!==owner)return;
    shelf.items=(data.items||[]).filter(work=>work.channel==='comic').slice(0,20);shelf.loaded=true;
   }).catch(error=>{if(comicPersonal===entry)shelf.error=error.message||'加载失败，请重试。';}).finally(()=>{shelf.loading=false;paint(shelf,index);});
  }
  paint(shelf,index);
 });
}
const comicHomeCache=new Map();
function isComicHome(){return ['home','discover'].includes(state.view)&&!state.q.trim()&&!state.genre;}
function scheduleComicHome(){
 cancelComicSearch();const source=comicSourceId,version=comicSearchVersion,controller=comicSearchController=new AbortController();
 let shelfWatcher=null;
 let revealWatcher=null;
 const box=$('comic-results');if(!box)return;
 const current=()=>version===comicSearchVersion&&!controller.signal.aborted&&state.media==='comic'&&isComicHome();
 let entry=comicHomeCache.get(source);
 if(!entry||Date.now()-entry.touched>COMIC_CACHE_TTL){entry={source,shelves:null,indexError:'',refreshedAt:0,random:{candidates:new Map(),items:[],loading:false,done:false,error:null,pollCursor:null,rounds:0},touched:Date.now()};comicHomeCache.set(source,entry);}
 while(comicHomeCache.size>8)comicHomeCache.delete(comicHomeCache.keys().next().value);
 entry.touched=Date.now();
 const allURL=genre=>escapeHTML(pageURL({...state,view:'categories',q:'',genre:genre==='__all__'?'':genre,source}));
 const paint=()=>{
  if(!current())return;
  const shelves=entry.shelves,waiting=!shelves&&!entry.indexError;
  if(box.getAttribute('aria-busy')!==String(!!waiting))box.setAttribute('aria-busy',String(!!waiting));
  if(box.className)box.className='';
  if(!shelves){
   const note=entry.indexError?`<p class="reading-home-empty">${escapeHTML(entry.indexError)}</p><button class="filter-chip" type="button" data-comic-home-retry>重试加载</button>`:'';
   if(box.comicHomeHTML!==note){box.innerHTML=note;box.comicHomeHTML=note;box.comicHomeRender=null;const retry=box.querySelector('[data-comic-home-retry]');if(retry)retry.onclick=()=>{if(!current())return;entry.indexError='';paint();loadIndex();};}
   box.hidden=!entry.indexError;paintComicRandom(entry);return;
  }
  if(!shelves.length){
   const note='<p class="reading-home-empty">题材货架正在准备中，稍后会自动更新。</p>';
   if(box.comicHomeHTML!==note){box.innerHTML=note;box.comicHomeHTML=note;box.comicHomeRender=null;}
   box.hidden=false;paintComicRandom(entry);return;
  }
  let rendered=box.comicHomeRender;
  if(!rendered||rendered.entry!==entry||rendered.shelves!==shelves){
   box.innerHTML=shelves.map((shelf,i)=>`<section class="shelf-section" aria-label="${escapeHTML(shelf.name)}" data-shelf-index="${i}"><div class="shelf-heading"><h2>${escapeHTML(shelf.name)}</h2><a class="shelf-view-all" href="${allURL(shelf.genre)}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${escapeHTML(shelf.name)}"></div><div class="comic-shelf-status"></div></section>`).join('');
   const sections=box.querySelectorAll('.shelf-section');
   rendered=box.comicHomeRender={entry,shelves,rows:shelves.map((shelf,i)=>({section:sections[i],row:sections[i]?.querySelector('.poster-row'),status:sections[i]?.querySelector('.comic-shelf-status'),html:null,signature:''}))};
   box.comicHomeHTML=null;
   /* 货架节点重建后，把懒加载观察器挪到新节点上。 */
   if(shelfWatcher&&typeof IntersectionObserver==='function')for(const view of rendered.rows)shelfWatcher.observe(view.section);
  }
  box.hidden=false;
  for(const [i,shelf] of shelves.entries()){
   const view=rendered.rows[i];if(!view)continue;
   /* 只重绘发生变化的货架：一次刷新要更新上百个货架，逐个比对卡片串太浪费。 */
   const signature=(shelf.loading?'L':'')+'|'+(shelf.error||'')+'|'+shelf.items.length+'|'+(shelf.revealed?'R':'');
   if(view.signature!==signature){
    view.signature=signature;
    if(shelf.items.length&&shelf.revealed){
     const html=shelf.items.map((work,index)=>movieCard(work,index)).join('');
     if(view.html!==html){view.row.innerHTML=html;view.html=html;markCardImages(view.row);}
     if(view.skeleton){view.skeleton=false;view.html=html;}
    }else if(!shelf.error&&!view.skeleton){
     /* 懒加载：还没轮到的货架显示骨架占位，滚到附近才真正请求。 */
     view.row.innerHTML=comicLoadingCards(12);view.skeleton=true;view.html='';
    }
    view.row.setAttribute('aria-busy',String(!!shelf.loading));
    const note=shelf.error?`<p class="reading-home-empty">${escapeHTML(shelf.error)}</p><button class="filter-chip" type="button" data-shelf-retry="${escapeHTML(shelf.genre)}">重试</button>`:'';
    view.status.innerHTML=note;
    const retry=view.status.querySelector('[data-shelf-retry]');
    if(retry)retry.onclick=()=>{if(!current())return;shelf.error='';shelf.loaded=false;loadShelf(shelf);};
   }
   /* 懒加载期间货架必须可见（否则永远不会进入视口）；读取出错保持隐藏，重试按钮留在 DOM。 */
   view.section.hidden=shelf.error?true:(shelf.loaded&&!shelf.items.length);
  }
  paintComicRandom(entry);
  observeShelves();
 };
 /* 数据提前 900px 拉取，但卡片等货架进入视口附近才插入；插入时按 --delay 从左到右弹出。 */
 function observeShelves(){
  if(typeof IntersectionObserver!=='function')return;
  if(!revealWatcher){
   revealWatcher=new IntersectionObserver(entries=>{
    if(!current()){revealWatcher?.disconnect();revealWatcher=null;return;}
    let changed=false;
    for(const item of entries){
     if(!item.isIntersecting)continue;
     const shelf=(entry.shelves||[])[Number(item.target.dataset.shelfIndex)];
     if(shelf&&!shelf.revealed){shelf.revealed=true;changed=true;}
     revealWatcher.unobserve(item.target);
    }
    if(changed)paint();
   },{rootMargin:'0px 0px 120px 0px'});
  }
  for(const view of box.comicHomeRender?.rows||[])revealWatcher.observe(view.section);
 }
 const pause=()=>new Promise(resolve=>{
  const finish=()=>{clearTimeout(timer);controller.signal.removeEventListener('abort',finish);resolve();};
  const timer=setTimeout(finish,400);controller.signal.addEventListener('abort',finish,{once:true});
 });
 const loadRandom=async()=>{
  const random=entry.random;if(random.done||random.error)return;
  random.operation=controller;random.loading=true;paintComicRandom(entry);
  try{
   /* 快照抽样优先：一次请求毫秒级返回，首页第一排立刻有内容，也不再连发轮询。
      快照没内容（如分类挂掉的源）再回退实时浏览轮询。 */
   try{
    const snap=await request('/api/comic/random'+(source?'?source='+encodeURIComponent(source):''),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
    if(!current())return;
    if(Array.isArray(snap.items)&&snap.items.length){
     for(const work of snap.items)if(work?.id&&!random.candidates.has(work.id))random.candidates.set(work.id,work);
     random.done=true;paintComicRandom(entry);return;
    }
   }catch{}
   while(current()&&random.rounds<COMIC_RANDOM_POLL_LIMIT){
    const params=new URLSearchParams({pageSize:'24',progressive:'1',...(source?{source}:{}),...(random.pollCursor?{cursor:random.pollCursor}:{})});
    let data;
    try{data=await request('/api/comic/browse?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});}
    catch(error){
     if(!current())return;
     if(error.status===410&&random.pollCursor&&!random.cursorRecovered){random.cursorRecovered=true;random.pollCursor=null;continue;}
     throw error;
    }
    if(!current())return;
    random.rounds++;
    if(!Array.isArray(data.items)||(data.pending===true&&!data.pollCursor))throw new Error('随机推荐信息无效，请重试。');
    for(const work of data.items)if(work?.id&&!random.candidates.has(work.id))random.candidates.set(work.id,work);
    random.pollCursor=data.pending===true?data.pollCursor:null;random.done=data.pending!==true;
    if(random.done&&data.errors?.length&&!random.candidates.size)throw new Error(data.errors.join('；'));
    paintComicRandom(entry);
    if(random.done)break;
    if(random.rounds>=COMIC_RANDOM_POLL_LIMIT)throw new Error('其余推荐尚未就绪，可重试加载。');
    await pause();
   }
  }catch(error){if(current()){random.error=error.name==='TimeoutError'?'随机推荐加载超时，请重试。':error.message||'随机推荐加载失败';random.done=false;}}
  finally{if(random.operation===controller){random.loading=false;random.operation=null;if(current())paintComicRandom(entry);}}
 };
 const loadShelf=async shelf=>{
  if(!current()||shelf.loaded||shelf.loading)return;
  shelf.loading=true;shelf.error='';paint();
  try{
   const params=new URLSearchParams({genre:shelf.genre,...(source?{source}:{})});
   const data=await request('/api/comic/shelves?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
   if(!current())return;
   if(!Array.isArray(data.items))throw new Error('货架数据无效，请重试。');
   shelf.items=data.items.slice(0,12);shelf.loaded=true;
  }catch(error){if(!current())return;shelf.error=error.name==='TimeoutError'?'加载超时，请重试。':error.message||'读取失败';}
  finally{shelf.loading=false;entry.touched=Date.now();if(current())paint();}
 };
 const loadIndex=async()=>{
  if(!current())return;
  try{
   const data=await request('/api/comic/shelves'+(source?'?source='+encodeURIComponent(source):''),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
   if(!current())return;
   if(!Array.isArray(data.shelves))throw new Error('货架索引无效，请重试。');
   entry.shelves=data.shelves.map(item=>({genre:item.genre,name:item.name||item.genre,count:Number(item.count)||0,items:[],loaded:false,loading:false,error:'',revealed:false}));
   entry.refreshedAt=Number(data.refreshedAt)||0;entry.indexError='';
  }catch(error){if(!current())return;entry.indexError=error.name==='TimeoutError'?'货架读取超时，请重试。':error.message||'货架读取失败';entry.shelves=null;}
  paint();
  /* 首屏只抓马上能看到的几架，其余滚到附近再抓：全量抓是上百个请求加两千张封面，整页都会卡。 */
  const queue=(entry.shelves||[]).slice();
  await Promise.all(queue.splice(0,3).map(shelf=>loadShelf(shelf)));
  if(!current()||!queue.length)return;
  if(typeof IntersectionObserver!=='function'){
   await Promise.all(Array.from({length:3},async()=>{while(current()&&queue.length)await loadShelf(queue.shift());}));
   return;
  }
  if(shelfWatcher)shelfWatcher.disconnect();
  shelfWatcher=new IntersectionObserver(entries=>{
   if(!current()){shelfWatcher.disconnect();shelfWatcher=null;return;}
   for(const item of entries){
    if(!item.isIntersecting)continue;
    const shelf=(entry.shelves||[])[Number(item.target.dataset.shelfIndex)];
    if(shelf)loadShelf(shelf);
    shelfWatcher.unobserve(item.target);
   }
  },{rootMargin:'900px 0px'});
  for(const view of box.comicHomeRender?.rows||[])shelfWatcher.observe(view.section);
 };
 paint();
 loadRandom();
 if(!entry.shelves)loadIndex();
}
 const COMIC_RANDOM_POLL_LIMIT=5;
const COMIC_SEARCH_POLL_LIMIT=10;
function comicLoadingCards(count=24){return Array.from({length:count},()=>'<div class="comic-loading-card" aria-hidden="true"><div></div><span></span></div>').join('');}
function comicSourceMarkup(){
 const sources=comicSources===null?'<span class="reading-muted motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在读取源…</span>':comicSources.length?comicSources.filter(source=>source.enabled!==false).map(source=>`<button type="button" class="filter-chip ${comicSourceId===source.id?'selected':''}" data-comic-source="${escapeHTML(source.id)}" aria-pressed="${comicSourceId===source.id}">${escapeHTML(source.name)}</button>`).join(''):'<p class="reading-home-empty">还没有导入漫画源。管理员可在后台「漫画源」导入 Venera 兼容脚本。</p>';
 return `<button type="button" class="filter-chip ${comicSourceId?'':'selected'}" data-comic-source="" aria-pressed="${!comicSourceId}">全部源</button>${sources}`;
}
function initComicRandomMotion(host,row){
 if(comicRandomMotion?.row===row)return;
 comicRandomMotion?.destroy();
 const button=host.querySelector('[data-comic-random-pause]');
 if(!button||typeof requestAnimationFrame!=='function'||typeof ResizeObserver==='undefined')return;
 const cards=Array.from(row.children),media=window.matchMedia('(prefers-reduced-motion: reduce)'),listeners=[];
 let frame=null,last=null,offset=0,total=0,positions=[],widths=[],eligible=false,manual=false,hover=row.matches?.(':hover')||false,focused=row.contains(document.activeElement),touch=false,staticMode=true,disposed=false,gesture=null,suppressClick=false;
 const listen=(target,event,fn)=>{target.addEventListener(event,fn);listeners.push(()=>target.removeEventListener(event,fn));};
 const stop=()=>{if(frame!==null)cancelAnimationFrame(frame);frame=null;last=null;};
 const reset=()=>{for(const card of cards){card.style.transform='';card.style.willChange='';}row.classList.remove('is-moving');};
 const draw=()=>{for(let i=0;i<cards.length;i++){const x=((positions[i]-offset+widths[i])%total+total)%total-widths[i];cards[i].style.transform=`translate3d(${x-positions[i]}px,0,0)`;}};
 const tick=time=>{frame=null;if(disposed)return;if(last!==null)offset=(offset+Math.min(time-last,64)*.028)%total;last=time;draw();frame=requestAnimationFrame(tick);};
 const sync=()=>{
  stop();
  const stationary=media.matches||!eligible;
  if(stationary&&!staticMode){reset();row.scrollLeft=Math.min(offset,Math.max(0,row.scrollWidth-row.clientWidth));staticMode=true;}
  if(!stationary&&staticMode){offset=row.scrollLeft;row.scrollLeft=0;staticMode=false;row.classList.add('is-moving');draw();}
  const paused=manual||hover||focused||touch||document.hidden||media.matches||!eligible;
  button.disabled=media.matches||!eligible;button.textContent=media.matches?'已减少动态效果':!eligible?'无需滚动':manual?'继续':'暂停';button.setAttribute('aria-pressed',String(manual));
  for(const card of cards)card.style.willChange=paused?'':'transform';
  if(!paused)frame=requestAnimationFrame(tick);
 };
 const measure=()=>{
  stop();reset();staticMode=true;
  const gap=parseFloat(getComputedStyle(row).columnGap)||0;
  widths=cards.map(card=>card.getBoundingClientRect().width+gap);total=widths.reduce((sum,width)=>sum+width,0);
  let x=0;positions=widths.map(width=>{const start=x;x+=width;return start;});
  const style=getComputedStyle(row),visible=row.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0);
  eligible=cards.length>1&&total-Math.max(...widths)>visible+1;
  offset=0;sync();
 };
 const session={row,destroy(){if(disposed)return;disposed=true;stop();observer.disconnect();listeners.forEach(remove=>remove());reset();button.onclick=null;if(comicRandomMotion===session)comicRandomMotion=null;}};
 const observer=new ResizeObserver(measure);observer.observe(row);cards.forEach(card=>observer.observe(card));
 button.onclick=()=>{manual=!manual;sync();};
 listen(row,'pointerenter',event=>{if(event.pointerType!=='touch'){hover=true;sync();}});
 listen(row,'pointerleave',()=>{hover=false;sync();});
 listen(row,'keydown',event=>{if(staticMode&&['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();row.scrollLeft+=event.key==='ArrowRight'?120:-120;}});
 listen(row,'dragstart',event=>event.preventDefault());
 listen(row,'focusin',()=>{focused=true;sync();});
 listen(row,'focusout',event=>{focused=row.contains(event.relatedTarget);sync();});
 listen(row,'pointerdown',event=>{touch=true;suppressClick=false;gesture={id:event.pointerId,x:event.clientX,y:event.clientY,start:offset,dragged:false};sync();});
 listen(window,'pointermove',event=>{
  if(!gesture||gesture.id!==event.pointerId||staticMode)return;
  const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
  if(!gesture.dragged&&(Math.abs(dx)<6||Math.abs(dx)<Math.abs(dy)))return;
  gesture.dragged=true;offset=((gesture.start-dx)%total+total)%total;draw();
 });
 const release=()=>{if(gesture)suppressClick=gesture.dragged;gesture=null;touch=false;sync();};
 listen(window,'pointerup',release);listen(window,'pointercancel',release);listen(window,'blur',release);
 listen(row,'click',event=>{if(suppressClick&&event.detail!==0){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}});
 listen(document,'visibilitychange',sync);listen(media,'change',sync);
 listen(window,'pagehide',()=>session.destroy());
 comicRandomMotion=session;measure();
}
function paintComicRandom(entry,{shuffle=false}={}){
 const host=$('comic-random');if(!host||state.media!=='comic'||!isComicHome()||entry.source!==comicSourceId)return;
 const random=entry.random,pool=new Map(random.candidates);
 for(const shelf of entry.shelves||[])for(const work of shelf.items)if(work?.id&&!pool.has(work.id))pool.set(work.id,work);
 if(shuffle||(!random.items.length&&pool.size)){
  const previous=new Set(random.items.map(work=>work.id));
  const fresh=[],repeated=[];
  for(const work of pool.values())(previous.has(work.id)?repeated:fresh).push(work);
  for(const list of [fresh,repeated])for(let i=list.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[list[i],list[j]]=[list[j],list[i]];}
  random.items=[...fresh,...repeated].slice(0,10);
 }
 const row=host.querySelector('.poster-row'),status=host.querySelector('[data-comic-random-status]'),next=host.querySelector('[data-comic-random-next]');
 const html=random.items.map((work,i)=>movieCard(work,i)).join('');
 if(row.comicRandomHTML!==html){comicRandomMotion?.destroy();row.innerHTML=html;row.comicRandomHTML=html;row.scrollLeft=0;}
 initComicRandomMotion(host,row);
 const busy=String(random.loading);if(row.getAttribute('aria-busy')!==busy)row.setAttribute('aria-busy',busy);
 host.hidden=!random.items.length;
 const note='';
 if(status.comicRandomHTML!==note){status.innerHTML=note;status.comicRandomHTML=note;}
 next.disabled=!pool.size;next.onclick=()=>paintComicRandom(entry,{shuffle:true});
}
function renderComic(){
 rememberComicPage();cancelComicSearch();
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=true;$('media-home').hidden=false;
 $('reading-navigation').hidden=true;
 const home=isComicHome();
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('search-form').hidden=false;$('search').placeholder='搜索漫画、作者';$('search').setAttribute('aria-label','搜索漫画、作者');
 if(document.activeElement!==$('search'))$('search').value=state.q;
 $('clear-search').hidden=!state.q;$('filters').hidden=true;renderComicFilters();
 document.body.classList.remove('cinema-home');document.body.classList.toggle('comic-home',home);document.body.classList.add('media-page');document.body.classList.toggle('subpage',!home);
 const skip=document.querySelector('.skip-link');if(skip)skip.href='#media-home';
 document.title=state.q?`搜索 ${state.q} · 漫画 · 映集`:'漫画 · 映集';
 const panelKey=JSON.stringify([state.view,comicSourceId,state.q.trim(),state.genre||'']);
 if(comicPanelKey!==panelKey||!$('comic-results')){
 comicPanelKey=panelKey;
 $('media-home').innerHTML=`${home?'<section id="comic-random" class="shelf-section" aria-label="随机推荐"><div class="shelf-heading"><h2>随机推荐</h2><div class="comic-random-actions"><button class="filter-chip" type="button" data-comic-random-pause aria-pressed="false">暂停</button><button class="filter-chip" type="button" data-comic-random-next>换一批</button></div></div><div class="poster-row" tabindex="0" role="group" aria-label="随机推荐"></div><div class="comic-personal-status" data-comic-random-status role="status" aria-live="polite"></div></section>':''}${home&&!comicSourceId?'<div id="comic-personal"></div>':''}
  ${home?'<div id="comic-results" aria-busy="false" hidden></div>':`<section class="shelf-section" aria-labelledby="comic-result-title"><div class="shelf-heading"><h2 id="comic-result-title">${state.q.trim()?'搜索结果':'全部漫画'}</h2></div><div id="comic-results" class="comic-result-grid" aria-busy="false"></div><div id="comic-browse-sentinel" class="comic-browse-status" hidden><span id="comic-browse-message" role="status" aria-live="polite" aria-atomic="true"></span><button id="comic-browse-more" type="button" class="filter-chip" hidden>加载更多</button></div></section>`}`;
 }
 if(home&&!comicSourceId)loadComicPersonal();
 if(comicSources===null)loadComicSources();
 if(state.q.trim())scheduleComicSearch();else if(isComicHome())scheduleComicHome();else scheduleComicBrowse();
}
/* 小说界面与漫画同一套骨架：随机推荐 + 题材货架 + 个人书架，来源与题材都收进筛选面板。
   数据侧差异：Legado 书源没有源站分类清单，题材货架由后端按题材关键词检索生成
   （/api/novel/shelves），随机推荐走 /api/novel/browse，前端渲染逻辑与漫画一致。 */
const NOVEL_GENRES=['玄幻','仙侠','武侠','都市','历史','军事','悬疑','科幻','游戏','灵异','言情','穿越'];
let novelPanelKey='',novelSearchVersion=0,novelSearchTimer=0,novelPersonal=null;
let novelHomeRequest=0,novelHomeCache=null,novelRandomMotion=null;
/* 小说首页：没有搜索词、没有选题材就是首页；有了任一个就进结果网格。 */
function isNovelHome(){return ['home','discover'].includes(state.view)&&!state.q.trim()&&!state.genre;}
function novelFiltersPanel(){
 let panel=document.getElementById('media-filters');
 /* 挂在 #media-home 之前：#library 在小说页是隐藏的，挂进去会连筛选面板一起藏掉。 */
 if(!panel){panel=document.createElement('div');panel.id='media-filters';panel.className='filter-panel';$('media-home').before(panel);}
 return panel;
}
function renderNovelFilters(){
 const panel=novelFiltersPanel();
 const active=state.media==='novel'&&!['history','favorites'].includes(state.view);
 const button=$('filter-toggle');button.hidden=!active;
 panel.hidden=!active||!filtersOpen;
 if(!active)return;
 button.setAttribute('aria-controls','media-filters');button.setAttribute('aria-expanded',String(filtersOpen));
 button.classList.toggle('open',filtersOpen);button.classList.toggle('has-selection',!!novelSourceId||!!state.genre);
 if(novelSources===null)loadNovelSources();
 const focused=panel.contains?.(document.activeElement)?document.activeElement:null;
 const focusGenre=focused?.dataset?.novelGenre,focusSource=focused?.dataset?.novelSource;
 const chip=(id,name)=>`<button type="button" class="filter-chip ${novelSourceId===id?'selected':''}" data-novel-source="${escapeHTML(id)}" aria-pressed="${novelSourceId===id}">${escapeHTML(name)}</button>`;
 const body=novelSources===null?'<span class="reading-muted motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在读取源…</span>':novelSources.length?novelSources.map(source=>chip(source.id,source.name)).join(''):'<p class="reading-home-empty">还没有导入小说源。管理员可在后台「小说源」导入 Legado JSON。</p>';
 const genreChip=(name,text)=>{const on=state.genre===name;return `<button type="button" class="filter-chip ${on?'selected':''}" data-novel-genre="${escapeHTML(name)}" aria-pressed="${on}">${escapeHTML(text)}</button>`;};
 panel.innerHTML=`<div class="filter-row"><span class="filter-label">来源</span><div class="filter-options comic-category-options" role="group" aria-label="按小说源筛选">${chip('','全部源')}${body}</div></div><div class="filter-row"><span class="filter-label">题材</span><div class="filter-options comic-category-options" role="group" aria-label="按小说题材筛选">${genreChip('','不限题材')}${NOVEL_GENRES.map(name=>genreChip(name,name)).join('')}</div></div>`;
 if(focused&&!panel.hidden){const sourceFocused=focusSource!==undefined;const replacement=Array.from(panel.querySelectorAll(sourceFocused?'[data-novel-source]':'[data-novel-genre]')).find(node=>sourceFocused?node.dataset.novelSource===focusSource:node.dataset.novelGenre===focusGenre);(replacement||button).focus({preventScroll:true});}
}
/* 搜索/题材结果：一次跨源检索后整体渲染，不翻页（Legado 源只返回首批结果）。 */
function scheduleNovelSearch(query=state.q.trim()){
 const q=String(query||'').trim(),box=$('novel-results');if(!box)return;
 const version=++novelSearchVersion;
 const current=()=>version===novelSearchVersion&&state.media==='novel'&&$('novel-results')===box;
 if(!q){box.innerHTML='';box.setAttribute('aria-busy','false');const empty=$('novel-search-note');if(empty)empty.textContent='';return;}
 box.setAttribute('aria-busy','true');
 box.innerHTML=comicLoadingCards();
 const note=$('novel-search-note');if(note)note.textContent='';
 const params=new URLSearchParams({q});if(novelSourceId)params.set('source',novelSourceId);
 request('/api/novel/search?'+params,{signal:AbortSignal.timeout(30000)}).then(data=>{
  if(!current())return;
  const items=Array.isArray(data.items)?data.items:[];
  readingCatalogWarnings=[...(data.warnings||[]),...(data.errors||[])];
  readingSourceCount=novelSourceId?1:(novelSources?novelSources.length:null);
  /* 一条都没有、同时每个源都报错：这是「源暂时不可用」，不能说成「没找到」。 */
  if(!items.length&&(data.errors||[]).length){
   box.innerHTML=`<div class="reading-empty"><p>来源暂时不可用：${escapeHTML(String(data.errors[0]))}</p><button class="filter-chip" type="button" data-novel-search-retry>重试</button></div>`;
   const retry=box.querySelector('[data-novel-search-retry]');
   if(retry)retry.onclick=()=>scheduleNovelSearch(q);
  } else {
   box.innerHTML=items.length?items.map((work,index)=>movieCard(work,index)).join(''):`<p class="reading-home-empty">没有找到匹配的小说。${readingCatalogWarnings.length?'部分来源暂时不可用。':'换个关键词试试。'}</p>`;
  }
  if(note)note.textContent=items.length?`${items.length} 部${readingCatalogWarnings.length?' · 部分来源不可用':''}`:'';
 }).catch(error=>{
  if(!current())return;
  box.innerHTML=`<p class="reading-home-empty">${escapeHTML(error.name==='TimeoutError'?'搜索超时，请重试。':error.message||'搜索失败，请重试。')}</p>`;
 }).finally(()=>{if(current())box.setAttribute('aria-busy','false');});
}
/* 个人书架：历史与收藏，和漫画首页同一套区块样式。 */
function loadNovelPersonal(){
 const host=$('novel-personal');if(!host||state.media!=='novel'||!isNovelHome())return;
 const owner=getUser()?.id||'guest';
 if(!novelPersonal||novelPersonal.owner!==owner)novelPersonal={owner,shelves:[{view:'history',name:'继续阅读'},{view:'favorites',name:'我的收藏'}]};
 const entry=novelPersonal;
 if(host.novelPersonalOwner!==owner){
  host.innerHTML=entry.shelves.map(shelf=>`<section class="shelf-section" aria-label="${shelf.name}"><div class="shelf-heading"><h2>${shelf.name}</h2><a class="shelf-view-all" href="${escapeHTML(pageURL({...state,view:shelf.view,q:'',source:''}))}" data-reading-view="${shelf.view}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${shelf.name}"></div><div class="comic-personal-status" role="status"></div></section>`).join('');
  host.novelPersonalOwner=owner;
 }
 const sections=host.querySelectorAll('.shelf-section');
 const current=()=>novelPersonal===entry&&(getUser()?.id||'guest')===owner&&state.media==='novel'&&isNovelHome()&&$('novel-personal')===host;
 const paint=(shelf,index)=>{
  if(!current())return;
  const section=sections[index],row=section.querySelector('.poster-row'),status=section.querySelector('.comic-personal-status');
  const html=(shelf.items||[]).map((work,i)=>movieCard(work,i,shelf.view==='history')).join('');
  if(row.novelPersonalHTML!==html){row.innerHTML=html;row.novelPersonalHTML=html;}
  row.setAttribute('aria-busy',String(!!shelf.loading));
  const note=shelf.error?`<p class="reading-home-empty">${escapeHTML(shelf.error)}</p><button class="filter-chip" type="button" data-personal-retry>重试加载</button>`:shelf.loading&&!shelf.items?'<p class="reading-home-empty motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在加载…</p>':!shelf.items?.length?`<p class="reading-home-empty">${shelf.view==='history'?'还没有阅读记录，打开小说详情后会自动记录。':'还没有收藏，喜欢的小说可以在详情中收藏。'}${owner==='guest'?'当前为访客，记录仅保存在此浏览器；登录后可随账号保存。':''}</p>`:'';
  if(status.novelPersonalHTML!==note){status.innerHTML=note;status.novelPersonalHTML=note;const retry=status.querySelector('[data-personal-retry]');if(retry)retry.onclick=()=>{shelf.error=null;shelf.loaded=false;loadNovelPersonal();};}
 };
 entry.shelves.forEach((shelf,index)=>{
  if(!shelf.loaded&&!shelf.loading&&!shelf.error){
   shelf.loading=true;shelf.error=null;
   readingUI.getLibrary('novel',{favorite:shelf.view==='favorites'}).then(data=>{
    if(novelPersonal!==entry||(getUser()?.id||'guest')!==owner)return;
    shelf.items=(data.items||[]).filter(work=>work.channel==='novel').slice(0,20);shelf.loaded=true;
   }).catch(error=>{if(novelPersonal===entry)shelf.error=error.message||'加载失败，请重试。';}).finally(()=>{shelf.loading=false;paint(shelf,index);});
  }
  paint(shelf,index);
 });
}
function renderNovel(){
 if(grid?.active)grid.suspend();
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=true;$('media-home').hidden=false;
 /* 与漫画一致：导航 tab 直接不出现。 */
 $('reading-navigation').hidden=true;
 const home=isNovelHome();
 const comicPanel=document.getElementById('comic-filters');if(comicPanel)comicPanel.hidden=true;
 $('search-form').hidden=false;$('search').placeholder='搜索小说、作者';$('search').setAttribute('aria-label','搜索小说、作者');
 if(document.activeElement!==$('search'))$('search').value=state.q;
 $('clear-search').hidden=!state.q;$('filters').hidden=true;
 document.body.classList.remove('cinema-home','comic-home');document.body.classList.add('media-page');document.body.classList.toggle('subpage',!home);
 const skip=document.querySelector('.skip-link');if(skip)skip.href='#media-home';
 document.title=state.q?`搜索 ${state.q} · 小说 · 映集`:state.genre?`${state.genre}小说 · 映集`:'小说 · 映集';
 if(novelSources===null||Date.now()-novelSourcesAt>60000)loadNovelSources();
 renderNovelFilters();
 const resultTitle=state.q.trim()?'搜索结果':state.genre?state.genre+'小说':'搜索结果';
 const key=JSON.stringify([home,state.q.trim(),state.genre||'',novelSourceId]);
 const host=home?document.getElementById('novel-shelves'):document.getElementById('novel-results');
 if(novelPanelKey!==key||!host){
  novelPanelKey=key;
  /* 首页三段式与漫画一致：随机推荐 → 个人书架 → 题材货架；选了源就只看该源内容。 */
  $('media-home').innerHTML=home
   ? `<section id="novel-random" class="shelf-section" aria-label="随机推荐" hidden><div class="shelf-heading"><h2>随机推荐</h2><div class="comic-random-actions"><button class="filter-chip" type="button" data-novel-random-pause aria-pressed="false">暂停</button><button class="filter-chip" type="button" data-novel-random-next>换一批</button></div></div><div class="poster-row" tabindex="0" role="group" aria-label="随机推荐"></div><div class="comic-personal-status" data-novel-random-status role="status" aria-live="polite"></div></section>${novelSourceId?'':'<div id="novel-personal"></div>'}<div id="novel-shelves" aria-busy="false"></div>`
   : `<section class="shelf-section" aria-labelledby="novel-result-title"><div class="shelf-heading"><h2 id="novel-result-title">${escapeHTML(resultTitle)}</h2><span id="novel-search-note" class="shelf-view-all"></span></div><div id="novel-results" class="comic-result-grid novel-result-grid" aria-busy="false"></div></section>`;
 }
 if(home){novelSearchVersion++;loadNovelPersonal();scheduleNovelHome();}
 else scheduleNovelSearch(state.q.trim()||state.genre);
}

/* ---------- 小说首页：随机推荐 + 题材货架，逻辑与漫画首页一一对应 ---------- */
function initNovelRandomMotion(host,row){
 if(novelRandomMotion?.row===row)return;
 novelRandomMotion?.destroy();
 const button=host.querySelector('[data-novel-random-pause]');
 if(!button||typeof requestAnimationFrame!=='function'||typeof ResizeObserver==='undefined')return;
 const cards=Array.from(row.children),media=window.matchMedia('(prefers-reduced-motion: reduce)'),listeners=[];
 let frame=null,last=null,offset=0,total=0,positions=[],widths=[],eligible=false,manual=false,hover=row.matches?.(':hover')||false,focused=row.contains(document.activeElement),touch=false,staticMode=true,disposed=false,gesture=null,suppressClick=false;
 const listen=(target,event,fn)=>{target.addEventListener(event,fn);listeners.push(()=>target.removeEventListener(event,fn));};
 const stop=()=>{if(frame!==null)cancelAnimationFrame(frame);frame=null;last=null;};
 const reset=()=>{for(const card of cards){card.style.transform='';card.style.willChange='';}row.classList.remove('is-moving');};
 const draw=()=>{for(let i=0;i<cards.length;i++){const x=((positions[i]-offset+widths[i])%total+total)%total-widths[i];cards[i].style.transform=`translate3d(${x-positions[i]}px,0,0)`;}};
 const tick=time=>{frame=null;if(disposed)return;if(last!==null)offset=(offset+Math.min(time-last,64)*.028)%total;last=time;draw();frame=requestAnimationFrame(tick);};
 const sync=()=>{
  stop();
  const stationary=media.matches||!eligible;
  if(stationary&&!staticMode){reset();row.scrollLeft=Math.min(offset,Math.max(0,row.scrollWidth-row.clientWidth));staticMode=true;}
  if(!stationary&&staticMode){offset=row.scrollLeft;row.scrollLeft=0;staticMode=false;row.classList.add('is-moving');draw();}
  const paused=manual||hover||focused||touch||document.hidden||media.matches||!eligible;
  button.disabled=media.matches||!eligible;button.textContent=media.matches?'已减少动态效果':!eligible?'无需滚动':manual?'继续':'暂停';button.setAttribute('aria-pressed',String(manual));
  for(const card of cards)card.style.willChange=paused?'':'transform';
  if(!paused)frame=requestAnimationFrame(tick);
 };
 const measure=()=>{
  stop();reset();staticMode=true;
  const gap=parseFloat(getComputedStyle(row).columnGap)||0;
  widths=cards.map(card=>card.getBoundingClientRect().width+gap);total=widths.reduce((sum,width)=>sum+width,0);
  let x=0;positions=widths.map(width=>{const start=x;x+=width;return start;});
  const style=getComputedStyle(row),visible=row.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0);
  eligible=cards.length>1&&total-Math.max(...widths)>visible+1;
  offset=0;sync();
 };
 const session={row,destroy(){if(disposed)return;disposed=true;stop();observer.disconnect();listeners.forEach(remove=>remove());reset();button.onclick=null;if(novelRandomMotion===session)novelRandomMotion=null;}};
 const observer=new ResizeObserver(measure);observer.observe(row);cards.forEach(card=>observer.observe(card));
 button.onclick=()=>{manual=!manual;sync();};
 listen(row,'pointerenter',event=>{if(event.pointerType!=='touch'){hover=true;sync();}});
 listen(row,'pointerleave',()=>{hover=false;sync();});
 listen(row,'keydown',event=>{if(staticMode&&['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();row.scrollLeft+=event.key==='ArrowRight'?120:-120;}});
 listen(row,'dragstart',event=>event.preventDefault());
 listen(row,'focusin',()=>{focused=true;sync();});
 listen(row,'focusout',event=>{focused=row.contains(event.relatedTarget);sync();});
 listen(row,'pointerdown',event=>{touch=true;suppressClick=false;gesture={id:event.pointerId,x:event.clientX,y:event.clientY,start:offset,dragged:false};sync();});
 listen(window,'pointermove',event=>{
  if(!gesture||gesture.id!==event.pointerId||staticMode)return;
  const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
  if(!gesture.dragged&&(Math.abs(dx)<6||Math.abs(dx)<Math.abs(dy)))return;
  gesture.dragged=true;offset=((gesture.start-dx)%total+total)%total;draw();
 });
 const release=()=>{if(gesture)suppressClick=gesture.dragged;gesture=null;touch=false;sync();};
 listen(window,'pointerup',release);listen(window,'pointercancel',release);listen(window,'blur',release);
 listen(row,'click',event=>{if(suppressClick&&event.detail!==0){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}});
 listen(document,'visibilitychange',sync);listen(media,'change',sync);
 listen(window,'pagehide',()=>session.destroy());
 novelRandomMotion=session;measure();
}
function paintNovelRandom(entry){
 const host=$('novel-random');if(!host||state.media!=='novel'||!isNovelHome())return;
 const random=entry?.random||{items:[],loading:false,error:null};
 const row=host.querySelector('.poster-row'),next=host.querySelector('[data-novel-random-next]');
 const html=random.items.map((work,i)=>movieCard(work,i)).join('');
 if(row&&row.novelRandomHTML!==html){
  novelRandomMotion?.destroy();row.innerHTML=html;row.novelRandomHTML=html;row.scrollLeft=0;
  /* 随机推荐是最可能被点的一排：空闲时按顺序把前几本的来源、目录、首章正文先取下来
     （间隔 1.2 秒，不跟首屏抢源站），点开时就不会是「目录转圈、正文也没出来」。 */
  const ids=[...row.querySelectorAll('[data-movie]')].map(el=>el.dataset.movie).filter(Boolean).slice(0,6);
  ids.forEach((id,index)=>setTimeout(()=>{if(state.media==='novel'&&isNovelHome())readingUI.prefetchWork(id);},900+index*1200));
 }
 if(row)initNovelRandomMotion(host,row);
 host.hidden=!random.items.length&&!random.loading;
 const status=host.querySelector('[data-novel-random-status]');
 const note=random.error?`<p class="reading-home-empty">${escapeHTML(random.error)}</p><button class="filter-chip" type="button" data-novel-random-retry>重试</button>`:'';
 if(status&&status.novelRandomHTML!==note){status.innerHTML=note;status.novelRandomHTML=note;const retry=status.querySelector('[data-novel-random-retry]');if(retry)retry.onclick=()=>{random.error=null;loadNovelRandom(entry);};}
 if(next){next.disabled=!!random.loading;next.onclick=()=>{if(random.loading)return;loadNovelRandom(entry,{fresh:true});};}
}
async function loadNovelRandom(entry,{fresh=false}={}){
 if(!entry)return;
 const version=novelHomeRequest,host=$('novel-random');
 const current=()=>version===novelHomeRequest&&state.media==='novel'&&isNovelHome()&&$('novel-random')===host;
 if(entry.random.loading)return;
 if(!fresh&&entry.random.items.length)return;
 entry.random.loading=true;entry.random.error=null;
 if(!entry.random.items.length)paintNovelRandom(entry);
 try{
  const params=new URLSearchParams({pageSize:'24'});if(novelSourceId)params.set('source',novelSourceId);
  const data=await request('/api/novel/browse?'+params,{signal:AbortSignal.timeout(30000)});
  if(!current())return;
  const items=Array.isArray(data.items)?data.items:[];
  entry.random.items=items;
  entry.random.warnings=(data.errors||[]).slice(0,2);
  if(!items.length)entry.random.error='随机推荐暂时没有内容，可在筛选里换个来源重试。';
 }catch(error){if(current())entry.random.error=error.name==='TimeoutError'?'随机推荐加载超时，请重试。':error.message||'随机推荐加载失败';}
 finally{entry.random.loading=false;if(current())paintNovelRandom(entry);}
}
function scheduleNovelHome(){
 const version=++novelHomeRequest;
 const source=novelSourceId||'';
 const box=$('novel-shelves');if(!box)return;
 const current=()=>version===novelHomeRequest&&state.media==='novel'&&isNovelHome()&&$('novel-shelves')===box;
 if(!novelHomeCache||novelHomeCache.source!==source)novelHomeCache={source,shelves:null,error:'',random:{items:[],loading:false,error:null}};
 const entry=novelHomeCache;
 /* 缓存已填满时只重画，不再打扰源站；打开筛选面板、切回首页都不会重新抓一遍。 */
 const ready=!!entry.shelves&&entry.shelves.length>0&&entry.shelves.every(shelf=>shelf.loaded||shelf.error);
 paintNovelRandom(entry);
 /* 随机推荐晚一步再请求：它直接吃刚抓好的题材货架，命中缓存就不用再打源站，
    首屏因此少两次真实搜索。 */
 if(entry.random.items.length)paintNovelRandom(entry);
 else setTimeout(()=>{if(current())loadNovelRandom(entry);},1200);
 if(!ready){box.setAttribute('aria-busy','true');box.innerHTML=comicLoadingCards();box.novelShelfRender=null;box.novelHomeHTML=null;}
 const allURL=genre=>escapeHTML(pageURL({...state,view:'categories',q:'',genre,source}));
 const paint=()=>{
  if(!current())return;
  if(!entry.shelves){
   box.setAttribute('aria-busy',String(!entry.error));
   const note=entry.error?`<p class="reading-home-empty">${escapeHTML(entry.error)}</p><button class="filter-chip" type="button" data-novel-home-retry>重试加载</button>`:'';
   if(box.novelHomeHTML!==note){box.innerHTML=note;box.novelHomeHTML=note;box.novelShelfRender=null;const retry=box.querySelector('[data-novel-home-retry]');if(retry)retry.onclick=()=>{if(!current())return;entry.error='';box.innerHTML=comicLoadingCards();load();};}
   return;
  }
  box.setAttribute('aria-busy','false');
  if(!entry.shelves.length){box.innerHTML='<p class="reading-home-empty">题材货架还没有内容，稍后会自动更新。</p>';box.novelShelfRender=null;box.novelHomeHTML=null;return;}
  /* 只重绘发生变化的货架：一次加载会陆续填满十几架，整块重画会让横向滚动位置和图片重来一遍。 */
  if(!box.novelShelfRender||box.novelShelfRender.shelves!==entry.shelves){
   box.innerHTML=entry.shelves.map(shelf=>`<section class="shelf-section" data-novel-shelf-genre="${escapeHTML(shelf.genre)}" aria-label="${escapeHTML(shelf.name)}"><div class="shelf-heading"><h2>${escapeHTML(shelf.name)}</h2><a class="shelf-view-all" href="${allURL(shelf.genre)}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${escapeHTML(shelf.name)}"></div><div class="comic-shelf-status"></div></section>`).join('');
   const sections=box.querySelectorAll('.shelf-section');
   box.novelHomeHTML=null;
   box.novelShelfRender={shelves:entry.shelves,rows:entry.shelves.map((shelf,i)=>({shelf,section:sections[i],row:sections[i]?.querySelector('.poster-row'),status:sections[i]?.querySelector('.comic-shelf-status'),html:null,signature:''}))};
  }
  for(const view of box.novelShelfRender.rows){
   if(!view||!view.shelf)continue;
   const shelf=view.shelf,signature=(shelf.loading?'L':'')+'|'+(shelf.error||'')+'|'+shelf.items.length;
   if(view.signature!==signature){
    view.signature=signature;
    const html=shelf.items.map((work,index)=>movieCard(work,index)).join('');
    if(view.html!==html){view.row.innerHTML=html;view.html=html;}
    view.row.setAttribute('aria-busy',String(!!shelf.loading));
    view.status.innerHTML=shelf.error?`<p class="reading-home-empty">${escapeHTML(shelf.error)}</p><button class="filter-chip" type="button" data-novel-shelf-retry="${escapeHTML(shelf.genre)}">重试</button>`:shelf.loading&&!shelf.items?'<p class="reading-home-empty motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在加载…</p>':'';
    const retry=view.status.querySelector('[data-novel-shelf-retry]');
    if(retry)retry.onclick=()=>{shelf.error='';shelf.loaded=false;loadShelf(shelf);};
   }
   /* 还没加载的货架要保留占位：整架 display:none 会让页面没有高度，
      懒加载的观察器永远等不到它进入视口。 */
   view.section.hidden=!shelf.items.length&&!!shelf.loaded&&!shelf.error;
  }
 };
 const loadShelf=async shelf=>{
  if(!current()||shelf.loaded||shelf.loading)return;
  shelf.loading=true;shelf.error='';paint();
  try{
   const params=new URLSearchParams({genre:shelf.genre});if(source)params.set('source',source);
   const data=await request('/api/novel/shelves?'+params,{signal:AbortSignal.timeout(30000)});
   if(!current())return;
   if(!Array.isArray(data.items))throw new Error('货架数据无效，请重试。');
   shelf.items=data.items.slice(0,12);shelf.loaded=true;
   /* 空架分两种：源报错就是不可用，没报错就是这类题材确实没有作品，别把后者说成故障。 */
   const failed=(data.errors||[]).length>0&&!shelf.items.length;
   if(failed)shelf.error='来源暂时不可用：'+String(data.errors[0]);
  }catch(error){if(!current())return;shelf.error=error.name==='TimeoutError'?'加载超时，请重试。':error.message||'读取失败';}
  finally{shelf.loading=false;if(current())paint();}
 };
 const load=async()=>{
  if(!current())return;
  try{
   const data=await request('/api/novel/shelves'+(source?'?source='+encodeURIComponent(source):''),{signal:AbortSignal.timeout(20000)});
   if(!current())return;
   const shelves=Array.isArray(data.shelves)?data.shelves:[];
   if(!shelves.length)throw new Error((data.errors||[])[0]||'还没有可用的小说来源。');
   /* 保留已加载过的货架内容，切回首页时不重新抓一遍。 */
   const previous=new Map((entry.shelves||[]).map(shelf=>[shelf.genre,shelf]));
   entry.shelves=shelves.map(item=>({genre:item.genre,name:item.name||item.genre,items:previous.get(item.genre)?.items||[],loaded:previous.get(item.genre)?.loaded||false,loading:false,error:''}));
   entry.error='';
  }catch(error){if(!current())return;entry.error=error.name==='TimeoutError'?'货架读取超时，请重试。':error.message||'货架读取失败';entry.shelves=null;}
  paint();
  /* 首屏只抓用户马上能看到的几架，其余滚到附近再抓：
     每架都是一次真实的源站搜索，一次全抓等于让首屏等十几秒。 */
  const pending=[],shelves=entry.shelves||[];
  let active=0,watched=null;
  const pump=()=>{
   while(current()&&active<3&&pending.length){
    const shelf=pending.shift();active++;
    loadShelf(shelf).finally(()=>{active--;if(current())pump();});
   }
  };
  const enqueue=shelf=>{
   if(!shelf||shelf.loaded||shelf.loading||shelf.error)return;
   if(pending.includes(shelf))return;
   pending.push(shelf);pump();
  };
  const rest=shelves.slice(3);
  shelves.slice(0,3).forEach(enqueue);
  if(rest.length){
   if(typeof IntersectionObserver==='function'){
    /* 提前 900px 开始加载：滚到这一架时它已经在填了。 */
    watched=new IntersectionObserver(items=>{
     if(!current()){watched?.disconnect();return;}
     for(const item of items){
      if(!item.isIntersecting)continue;
      const shelf=shelves.find(node=>node.genre===item.target.dataset.novelShelfGenre);
      if(shelf)enqueue(shelf);
      watched.unobserve(item.target);
     }
    },{rootMargin:'900px 0px'});
    box.querySelectorAll('.shelf-section[data-novel-shelf-genre]').forEach(section=>watched.observe(section));
   }else rest.forEach(enqueue);
  }
 };
 if(ready){paint();return;}
 load();
}
/* 源列表几乎不变：localStorage 存一份（跨标签页也有效），5 分钟内不再回源，
   超过 TTL 才丢弃。以前每次进页面都重新请求，下拉里就会先出现一次「正在读取源…」。 */
const COMIC_SOURCES_CACHE='yingji.comicSources.v3',COMIC_SOURCES_TTL=30*60*1000,COMIC_SOURCES_FRESH=5*60*1000;
function readComicSourcesCache(){
 if(typeof localStorage==='undefined')return null;
 try{const row=JSON.parse(localStorage.getItem(COMIC_SOURCES_CACHE)||'null');if(row&&Array.isArray(row.items)&&Date.now()-Number(row.t||0)<COMIC_SOURCES_TTL)return row;}catch{}
 return null;
}
function primeComicSources(){
 if(comicSources!==null)return true;
 const row=readComicSourcesCache();
 if(!row)return false;
 comicSources=row.items;comicSourcesAt=Number(row.t)||0;return true;
}
function loadComicSources({force=false}={}){
 primeComicSources();
 if(comicSourcesPromise)return comicSourcesPromise;
 if(!force&&comicSources&&Date.now()-comicSourcesAt<COMIC_SOURCES_FRESH)return Promise.resolve();
 comicSourcesPromise=(async()=>{
  try{
   const data=await request('/api/comic/sources');comicSources=data.items||[];comicSourcesAt=Date.now();
   try{localStorage.setItem(COMIC_SOURCES_CACHE,JSON.stringify({t:comicSourcesAt,items:comicSources}))}catch{}
  }catch{if(comicSources===null)comicSources=[];}
  finally{comicSourcesPromise=null;}
  if(state.media==='comic'&&!['history','favorites'].includes(state.view)){
   renderComicFilters();
  }
 })();return comicSourcesPromise;
}
function scheduleComicSearch(){
 cancelComicSearch();const q=state.q.trim(),source=comicSourceId,genre=state.genre||'',version=comicSearchVersion;
 const controller=comicSearchController=new AbortController();
 const box=$('comic-results');if(!box)return;
 const searchCacheKey='yingji.comicSearch.v2.'+JSON.stringify([q,source,genre]);
 let cachedItems=null;
 try{const cached=JSON.parse(sessionStorage.getItem(searchCacheKey));if(cached&&Date.now()-cached.t<30*24*60*60*1000&&Array.isArray(cached.items))cachedItems=cached.items;}catch{}
 const skeletonAt=Date.now();
 if(cachedItems)box.innerHTML=cachedItems.map((m,i)=>movieCard(m,i)).join('');
 else box.innerHTML=comicLoadingCards(60);
 box.setAttribute('aria-live','polite');box.setAttribute('aria-busy','true');
 const sentinel=$('comic-browse-sentinel');if(sentinel)sentinel.hidden=true;
 const title=$('comic-result-title');if(title)title.textContent='搜索结果';
 /* 只追加新命中的作品，轮询时不再整块重建 60 张卡片（这是搜索卡顿的主因）。 */
 const shown=new Set(cachedItems?cachedItems.map(m=>m.id):[]);let rendered=shown.size,hasResults=!!cachedItems,pollRounds=0;
 const current=()=>version===comicSearchVersion&&state.media==='comic'&&!controller.signal.aborted;
 let pendingSearch=false,skeletonScrollAt=0;
 /* pending 期间滚到列表底部就继续补一排骨架，避免底部只剩一行「加载中」文字。 */
 const onSkeletonScroll=()=>{
  if(!current()||!pendingSearch)return;
  const now=performance.now();
  if(now-skeletonScrollAt<250)return;
  const se=document.scrollingElement;
  if(se.scrollHeight-(window.scrollY+innerHeight)>800)return;
  skeletonScrollAt=now;
  box.insertAdjacentHTML('beforeend',comicLoadingCards(12));
 };
 window.addEventListener('scroll',onSkeletonScroll,{passive:true,signal:controller.signal});
 const poll=async()=>{
  try{
   const data=await request('/api/comic/search?'+new URLSearchParams({q,progressive:'1',...(source?{source}:{}),...(genre?{genre}:{})}),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
   if(!current())return;
   const items=data.items||[],note=$('comic-search-note');
   pendingSearch=data.pending===true;
   /* 接口命中缓存时骨架会一闪而过；首屏至少保留约 320ms，保证占位可见。 */
   if(items.length&&!hasResults){
    const wait=320-(Date.now()-skeletonAt);
    if(wait>0)await new Promise(r=>setTimeout(r,wait));
    if(!current())return;
   }
   box.setAttribute('aria-busy',String(data.pending===true));
   if(note){note.textContent=[shown.size?`${shown.size} 部`:'',data.cached?'缓存结果':data.pending?`${shown.size?'其余 ':''}${data.completed||0}/${data.total||0} 个源仍在补充…`:data.errors?.length?`${data.errors.length} 个源暂不可用`:''].filter(Boolean).join(' · ');note.title=[...(data.errors||[]),...(data.warnings||[])].join('；');if(data.warnings?.length)note.textContent+=(note.textContent?' · ':'')+data.warnings.join('；');}
   if(items.length){
    const fresh=items.filter(m=>m?.id&&!shown.has(m.id));
    if(fresh.length){
     const skeletons=[...box.querySelectorAll('.comic-loading-card')];
     if(skeletons.length){
      const holder=document.createElement('div');
      holder.innerHTML=fresh.map((m,i)=>movieCard(m,rendered+i)).join('');
      const first=skeletons[0];
      while(holder.firstChild)box.insertBefore(holder.firstChild,first);
      for(let i=0;i<Math.min(fresh.length,skeletons.length);i++)skeletons[skeletons.length-1-i]?.remove();
     }else if(rendered)box.insertAdjacentHTML('beforeend',fresh.map((m,i)=>movieCard(m,rendered+i)).join(''));
     else box.innerHTML=fresh.map((m,i)=>movieCard(m,i)).join('');
     for(const work of fresh)shown.add(work.id);
     rendered+=fresh.length;
    }
    /* 源启停后服务端会重搜：最终结果里已经没有的作品（停用源）要从页面摘掉。 */
    if(!data.pending){
     const serverIds=new Set(items.map(m=>m.id));
     if([...shown].some(id=>!serverIds.has(id))){
      box.innerHTML=items.map((m,i)=>movieCard(m,i)).join('');
      shown.clear();for(const work of items)shown.add(work.id);rendered=items.length;
     }
    }
    try{sessionStorage.setItem(searchCacheKey,JSON.stringify({t:Date.now(),items:items.slice(0,60)}))}catch{}
    hasResults=true;
   }else if(!data.pending&&!shown.size){box.innerHTML=`<p class="reading-home-empty">没有搜到结果${data.errors?.length?'：'+escapeHTML(data.errors.join('；')):'，换个关键词或源再试。'}</p>`;}
   if(!data.pending){
    box.querySelectorAll('.comic-loading-card').forEach(el=>el.remove());
   }
   /* 还在等其余来源时，列表末尾保持骨架；滚到尾部会继续补。 */
   if(data.pending&&!box.querySelector('.comic-loading-card'))box.insertAdjacentHTML('beforeend',comicLoadingCards(12));
   if(data.pending){
    pollRounds++;
    if(pollRounds<COMIC_SEARCH_POLL_LIMIT)comicSearchTimer=setTimeout(poll,pollRounds<2?400:pollRounds<6?800:1200);
    else{
     pendingSearch=false;
     box.setAttribute('aria-busy','false');
     box.querySelectorAll('.comic-loading-card').forEach(el=>el.remove());
     const note=$('comic-search-note');
     if(note)note.textContent=shown.size?`${shown.size} 部 · 其余来源仍未返回，已显示当前结果`:'其余来源仍未返回，可稍后重试或选择单个源。';
    }
   }
  }catch(error){
   if(!current())return;
   pendingSearch=false;
   box.setAttribute('aria-busy','false');
   box.querySelectorAll('.comic-loading-card').forEach(el=>el.remove());
   if(!hasResults)box.innerHTML=`<p class="reading-home-empty">${escapeHTML(error.name==='TimeoutError'?'搜索请求超时，请重试或选择单个源。':error.message||'搜索失败')}</p>`;
   else{const note=$('comic-search-note');if(note)note.textContent='已保留当前结果，其余来源加载失败，请重试。';}
  }
 };
 poll();
}
/* 漫画浏览的窗口渲染：只把视口附近的卡片放进 DOM，滚动时再换窗口。
   这样取消 300 部上限后，加载几千部也不会把页面 DOM 和图片全部堆起来。 */
function renderComicWindow(box,entry){
 if(!box||!entry?.items||!box.clientWidth)return;
 box.classList.add('comic-virtual');
 const narrow=innerWidth<=800;
 const gap=narrow?16:Math.min(28,Math.max(16,innerWidth*0.015));
 const minW=narrow?120:Math.min(240,Math.max(140,innerWidth*0.112));
 const pad=box.clientWidth*(narrow?0.04:0.031)*2;
 const cols=Math.max(1,Math.floor((box.clientWidth-pad+gap)/(minW+gap)));
 const width=Math.max(0,(box.clientWidth-pad-gap*(cols-1))/cols);
 /* 优先用上一次实测的卡片高度：标题换行会让估算偏矮，误差在长列表里累积成滚动跳动。 */
 const estimatedCardHeight=width*1.5+76;
 const measuredCardHeight=Number(entry.window?.measuredCardHeight)||0;
 const cardHeight=measuredCardHeight||estimatedCardHeight,stride=cardHeight+gap;
 const total=entry.items.length,rows=Math.ceil(total/cols);
 const boxTop=box.getBoundingClientRect().top+window.scrollY;
 const first=Math.max(0,Math.floor((window.scrollY-boxTop)/stride)-3);
 const last=Math.min(rows,Math.ceil((window.scrollY+innerHeight-boxTop)/stride)+4);
 const start=first*cols,end=Math.min(total,last*cols);
 const top=first*stride,bottom=Math.max(0,(rows-last)*stride);
 const old=entry.window;
 if(old&&old.box===box&&old.start===start&&old.end===end&&old.total===total&&old.cols===cols&&old.stride===stride&&old.gap===gap&&old.boxWidth===box.clientWidth&&old.cache)return;
 /* 已加载的卡片节点缓存在 grid 里：离开视口只隐藏，滚回来直接复用，避免图片重新拉取。 */
 if(old&&old.box===box&&old.cols===cols&&old.stride===stride&&old.gap===gap&&old.boxWidth===box.clientWidth&&old.cache){
  const grid=box.querySelector('.comic-window-grid'),spacers=box.querySelectorAll('.comic-window-spacer');
  if(grid&&spacers.length===2){
   const cache=old.cache;
   for(let i=start;i<end;i++)if(!cache.has(i)){
    const holder=document.createElement('div');holder.innerHTML=movieCard(entry.items[i],i);
    const el=holder.firstElementChild;if(el)cache.set(i,el);
   }
   const frag=document.createDocumentFragment();
   for(const [i,el] of [...cache].sort((a,b)=>a[0]-b[0])){
    if(i>=start&&i<end)el.style.display='';
    else{
     el.style.display='none';
     /* 隐藏时若揭示动画还没播完，animationend 不会触发；这里直接标记，重新显示不重播。 */
     el.querySelectorAll('img.card-img-loaded').forEach(img=>img.classList.add('card-img-noanim'));
    }
    frag.append(el);
   }
   grid.append(frag);
   const CACHE_MAX=400;
   if(cache.size>CACHE_MAX){
    const center=(start+end)/2;
    for(const k of [...cache.keys()].sort((a,b)=>Math.abs(b-center)-Math.abs(a-center)).slice(0,cache.size-CACHE_MAX)){cache.get(k)?.remove();cache.delete(k);}
   }
   spacers[0].style.height=top+'px';
   spacers[1].style.height=bottom+'px';
   entry.window={...old,start,end,total,cache};
   return;
  }
 }
 box.innerHTML=`<div class="comic-window-spacer" style="height:${top}px"></div><div class="comic-window-grid" style="grid-template-columns:repeat(${cols},minmax(0,1fr));gap:${gap}px">${entry.items.slice(start,end).map((m,i)=>movieCard(m,start+i)).join('')}</div><div class="comic-window-spacer" style="height:${bottom}px"></div>`;
 const grid=box.querySelector('.comic-window-grid'),cache=new Map();
 if(grid)[...grid.children].forEach((el,i)=>cache.set(start+i,el));
 entry.window={box,start,end,total,cols,stride,gap,boxWidth:box.clientWidth,estimatedCardHeight,cache};
 /* 渲染后实测一次卡片高度：实测值供下次布局用，估算与真实的差不再累积。 */
 const card=box.querySelector('.movie-card');
 const measured=card?Math.round(card.getBoundingClientRect().height):0;
 if(measured>0)entry.window.measuredCardHeight=measured;
}
function scheduleComicBrowse({fresh=false}={}){
 cancelComicSearch();const source=comicSourceId,version=comicSearchVersion;
 const box=$('comic-results'),sentinel=$('comic-browse-sentinel'),message=$('comic-browse-message'),more=$('comic-browse-more');if(!box||!sentinel||!message||!more)return;
 const entry=comicBrowseEntry(source,{fresh});
 if(!entry.promise&&entry.hasMore&&Date.now()-entry.started>COMIC_CURSOR_TTL)resetComicBrowseCursor(entry);
 const session=comicBrowseSession={entry,loading:false,observer:null};
 const current=()=>comicBrowseSession===session&&version===comicSearchVersion&&state.media==='comic';
 const title=$('comic-result-title');
 if(title){const sourceName=comicSources?.find(item=>item.id===entry.source)?.name||'';title.textContent=entry.genre?entry.genre+' · 漫画':(entry.source?(sourceName||'该源')+(entry.mode==='explore'?' · 源推荐':' · 全部作品'):'全部漫画');}
 sentinel.hidden=false;
 const paint=()=>{
  if(!current())return;
  renderComicWindow(box,entry);
  if(!entry.items.length)box.innerHTML=entry.error?'<p class="reading-home-empty">推荐暂时无法加载，请重试。</p>':!entry.hasMore?`<p class="reading-home-empty">${entry.genre?'当前来源下没有可用的“'+escapeHTML(entry.genre)+'”漫画，可切换源、重置分类或重试。':entry.warnings.size?'暂时没有可用的源推荐，请重试或选择其他源。':'这个源没有提供推荐页，直接搜索漫画名或作者即可。'}</p>`:comicLoadingCards();
  const waiting=session.loading||entry.pending;box.setAttribute('aria-busy',String(waiting));more.hidden=waiting;more.disabled=waiting;
  const note=$('comic-search-note');if(note){note.textContent=[entry.items.length?`已加载 ${entry.items.length} 部`:'',entry.pending?`其余来源加载中 ${entry.completed}/${entry.total}`:'',entry.warnings.size?`${entry.warnings.size} 个源暂不可用`:''].filter(Boolean).join(' · ');note.title=[...entry.warnings].join('；');}
  if(entry.error){message.textContent=entry.error;more.hidden=false;more.disabled=false;more.textContent=entry.restart?'重新加载':'重试加载';return;}
  if(waiting){message.textContent=entry.pending?(entry.items.length?`已显示 ${entry.items.length} 部，其余来源仍在加载…`:'正在读取源推荐…'):(entry.items.length?'正在加载更多漫画…':'正在读取源推荐…');return;}
  if(entry.hasMore){message.textContent='下拉继续加载漫画';more.textContent='加载更多';}
  else{message.textContent=entry.items.length?(entry.note||(entry.warnings.size?'当前可用推荐已加载完，部分漫画源暂不可用。':'已经到底了，全部推荐已加载完。')):'';more.hidden=!entry.warnings.size;more.textContent='重新加载';}
 };
 /* 预取距离随实际每页高度自适应：桌面 6 列约 1700px，手机 2 列会更高，始终保留约两页缓冲。 */
 let pageHeight=0;
 const withinPrefetch=()=>{const rect=sentinel.getBoundingClientRect?.();if(!rect)return false;const extra=Number.isFinite(pageHeight)?pageHeight*2:0;return rect.top<=window.innerHeight+Math.max(COMIC_PREFETCH_PX,extra);};
 const load=async()=>{
  if(!current()||session.loading||!entry.hasMore||entry.error)return;
  const before=entry.items.length,heightBefore=box.scrollHeight||0;
  session.loading=true;session.observer?.disconnect();paint();
  await fetchComicBrowsePage(entry);
  if(!current())return;
  session.loading=false;paint();
  const grown=(box.scrollHeight||0)-heightBefore;
  if(grown>0)pageHeight=grown;
  if(entry.error)return;
  if(entry.pending){comicSearchTimer=setTimeout(load,400);return;}
  if(!entry.hasMore)return;
  session.observer?.observe(sentinel);
  /* 只要还在预取距离内就继续补下一页，一次把缓冲凑够；没有新增就停，避免空转。 */
  if(entry.items.length>before&&withinPrefetch())comicSearchTimer=setTimeout(load,0);
 };
 more.onclick=()=>{if(!current())return;if(entry.restart||!entry.hasMore){scheduleComicBrowse({fresh:true});return;}entry.error=null;load();};
 if(typeof IntersectionObserver!=='undefined'){
  session.observer=new IntersectionObserver(entries=>{if(!entry.pending&&entries.some(item=>item.isIntersecting))load();},{rootMargin:'0px 0px '+COMIC_PREFETCH_PX+'px 0px'});
 }
 /* The virtual window must follow scrolling and width changes, not just page fetches. */
 let layoutFrame=0,preserveAnchor=false;
 const relayout=()=>{
  layoutFrame=0;if(!current())return;
  const old=entry.window,top=box.getBoundingClientRect().top+window.scrollY,offset=window.scrollY-top;
  const anchor=preserveAnchor&&old?.stride&&old.total&&offset>0?{index:Math.min(entry.items.length-1,Math.floor(offset/old.stride)*old.cols),delta:offset%old.stride}:null;
  preserveAnchor=false;
  renderComicWindow(box,entry);
  if(!anchor||!entry.window)return;
  const target=top+Math.floor(anchor.index/entry.window.cols)*entry.window.stride+Math.min(anchor.delta,entry.window.stride-1);
  if(Math.abs(target-window.scrollY)>1)window.scrollTo({top:target,behavior:'instant'});
  renderComicWindow(box,entry);
 };
 const scheduleLayout=resize=>{
  preserveAnchor ||= resize;
  if(layoutFrame)return;
  if(typeof requestAnimationFrame==='function')layoutFrame=requestAnimationFrame(relayout);
  else relayout();
 };
 const onScroll=()=>{scheduleLayout(false);if(!session.observer&&!entry.pending&&withinPrefetch())load();};
 const onResize=()=>{scheduleLayout(true);if(!session.observer&&!entry.pending&&withinPrefetch())load();};
 window.addEventListener('scroll',onScroll,{passive:true});window.addEventListener('resize',onResize,{passive:true});
 session.cleanup=()=>{window.removeEventListener('scroll',onScroll);window.removeEventListener('resize',onResize);if(layoutFrame&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(layoutFrame);};
 paint();
 if(entry.items.length&&entry.scrollY>0)window.scrollTo({top:entry.scrollY,behavior:'instant'});
 if(entry.needsSync||entry.promise||entry.pending||(!entry.items.length&&entry.hasMore))comicSearchTimer=setTimeout(load,0);
 else if(!entry.error&&entry.hasMore)session.observer?.observe(sentinel);
}
function render(){
 syncURL();
 try{localStorage.setItem('yingji.media',state.media)}catch{}
 mediaWheel?.label();
 if(state.media==='comic'&&!['history','favorites'].includes(state.view)){if(grid?.active)grid.suspend();renderComic();return;}
 if(state.media==='novel'&&!['history','favorites'].includes(state.view)){cancelComicSearch();renderNovel();return;}
 cancelComicSearch();
 document.body.classList.remove('comic-home');
 const comicPanel=$('comic-filters');if(comicPanel)comicPanel.hidden=true;
 $('filter-toggle').setAttribute('aria-controls',state.media==='movie'?'filters':'media-filters');$('filter-toggle').classList.remove('has-selection');
 if(state.media!=='movie'){renderMedia();return;}
 $('reading-navigation').hidden=true;$('reading-navigation').querySelector('[data-reading-view="favorites"]').hidden=true;$('reading-navigation').querySelectorAll('[data-reading-view]').forEach(button=>{const active=button.dataset.readingView===state.view;button.classList.toggle('is-active',active);button.setAttribute('aria-current',active?'page':'false');});$('search').placeholder='搜索电影、英文名、导演';$('search').setAttribute('aria-label','搜索电影、英文名或导演');
 const isHistory=state.view==='history',isDiscover=state.view==='discover'&&!state.q.trim();
 if(isDiscover&&grid?.active)grid.suspend();
 $('spotlight').hidden=!isDiscover||!heroList.length;$('home-shelves').hidden=!isDiscover;$('library').hidden=isDiscover;$('media-home').hidden=true;
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('search-form').hidden=false;
 document.body.classList.remove('media-page');
 document.body.classList.toggle('cinema-home',isDiscover);document.body.classList.toggle('subpage',!isDiscover);
 document.querySelectorAll('[data-view]').forEach(a=>{a.classList.toggle('emby-tab-button-active',a.dataset.view===state.view);if(a.dataset.view===state.view)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 if(document.activeElement!==$('search'))$('search').value=state.q;$('clear-search').hidden=!state.q;
 const hint=$('search-form').querySelector('kbd');if(hint)hint.hidden=!!state.q;
 for(const key of ['region','language','sort'])$(key).value=state[key];
 const historyCount=$('history-count');if(historyCount){historyCount.textContent=watched.length;historyCount.hidden=!watched.length;}
 const label=channelNames[state.channel]||'';
 $('library-title').innerHTML=(isHistory?'历史记录':state.q?'搜索结果':label||'找到你的那一部')+'<span class="heading-dot">.</span>';
 $('section-kicker').textContent=isHistory?'YOUR PERSONAL FILM DIARY':state.q?'SEARCH THE COLLECTION':'A WORLD OF CINEMA';
 $('section-description').textContent=isHistory?'最近浏览过的作品，按时间留在这里。':state.q?`与“${state.q}”有关的电影、电视剧与动漫。`:'电影、动漫、电视剧，从一张海报开始，走进另一个世界。';
 $('collection-note').textContent=isHistory?'最近访问的故事，留在这里':'精挑细选，每一部都值得';$('history-actions').hidden=!isHistory||!watched.length;$('reset-filters').hidden=isHistory;
 $('sort-label').hidden=isHistory;const visible=filtersOpen&&!isDiscover;$('filters').hidden=!visible;$('filter-toggle').hidden=false;$('filter-toggle').setAttribute('aria-expanded',String(visible));$('filter-toggle').classList.toggle('open',visible);
 $('reset-filters').textContent='重置筛选 ↺';renderFilterState();syncURL();scheduleHero();
 document.querySelector('.skip-link').href=isDiscover?'#home-shelves':'#library';
 if(!detailId)document.title=isHistory?'历史记录 · 映集':state.q?`搜索 ${state.q} · 映集`:'映集 · 电影，值得相遇';
 if(isDiscover){renderShelves();if(!homeData&&!homeLoading&&!homeError)loadHome().catch(()=>{});}else loadLibrary();
}
let mediaHomeData=null,mediaHomeLoading=false,mediaHomeError=null;
/* 走阅读接口的频道（有来源、收藏与阅读进度）。 */
const MEDIA_READ_KEYS=['comic','novel'];
const MEDIA_DATA_KEYS=['comic','novel'];
async function loadMediaHome(){
 const media=state.media;mediaHomeLoading=true;mediaHomeError=null;
 try{
  const [recent,curated,history,favorites]=await Promise.all([
   request(`/api/reading/catalog?kind=${media}&sort=newest&pageSize=20`),
   request(`/api/reading/catalog?kind=${media}&pageSize=20`),
   readingUI.getLibrary(media).catch(()=>({items:[]})),
   readingUI.getLibrary(media,{favorite:true}).catch(()=>({items:[]})),
  ]);
  if(state.media!==media)return;
  const continueItems=history.items.filter(m=>m.readingState?.chapterId).slice(0,20);
  readingSourceCount=curated.sourceCount??null;
  mediaHomeData={media,shelves:[
   ...(continueItems.length?[['继续阅读',continueItems,'history']]:[]),
   ...(favorites.items.length?[['我的收藏',favorites.items.slice(0,20),'favorites']]:[]),
   [[media==='comic'?'最近更新':'最近加入'],recent.items,'categories'],
   [[media==='comic'?'全部漫画':'全部小说'],curated.items,'categories'],
  ]};
 }catch(error){if(state.media===media){mediaHomeError=error;mediaHomeData=null;}}
 finally{mediaHomeLoading=false;if(state.media===media&&!state.q.trim()&&state.view==='discover')render();}
}
function renderMediaHome(){
 const lib=MEDIA_LIBS[state.media],media=state.media;
 const fresh=mediaHomeData&&mediaHomeData.media===media;
 const shelves=fresh?mediaHomeData.shelves:[];
 const hero=`<div class="media-hero" style="--tile-accent:${lib.accent}"><div class="media-hero-inner"><span class="media-hero-icon" aria-hidden="true"><span class="material-icons-round">${lib.icon}</span></span><div><h1>${lib.name}</h1><p>${lib.tagline}</p></div></div></div>`;
 const sections=shelves.map(([name,items,view])=>`<section class="shelf-section" aria-label="${escapeHTML(name)}"><div class="shelf-heading"><a class="shelf-title-link" href="${pageURL({...state,media,view,q:''})}" data-reading-view="${view}"><h2>${escapeHTML(name)}</h2></a><a class="shelf-view-all" href="${pageURL({...state,media,view,q:''})}" data-reading-view="${view}" aria-label="查看全部${escapeHTML(name)}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${escapeHTML(name)}">${items.length?items.map((m,i)=>movieCard(m,i,view==='history')).join(''):`<p class="reading-home-empty">在上方搜索${lib.name}，找到作品后可选择来源开始阅读。</p>`}</div></section>`).join('');
 const status=mediaHomeError?'<div class="scroll-status" role="status"><button class="text-button" data-media-retry>重试加载</button></div>':!fresh?'<div class="scroll-status" role="status"><span class="motion-mark motion-mark-small" aria-hidden="true"></span><span>正在加载…</span></div>':'';
 return hero+sections+status;
}
function renderMediaFilters(){
 const vocab=MEDIA_FILTERS[state.media];if(!vocab)return;
 const rows=[
  ['分类','genre',vocab.genres],
  ['地区','region',vocab.areas],
 ];
 let panel=document.getElementById('media-filters');
 if(!panel){panel=document.createElement('div');panel.id='media-filters';panel.className='filter-panel';$('filters').before(panel);}
 let sourceRow='';
 if(state.media==='novel'){
  if(novelSources===null)loadNovelSources();
  const current=novelSourceId;
  const chip=(id,name)=>`<button type="button" class="filter-chip ${current===id?'selected':''}" data-novel-source="${escapeHTML(id)}" aria-pressed="${current===id}">${escapeHTML(name)}</button>`;
  const body=novelSources===null?'<span class="reading-muted motion-inline"><span class="motion-dot" aria-hidden="true"></span>正在读取源…</span>':novelSources.length?novelSources.map(source=>chip(source.id,source.name)).join(''):'<p class="reading-home-empty">还没有导入小说源。管理员可在后台「小说源」导入 Legado JSON。</p>';
  sourceRow=`<div class="filter-row"><span class="filter-label">来源</span><div class="filter-options comic-category-options" role="group" aria-label="按小说源筛选">${chip('','全部源')}${body}</div></div>`;
 }
 panel.innerHTML=sourceRow+rows.map(([label,key,values])=>{
  const current=String(state[key]||'');
  const chip=(value,text)=>`<button class="filter-chip ${current===value?'selected':''}" data-mfilter="${key}" data-value="${escapeHTML(value)}" aria-pressed="${current===value}">${escapeHTML(text)}</button>`;
  return `<div class="filter-row"><span class="filter-label">${label}</span><div class="filter-options" role="group" aria-label="${label}筛选">${chip('', '全部')}${values.map(v=>chip(v,v)).join('')}</div></div>`;
 }).join('');
 panel.hidden=!filtersOpen;
 if(state.media==='novel'){const button=$('filter-toggle');button.classList.toggle('has-selection',!!novelSourceId||!!state.genre||!!state.region);}
}
function renderMedia(){
 const lib=MEDIA_LIBS[state.media],media=state.media,hasData=MEDIA_DATA_KEYS.includes(media);
 $('reading-navigation').hidden=media==='comic'||!MEDIA_READ_KEYS.includes(media);$('reading-navigation').querySelector('[data-reading-view="favorites"]').hidden=false;
 $('reading-navigation').querySelectorAll('[data-reading-view]').forEach(button=>{const active=button.dataset.readingView===state.view;button.classList.toggle('is-active',active);button.setAttribute('aria-current',active?'page':'false');});
 const isDiscover=!state.q.trim()&&state.view==='discover';
 /* 小说：来源由后台导入，筛选与搜索都只认仍在启用列表里的源。 */
 if(media==='novel'){
  if(novelSources===null||Date.now()-novelSourcesAt>60000)loadNovelSources();
  if(novelSourceId&&novelSources&&!novelSources.some(source=>source.id===novelSourceId)){novelSourceId='';state.source='';novelSearchKey='';novelSearchResult=null;}
 }else if(novelSourceId){novelSourceId='';novelSearchKey='';novelSearchResult=null;}
 if(grid?.active)grid.suspend();
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=isDiscover;$('media-home').hidden=!isDiscover;
 $('search-form').hidden=false;
 $('search').placeholder=media==='comic'?'搜索漫画、作者':media==='novel'?'搜索小说、作者':'搜索电影、英文名、导演';
 $('search').setAttribute('aria-label',$('search').placeholder);
 if(document.activeElement!==$('search'))$('search').value=state.q;
 $('filter-toggle').hidden=false;$('clear-search').hidden=!state.q;
 $('filter-toggle').setAttribute('aria-expanded',String(filtersOpen));$('filter-toggle').classList.toggle('open',filtersOpen);
 document.body.classList.toggle('cinema-home',isDiscover);
 document.body.classList.toggle('media-page',isDiscover);
 document.body.classList.toggle('subpage',!isDiscover);
 document.querySelectorAll('[data-view]').forEach(a=>{const on=isDiscover&&a.dataset.view==='discover';a.classList.toggle('emby-tab-button-active',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 document.querySelector('.skip-link').href=isDiscover?'#media-home':'#library';
 if(isDiscover){
  if(!hasData){
   $('media-home').innerHTML=`
  <div class="media-hero" style="--tile-accent:${lib.accent}"><div class="media-hero-inner"><span class="media-hero-icon" aria-hidden="true"><span class="material-icons-round">${lib.icon}</span></span><div><h1>${lib.name}</h1><p>${lib.tagline}</p></div></div></div>
  ${(MEDIA_SHELVES[state.media]||[]).map(([name,icon])=>`<section class="shelf-section" aria-label="${name}"><div class="shelf-heading"><h2>${name}</h2></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${name}"><div class="media-empty-card"><span class="material-icons-round" aria-hidden="true">${icon}</span><p>这里还空着</p><small>内容收录后将展示在这里</small></div></div></section>`).join('')}`;
  }else{
   const stale=!mediaHomeData||mediaHomeData.media!==media;
   if(stale&&!mediaHomeLoading&&!mediaHomeError)loadMediaHome();
   $('media-home').innerHTML=renderMediaHome();
  }
 }else{
  $('movie-grid').innerHTML='';$('results-count').textContent='';$('library-status').innerHTML='';
  $('sort-tabs').hidden=true;$('sort-label').hidden=true;$('filters').hidden=true;$('history-actions').hidden=state.view!=='history';$('reset-filters').hidden=state.view==='history';
  if(hasData&&!['history','favorites'].includes(state.view))renderMediaFilters();
  $('empty-state').hidden=true;
  $('library-title').innerHTML=(state.view==='history'?'历史记录':state.view==='favorites'?'我的收藏':state.q?'搜索结果':lib.name+'库')+'<span class="heading-dot">.</span>';
  $('section-kicker').textContent=media==='comic'?'THE COMIC COLLECTION':media==='novel'?'THE NOVEL COLLECTION':'THE MEDIA COLLECTION';
  $('section-description').textContent=state.view==='history'?'最近浏览与阅读的作品，随时接着上次的章节读下去。':state.view==='favorites'?'喜欢的作品，收进自己的书架。':state.q?`与“${state.q}”有关的${lib.name}。`:`从一张封面开始，选择来源，开启阅读。`;
  $('collection-note').textContent='精挑细选，每一部都值得';
  loadLibrary();
 }
 syncURL();scheduleHero();
 if(!detailId)document.title=isDiscover?`${lib.name} · 映集`:state.q?`搜索 ${state.q} · ${lib.name} · 映集`:`${lib.name}库 · 映集`;
}
function historySummary(){
 const panel=$('history-summary');if(!panel)return;
 panel.hidden=state.view!=='history';if(panel.hidden)return;
 const lib=MEDIA_LIBS[state.media]||MEDIA_LIBS.movie;
 /* 历史页只保留频道按钮：标题与说明已移除，元素不存在时不再赋值。 */
 const title=$('history-summary-title');if(title)title.textContent=lib.name+'历史记录';
 const note=$('history-summary-note');if(note)note.textContent=account?'已登录 · 记录随账号保存到数据库，可跨设备查看':'访客模式 · 仅保存在此浏览器，登录后可保存账号记录';
 panel.setAttribute?.('aria-label',lib.name+'历史记录');
 /* 顶部分类按钮跟随当前频道：从哪个频道进历史，就默认停在哪个频道。 */
 const tabs=$('history-media-tabs');
 if(tabs){tabs.setAttribute?.('aria-label',lib.name+'历史记录分类');tabs.querySelectorAll('[data-history-media]').forEach(button=>{const on=button.dataset.historyMedia===state.media;button.classList.toggle('is-active',on);button.setAttribute('aria-selected',String(on));button.tabIndex=on?0:-1;});}
}
/* 历史页顶部频道切换：换频道后仍停在历史视图，退出筛选与搜索条件。 */
function switchHistoryMedia(media){
 if(!MEDIA_KEYS.includes(media)||media===state.media){if(media===state.media)window.scrollTo({top:0,behavior:'instant'});return;}
 navigatePage({...state,media,view:'history',q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated',source:''});
}
function renderResults(error){
 historySummary();
 if(!MEDIA_KEYS.includes(state.media))return;
 const status=grid?.status()||{count:0,loading:false,done:false};error=error||status.error;loading=status.loading;
 const isMedia=state.media!=='movie',lib=MEDIA_LIBS[state.media];
 $('movie-grid').setAttribute('aria-busy',String(loading));
 $('results-count').textContent=status.count?'已加载 '+status.count+' 部'+(isMedia||state.view==='history'?'':' · 片库 '+filterData.total+' 部'):loading?'正在加载…':error?'加载失败':'';
 $('empty-state').hidden=status.count>0||loading||!status.done&&!error;
 if(!$('empty-state').hidden)$('empty-state').innerHTML=!error&&state.view==='history'&&!state.q?'<h3>还没有历史记录</h3><p>打开作品详情后会自动记录。'+(account?'记录将随账号保存。':'当前访客记录仅保存在此浏览器。')+'</p><button class="btn btn-info" data-view="discover">去发现作品</button>':error?'<h3>暂时无法加载</h3><p>'+escapeHTML(error.message)+'</p><button class="btn btn-info" data-retry>重试</button>':`<h3>暂时没有找到匹配的${isMedia?lib.name:'作品'}</h3><p>可以调整搜索条件。</p><button class="btn btn-info" data-empty-action="reset">重置搜索</button>`;
 const firstLoad=loading&&!status.count;
 $('library-status').classList.toggle('is-initial-loading',firstLoad);
 $('library-status').innerHTML=error&&status.count?'<span>加载暂时中断</span><button class="text-button" data-retry>重试加载</button>':firstLoad?`<div class="library-loading-grid" aria-hidden="true">${comicLoadingCards(7)}</div><span class="sr-only">正在加载作品…</span>`:loading?'<span class="motion-mark motion-mark-small" aria-hidden="true"></span><span>正在加载更多…</span>':status.done&&status.count?'已经到底了':'';
 let readingNote=$('reading-catalog-note');if(!readingNote){readingNote=document.createElement('p');readingNote.id='reading-catalog-note';readingNote.className='reading-catalog-note';readingNote.setAttribute('role','status');$('movie-grid').before(readingNote);}
 readingNote.hidden=!isMedia;
 readingNote.textContent=isMedia?readingCatalogWarnings.map(w=>typeof w==='string'?w:w.message||w.error||'部分来源暂时不可用').join('；'):'';
 if(isMedia&&readingSourceCount===0&&!readingNote.textContent)readingNote.textContent='尚未接入在线阅读来源，请联系站点管理员。';
}
grid=new VirtualGrid({element:$('movie-grid'),renderItem:(movie,index)=>movieCard(movie,index,state.view==='history'),onState:()=>renderResults()});
function loadLibrary(){
 const filters={...state};
 /* 频道隔离：漫画/小说锁定当前频道；影视锁定影视三频道，不混入漫画/小说 */
 if(filters.media==='comic'||filters.media==='novel')filters.channel=filters.media;
 const query=libraryQuery(filters),isHistory=filters.view==='history';
 const readingMedia=MEDIA_READ_KEYS.includes(filters.media),personalReading=readingMedia&&(isHistory||filters.view==='favorites');
 if(filters.media==='movie'&&!filters.channel)query.set('channels','movie,tv,anime');
 const key=(readingMedia?'reading:'+(account?.id||'guest')+':'+filters.view+':':isHistory?'history:'+(account?.id||'guest')+':'+historyVersion+':':'catalog:')+query+(readingMedia&&filters.source?':source='+filters.source:'');
 $('movie-grid').classList.toggle('history-grid',state.view==='history');
 if(key!==libraryKey||!grid.active){
  grid.suspend();
  if(libraryKey&&$('movie-grid').getBoundingClientRect().top<0)$('library').scrollIntoView({block:'start',behavior:'instant'});
  libraryKey=key;
  readingCatalogWarnings=[];
  let personalItems;
  grid.activate(key,async(index,cursor,signal)=>{
   if(personalReading){
    if(!personalItems)personalItems=readingUI.getLibrary(filters.media,{favorite:filters.view==='favorites'}).then(data=>data.items.filter(m=>(!filters.q||[m.title,m.originalTitle,m.author,m.director].join(' ').normalize('NFKC').toLowerCase().includes(filters.q.normalize('NFKC').toLowerCase()))));
    const all=await personalItems;signal.throwIfAborted();return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};
   }
   if(isHistory){await loadHistoryCards();signal.throwIfAborted();const all=historyFiltered(filters);return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};}
   /* 小说搜索走漫画同款来源筛选：一次跨源检索后按本地分页渲染同一套卡片。 */
   if(filters.media==='novel'&&filters.q.trim()){
    const searchKey=[novelSourceId,filters.q.trim()].join('\u0000');
    if(novelSearchKey!==searchKey){novelSearchKey=searchKey;novelSearchResult=null;}
    if(!novelSearchResult){
     const p=new URLSearchParams({q:filters.q.trim()});if(novelSourceId)p.set('source',novelSourceId);
     novelSearchResult=request('/api/novel/search?'+p,{signal:AbortSignal.timeout(30000)}).then(data=>{
      if(state.media==='novel'){readingCatalogWarnings=[...(data.warnings||[]),...(data.errors||[])];readingSourceCount=novelSourceId?1:(novelSources?novelSources.length:null);}
      return Array.isArray(data.items)?data.items:[];
     }).catch(error=>{novelSearchKey='';novelSearchResult=null;throw error;});
    }
    const all=await novelSearchResult;signal.throwIfAborted();
    return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};
   }
   if(readingMedia){const p=new URLSearchParams(query);p.set('kind',filters.media);p.delete('channel');p.delete('channels');if(filters.media==='novel'&&filters.source)p.set('source',filters.source);if(cursor)p.set('cursor',cursor);const data=await request('/api/reading/catalog?'+p,{signal});if(!signal.aborted){readingCatalogWarnings=data.warnings||[];readingSourceCount=data.sourceCount??null;}return data;}
   const p=new URLSearchParams(query);if(cursor)p.set('cursor',cursor);return request('/api/movies?'+p,{signal});
  });
 }else grid.refresh();
 renderResults();
}
function renderShelves(){
 const historyItems=historyMovies.filter(m=>MOVIE_CHANNELS.includes(m.channel)).slice(0,20);
 const shelves=[{id:'history',name:'历史记录',history:true,items:historyItems},...(homeData?.shelves||[])];
 $('home-shelves').innerHTML=shelves.map((s,i)=>{
  const id='shelf-page-'+i,p=new URLSearchParams({view:s.history?'history':'categories'});
  if(s.media)p.set('media',s.media);
  for(const key of ['channel','genre','region','year'])if(s[key])p.set(key,s[key]);
  return `<section class="shelf-section" aria-labelledby="${id}-title"><div class="shelf-heading"><a class="shelf-title-link" href="${pageURL(readPageRoute('/?'+p).state)}" ${s.history?'data-view="history"':''}><h2 id="${id}-title">${escapeHTML(s.name)}</h2></a><a class="shelf-view-all" href="${pageURL(readPageRoute('/?'+p).state)}" ${s.history?'data-view="history"':''} aria-label="查看全部${escapeHTML(s.name)}">查看全部</a></div><div class="poster-row" id="${id}" data-drag-scroll tabindex="0">${s.items.length?s.items.map((m,j)=>movieCard(m,j,s.history)).join(''):'<p class="shelf-empty">还没有浏览记录。</p>'}</div></section>`;
 }).join('')+'<div id="home-sentinel" class="scroll-status" role="status">'+(homeError?'<button class="text-button" data-home-retry>重试加载</button>':homeLoading?'<span class="motion-mark motion-mark-small" aria-hidden="true"></span><span>正在加载更多…</span>':homeData?.hasMore?'':homeData?'已经到底了':'')+'</div>';
 homeObserver.disconnect();homeObserver.observe($('home-sentinel'));
}
const homeObserver=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)&&homeData?.hasMore&&!homeLoading&&!homeError&&!$('home-shelves').hidden)loadHome(homeData.nextOffset);},{rootMargin:'700px'});
async function loadHome(offset=0){
 if(homeLoading)return;homeLoading=true;homeError=null;if(homeData)renderShelves();
 try{const data=await request('/api/home?offset='+offset);homeOffset=offset;homeData=offset?{...data,shelves:[...homeData.shelves,...data.shelves]}:data;heroList=data.hero;heroIndex=Math.min(heroIndex,Math.max(0,heroList.length-1));if(!offset)preloadHeroes();renderHero();}
 catch(error){homeError=error;if(!homeData)throw error;}
 finally{homeLoading=false;if(homeData){render();}}
}
function related(m){return relatedLists.get(m.id)||[]}

function movieCard(m,i,showHistory=state.view==='history'){if(readingUI.isReading(m))return readingUI.card(m,i,showHistory);const w=watchedMap().get(m.id);return `<article class="movie-card" style="--delay:${Math.min(i,11)*22}ms"><a class="poster-link cardImageContainer" href="${escapeHTML(detailURL(m,state))}" data-movie="${escapeHTML(m.id)}" aria-label="查看${escapeHTML(m.title)}详情"><img src="${escapeHTML(localAsset(m.poster))}" alt="${escapeHTML(m.title)}海报" loading="lazy" width="400" height="600"><span class="poster-index">${String(m.order+1).padStart(2,'0')}</span>${w?'<span class="watched-badge" title="浏览过"><span class="material-icons-round" aria-hidden="true">done</span></span>':''}<span class="poster-overlay"><span><span class="material-icons-round" aria-hidden="true">info_outline</span>查看作品详情</span></span></a><a class="movie-title" href="${escapeHTML(detailURL(m,state))}" data-movie="${escapeHTML(m.id)}" title="${escapeHTML(m.title)}">${escapeHTML(m.title)}</a><p class="movie-meta"><span>${m.year}</span><i></i><span>${escapeHTML(channelNames[m.channel]||'电影')} · ${escapeHTML(m.genres[0]||'')}</span></p>${showHistory&&w?`<p class="movie-time">${new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(w.at)} · 浏览过</p><button class="text-button remove-record" data-remove="${escapeHTML(m.id)}" aria-label="移除${escapeHTML(m.title)}的历史记录">移除记录 ×</button>`:''}</article>`}
const backdropImg=$('backdrop-img');
/* 背景图加载失败先退到同片海报，再退到本地兜底图；轮播标题统一用文字，不再使用片名图。 */
backdropImg.addEventListener('error',()=>{const m=heroList[heroIndex],current=backdropImg.getAttribute('src'),fallback='/assets/hero-interstellar.jpg';if(m?.poster&&current!==localAsset(m.poster)){backdropImg.src=localAsset(m.poster);return}if(current!==fallback)backdropImg.src=fallback});
let heroImages=[];
function preloadHeroes(){heroImages=heroList.map(m=>{const img=new Image();img.decoding='async';img.src=localAsset(m.backdrop||m.poster||'');return img})}
function renderHero(){const m=heroList[heroIndex];if(!m)return;backdropImg.src=localAsset(m.backdrop||m.poster||'/assets/hero-interstellar.jpg');$('title').textContent=m.title;$('meta').innerHTML=[m.year,...m.genres.slice(0,2),`${m.runtime} 分钟`].map(x=>`<span class="meta-pill">${escapeHTML(x)}</span>`).join('');$('plot').textContent=m.summary;$('hero-detail').dataset.movie=m.id;$('slide-number').textContent=`${heroIndex+1} / ${heroList.length}`;$('carousel-dots').innerHTML=heroList.map((hm,i)=>`<button class="hero-dot ${i===heroIndex?'active':''}" data-slide="${i}" aria-label="精选电影：${escapeHTML(hm.title)}" aria-pressed="${i===heroIndex}"></button>`).join('');scheduleHero()}
function scheduleHero(){clearTimeout(heroTimer);$('hero-pause').setAttribute('aria-pressed',String(heroPaused));$('hero-pause').setAttribute('aria-label',heroPaused?'播放精选轮播':'暂停精选轮播');$('hero-pause').firstElementChild.textContent=heroPaused?'play_arrow':'pause';if(!heroPaused&&!document.hidden&&!$('spotlight').hidden&&!$('detail-dialog').open)heroTimer=setTimeout(()=>{heroIndex=(heroIndex+1)%heroList.length;renderHero()},8000)}
function renderDetail(m){
 if(readingUI.isReading(m)){readingUI.mountDetail(m);return;}
 const rating=Number(m.rating??m.imdbRating),runtime=Number(m.runtime)||0;
 const reading=m.channel==='comic'||m.channel==='novel';
 const duration=runtime?`${Math.floor(runtime/60)?Math.floor(runtime/60)+'小时':''}${runtime%60?runtime%60+'分钟':''}`:'时长暂未收录';
 const directors=String(m.director||'').split(/[、，,]/).map(name=>name.trim()).filter(Boolean);
 $('detail-body').innerHTML=`
  <div class="detail-backdrop ${m.backdrop?'':'detail-backdrop-poster'}"><picture><source media="(max-width: 640px)" srcset="${escapeHTML(localAsset(m.poster))}"><img src="${escapeHTML(localAsset(m.backdrop||m.poster))}" alt=""></picture></div>
  <div class="detail-layout">
   <img class="detail-poster" src="${escapeHTML(localAsset(m.poster))}" alt="${escapeHTML(m.title)}海报" width="400" height="600">
   <div class="detail-copy">
    <div class="detail-heading">
     <p class="detail-kicker">${reading?(m.channel==='comic'?'THE COMIC COLLECTION':'THE NOVEL COLLECTION'):'THE FILM COLLECTION'} · ${String(m.order+1).padStart(2,'0')}</p>
     <h2 id="detail-title">${escapeHTML(m.title)}</h2><p class="original-title">${escapeHTML(m.originalTitle)}</p>
    </div>
    <div class="detail-pills">${[m.year,...m.genres,...(runtime?[`${m.runtime} 分钟`]:[])].map(x=>`<span class="meta-pill">${escapeHTML(x)}</span>`).join('')}</div>
    <div class="detail-mobile-meta">${rating>0&&rating<=10?`<span class="detail-rating"><span aria-hidden="true">★</span> ${rating.toFixed(1)}</span>`:''}${m.year?`<span>${escapeHTML(m.year)}</span>`:''}${m.genres.length?`<span>${escapeHTML(m.genres.join(' / '))}</span>`:''}</div>
    <p class="detail-mobile-runtime">${reading?escapeHTML(directors[0]||''):`${escapeHTML(duration)}`}</p>
    <p class="detail-summary">${escapeHTML(m.summary)}</p>
    ${directors.length?`<section class="detail-credits" aria-labelledby="detail-credits-title"><h3 id="detail-credits-title">${reading?'作者':'演职人员'}</h3><div class="detail-credits-row">${directors.map(name=>`<article class="detail-credit"><div class="detail-credit-avatar" aria-hidden="true">${escapeHTML(Array.from(name)[0])}</div><p>${escapeHTML(name)}</p><small>${reading?'原作者':'导演'}</small></article>`).join('')}</div></section>`:''}
    ${reading?`<div class="watch-actions"><button class="btn btn-play" id="play-btn" data-play="${escapeHTML(m.id)}"><span class="material-icons-round" aria-hidden="true">menu_book</span>加入阅读记录</button></div>`:''}
   </div>
  </div>
  <section class="related-section"><h3>你可能也会喜欢</h3><div class="related-grid">${related(m).map(x=>`<a class="related-card" href="${escapeHTML(detailURL(x,state))}" data-movie="${escapeHTML(x.id)}"><img src="${escapeHTML(localAsset(x.poster))}" alt="${escapeHTML(x.title)}海报" loading="lazy" width="44" height="66"><span><strong>${escapeHTML(x.title)}</strong><small>${x.year} · ${escapeHTML(x.genres[0])}</small></span></a>`).join('')}</div></section>`;
/* 本站只做资料展示，不提供播放；阅读作品保留"加入阅读记录"入口。 */
const readingButton=$('play-btn');
if(readingButton)readingButton.addEventListener('click',async event=>{
 const button=event.currentTarget;button.disabled=true;
 try{if(await changeHistory('add',m.id)!==false)toast('已加入阅读记录');}
 finally{button.disabled=false;}
});
}

async function openDetail(id,hintWork=null){
 /* 同一作品的重复打开（点击 + 路由回调）直接忽略，避免详情壳被重建、来源自动选中被打断。 */
 if(id&&id===detailId&&$('detail-dialog').open)return;
 readingUI.unmountDetail();
 const version=++detailVersion,dialog=$('detail-dialog');if(!dialog.open)lastFocus=document.activeElement;
 hintWork=hintWork??(detailHint&&detailHint.id===id?detailHint.work:null);detailHint=null;
 detailId=id;
 /* 漫画/小说：点击即用列表内存中的作品直出详情壳——封面复用已加载的图片立即显示，
    资料与来源由 mountDetail 并行在后台加载、好了各自就位；不再多等 /api/movies 两个请求。 */
 if(hintWork&&readingUI.isReading(hintWork)){
  detailMovie=hintWork;readingUI.mountDetail(hintWork);
  if(!dialog.open)dialog.showModal();document.body.style.overflow='hidden';scheduleHero();
  dialog.scrollTop=0;document.title=`${hintWork.title} · 映集`;
  return;
 }
 const readingRoute=['comic','novel'].includes(readPageRoute(location.href).state.media);
 detailMovie=null;$('detail-body').innerHTML=`<div class="motion-loading motion-loading-detail" role="status"><span class="motion-mark" aria-hidden="true"></span><span>正在加载${readingRoute?'作品':'影片'}详情…</span></div>`;
 if(!dialog.open)dialog.showModal();document.body.style.overflow='hidden';scheduleHero();
 try{
  if(readingRoute){
   const data=await request('/api/reading/works/'+encodeURIComponent(id));
   if(version!==detailVersion||detailId!==id)return;
   if(!data.work)throw new Error('作品不存在');
   detailMovie=data.work;readingUI.mountDetail(data.work);dialog.scrollTop=0;document.title=`${data.work.title} · 映集`;
   return;
  }
  const [data,recommendations]=await Promise.all([request('/api/movies/'+encodeURIComponent(id)),request('/api/movies/'+encodeURIComponent(id)+'/related').catch(()=>({items:[]}))]);
  if(version!==detailVersion||detailId!==id)return;detailMovie=data.movie;relatedLists.clear();relatedLists.set(id,recommendations.items);renderDetail(data.movie);dialog.scrollTop=0;document.title=`${data.movie.title} · 映集`;
  if(MOVIE_CHANNELS.includes(data.movie.channel))changeHistory('add',id,{quiet:true});
 }catch(error){if(version!==detailVersion)return;$('detail-body').innerHTML=`<div class="empty-state"><h3>${readingRoute?'作品':'影片'}详情加载失败</h3><p>${escapeHTML(error.message)}</p><button class="btn btn-info" data-detail-retry>重试</button></div>`;}
}
function closeDetail(){readingUI.unmountDetail();detailVersion++;if($('detail-dialog').open)$('detail-dialog').close();detailId=null;detailMovie=null;scheduleHero();document.body.style.overflow='';lastFocus?.focus?.({preventScroll:true});document.title=state.q?`搜索 ${state.q} · ${MEDIA_LIBS[state.media].name} · 映集`:`${MEDIA_LIBS[state.media].name} · 映集`;}
function returnFromDetail(){
 if(history.state?.yingjiDetail){history.back();return;}
 closeDetail();history.replaceState({yingjiPage:true},'',pageURL(state));render();
}
function handleHash(){
 const id=readPageRoute(location.href).detailId;
 if(id){if(id!==detailId)openDetail(id);}else if($('detail-dialog').open)closeDetail();
}
function restorePageRoute(){
 clearTimeout(searchTimer);searchRouteEditing=false;
 const route=readPageRoute(location.href),changed=PAGE_KEYS.some(key=>state[key]!==route.state[key]);
 if(changed){rememberComicPage();cancelComicSearch();}
 restoringRoute=true;
 try{Object.assign(state,route.state);comicSourceId=state.source||'';novelSourceId=state.media==='novel'?(state.source||''):'';novelSearchKey='';novelSearchResult=null;if(changed){$('search').value=state.q;render();}handleHash();}
 finally{restoringRoute=false;}
}
function reset(){clearTimeout(searchTimer);Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render()}
function switchView(view){navigatePage({...state,view,q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});}
// 真实 href 可复制/新标签打开；普通站内点击走同一套页面状态。
document.addEventListener('click',event=>{
 const anchor=event.target.closest('a[href]');if(!anchor||event.defaultPrevented||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||anchor.target||anchor.hasAttribute('download')||anchor.matches('[data-movie],[data-view],[data-reading-view]'))return;
 const url=new URL(anchor.href,location.href);if(url.origin!==location.origin||!isPagePath(url.pathname)||url.hash)return;
 event.preventDefault();const route=readPageRoute(url);navigatePage(route.state);if(route.detailId){history.replaceState({...history.state,yingjiDetail:true},'',pageURL(route.state,{detailId:route.detailId}));handleHash();}
});
$('hero-pause').addEventListener('click',()=>{heroPaused=!heroPaused;scheduleHero()});document.addEventListener('visibilitychange',scheduleHero);
document.addEventListener('click',event=>{const target=event.target.closest('[data-reading-view]');if(!target||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();switchView(target.dataset.readingView);});
document.addEventListener('click',event=>{const retry=event.target.closest('[data-comic-genre-retry]');if(retry){retry.setAttribute('aria-busy','true');void loadComicShelfGenres({force:true});return;}});
document.addEventListener('click',event=>{const chip=event.target.closest('[data-comic-source]');if(!chip)return;comicSourceId=chip.dataset.comicSource||'';state.source=comicSourceId;const wantedGenre=state.genre,wantedSource=comicSourceId;syncURL();renderComic();if(wantedGenre)void (async()=>{/* 换源后按数据库题材列表异步校验：该源入库题材里没有（归一键也不同）就清掉；列表取不到时不误清。 */try{await loadComicShelfGenres();}catch{return;}if(comicSourceId!==wantedSource||state.genre!==wantedGenre)return;const genres=comicShelfGenreList();if(!genres.length)return;const key=comicGenreKey(wantedGenre);if(!genres.some(item=>comicGenreKey(item.genre)===key)){state.genre='';syncURL();renderComic();}})();});
document.addEventListener('click',event=>{const chip=event.target.closest('[data-novel-source]');if(!chip)return;novelSourceId=chip.dataset.novelSource||'';state.source=novelSourceId;novelSearchKey='';novelSearchResult=null;novelHomeCache=null;syncURL();window.scrollTo({top:0,behavior:'instant'});render();});document.addEventListener('click',event=>{
 const genre=event.target.closest('[data-comic-genre]');
 if(genre&&state.media==='comic'){state.genre=genre.dataset.comicGenre||'';filtersOpen=true;window.scrollTo({top:0,behavior:'instant'});render();return;}
});
document.addEventListener('click',event=>{
 const genre=event.target.closest('[data-novel-genre]');
 if(genre&&state.media==='novel'){state.genre=genre.dataset.novelGenre||'';filtersOpen=true;window.scrollTo({top:0,behavior:'instant'});syncURL();render();return;}
});
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-view],[data-history-media],[data-movie],[data-media-back],[data-media-retry],[data-mfilter],[data-channel],[data-region],[data-genre],[data-year],[data-language],[data-sort],[data-slide],[data-remove],[data-empty-action],[data-home-retry],[data-retry],[data-detail-retry]');if(!target)return;
 if(target.dataset.historyMedia){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();switchHistoryMedia(target.dataset.historyMedia)}
 else if(target.dataset.view){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();switchView(target.dataset.view)}
 else if('mediaBack' in target.dataset){state.q='';$('search').value='';render();window.scrollTo({top:0,behavior:'instant'})}
 else if('mediaRetry' in target.dataset){mediaHomeError=null;mediaHomeData=null;renderMedia()}
 else if('mfilter' in target.dataset){state[target.dataset.mfilter]=target.dataset.value;filtersOpen=true;render()}
 else if(target.dataset.movie){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();clearTimeout(searchTimer);searchRouteEditing=false;const id=target.dataset.movie,hint=readingUI.getWork?readingUI.getWork(id):null,img=target.querySelector('img');const go=()=>{if(readPageRoute(location.href).detailId===id)openDetail(id,hint);else{detailHint=hint?{id,work:hint}:null;history.pushState({yingjiPage:true,yingjiDetail:true},'',pageURL(state,{detailId:id}));handleHash();}};/* 视图过渡：海报从网格卡片平滑过渡到详情头；不支持的浏览器直接打开（封面仍秒显）。 *//* 详情直接打开：封面视图过渡与详情封面同名会互相顶掉（控制台 duplicate/aborted），
   而且全页截图在手机上很卡；这里改为瞬时打开 + 详情自身的淡入。 */go();}
 else if('homeRetry'in target.dataset){homeError=null;loadHome(homeData?.nextOffset||0)}
 else if('retry'in target.dataset){grid.retry();renderResults()}
 else if('detailRetry'in target.dataset){openDetail(detailId)}
 else if(target.dataset.remove){changeHistory('remove',target.dataset.remove)}
 else if(target.dataset.emptyAction==='reset')reset();
 else if('slide'in target.dataset){heroIndex=Number(target.dataset.slide);renderHero()}
 else{for(const key of ['channel','region','genre','year','language','sort'])if(key in target.dataset){state[key]=target.dataset[key];render();break}}
});
/* 悬停漫画/小说卡片即预取详情资料与来源列表（60 秒内复用）：点开时内容和来源基本就绪。 */
document.addEventListener('pointerover',event=>{const target=event.target.closest('[data-movie]');if(!target)return;const work=readingUI.getWork?readingUI.getWork(target.dataset.movie):null;if(work)readingUI.prefetchWork(work.id);});
function toggleFilters(){if(state.media==='comic'&&!['history','favorites'].includes(state.view)){filtersOpen=!filtersOpen;renderComicFilters();return;}if(state.media==='novel'&&!['history','favorites'].includes(state.view)){filtersOpen=!filtersOpen;renderNovelFilters();return;}if(state.view==='discover'&&!state.q.trim()){state.view='categories';filtersOpen=true}else filtersOpen=!filtersOpen;render()}
$('filter-toggle').addEventListener('click',toggleFilters);
document.addEventListener('click',e=>{
 const panels=[$('filters'),$('media-filters'),$('comic-filters')].filter(Boolean);
 if(!filtersOpen||panels.every(panel=>panel.hidden))return;
 if(panels.some(panel=>e.composedPath().includes(panel))||e.target.closest('#filter-toggle')||e.target.closest('#search-form')||e.target.closest('[data-comic-source]')||e.target.closest('[data-novel-source]'))return;
 filtersOpen=false;if(state.media==='comic'&&!['history','favorites'].includes(state.view))renderComicFilters();else render()
});
/* 历史页频道按钮支持左右方向键移动焦点，回车/空格切换。 */
const historyTabs=$('history-media-tabs');
historyTabs?.addEventListener('keydown',event=>{const step=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;if(!step)return;const buttons=[...historyTabs.querySelectorAll('[data-history-media]')];if(!buttons.length)return;const current=buttons.findIndex(button=>button.dataset.historyMedia===state.media);event.preventDefault();buttons[(Math.max(current,0)+step+buttons.length)%buttons.length].focus();});
initAuthUI();
mediaWheel=initMediaWheel({button:$('media-picker-btn'),libs:MEDIA_LIBS,getMedia:()=>state.media,onOpen:()=>{/* 长按展开频道选择时立即收起筛选下拉 */filtersOpen=false;const mp=document.getElementById('media-filters');if(mp)mp.hidden=true;const f=$('filters');if(f)f.hidden=true;const cp=$('comic-filters');if(cp)cp.hidden=true;const t=$('filter-toggle');t.setAttribute('aria-expanded','false');t.classList.remove('open');},setMedia:key=>{filtersOpen=false;navigatePage(key==='comic'?comicChannelPage():readPageRoute('/'+key).state)},goHome:()=>{filtersOpen=false;navigatePage(readPageRoute('/'+state.media).state)}});
/* 首页点击搜索框跳转到片库浏览，但不弹出筛选面板 */
$('search-form').addEventListener('click',e=>{
 if(e.target.closest('#clear-search')||e.target.closest('#filter-toggle'))return;
 if(state.view==='discover'&&!state.q.trim()){state.view='categories';filtersOpen=false;render()}
});
let searchTimer;
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);if(state.media==='comic')cancelComicSearch();const value=$('search').value;searchTimer=setTimeout(()=>{state.q=value.slice(0,100);syncURL({replace:searchRouteEditing});searchRouteEditing=true;render()},220)});
$('search-form').addEventListener('submit',e=>{e.preventDefault();clearTimeout(searchTimer);state.q=$('search').value.trim().slice(0,100);render()});
$('clear-search').addEventListener('click',()=>{clearTimeout(searchTimer);state.q='';$('search').value='';render();$('search').focus()});
for(const id of ['region','year','language','sort'])$(id).addEventListener('change',()=>{state[id]=$(id).value;render()});
$('custom-year').addEventListener('input',()=>{const v=$('custom-year').value;if(!v||/^\d{4}$/.test(v)&&Number(v)>=1889&&Number(v)<=2100){state.year=v;render()}});
$('custom-year').addEventListener('change',()=>{if(!$('custom-year').checkValidity()){$('custom-year').value=state.year;toast('请输入1889至2100之间的年份')}});
$('reset-filters').addEventListener('click',reset);$('hero-next').addEventListener('click',()=>{if(heroList.length){heroIndex=(heroIndex+1)%heroList.length;renderHero()}});
$('close-detail').addEventListener('click',returnFromDetail);$('detail-dialog').addEventListener('cancel',e=>{e.preventDefault();returnFromDetail()});
$('detail-dialog').addEventListener('click',e=>{if(e.target===$('detail-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)returnFromDetail()}});
let clearHistoryKind='movie';
$('clear-history').addEventListener('click',()=>{clearHistoryKind=state.media;$('confirm-title').textContent='清空'+MEDIA_LIBS[clearHistoryKind].name+'历史记录？';$('confirm-dialog').querySelector('p').textContent='只清空'+(account?'当前账号':'当前浏览器')+'的本频道历史与阅读进度，收藏仍保留。';$('confirm-dialog').showModal();});$('cancel-clear').addEventListener('click',()=>$('confirm-dialog').close());
$('confirm-clear').addEventListener('click',async()=>{const button=$('confirm-clear');button.disabled=true;try{if(MEDIA_READ_KEYS.includes(clearHistoryKind)){await readingUI.clearHistory(clearHistoryKind);render();toast('历史记录已清空，收藏仍保留');$('confirm-dialog').close();}else{const result=await changeHistory('clear');if(result!==false)$('confirm-dialog').close();}}catch(error){toast('清空失败：'+error.message);}finally{button.disabled=false;}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&filtersOpen&&!$('detail-dialog').open&&!$('confirm-dialog').open){filtersOpen=false;if(state.media==='comic'&&!['history','favorites'].includes(state.view))renderComicFilters();else if(state.media==='novel'&&!['history','favorites'].includes(state.view))renderNovelFilters();else render();$('filter-toggle').focus();}if(e.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!$('detail-dialog').open&&!$('confirm-dialog').open){e.preventDefault();$('search').focus()}if(e.key==='Escape'&&document.activeElement===$('search'))$('search').blur()});
window.addEventListener('hashchange',handleHash);
window.addEventListener('popstate',restorePageRoute);
function refreshHistory(){watchQueue=watchQueue.then(async()=>{await loadHistory();await loadHistoryCards();render();if(detailMovie&&!readingUI.isReading(detailMovie))renderDetail(detailMovie)}).catch(error=>toast('历史同步失败：'+error.message))}
window.addEventListener('storage',e=>{if(e.key===null||e.key==='yingji.reading.v1.'+(getUser()?.id||'guest'))refreshComicPersonal();if(e.key===KEY||e.key===null){if(!account)saveMirror(localRead(KEY));refreshHistory()}});
window.addEventListener('focus',()=>{if(state.media==='comic'&&isComicHome())refreshComicPersonal();if(account){grid?.cache.invalidate('reading:');libraryKey='';mediaHomeData=null;refreshHistory();}});
async function start(){
 try{
  const [data]=await Promise.all([request('/api/filters'),loadHistory(true).then(loadHistoryCards).catch(error=>toast('历史同步失败：'+error.message))]);
  filterData=data;buildFilters();if(!channelNames[state.channel])state.channel='';if(!['curated','newest','oldest','rating','title'].includes(state.sort))state.sort='curated';
  routeReady=true;render();handleHash();if(state.media==='movie')await loadHome();
 }catch(error){$('spotlight').hidden=true;$('library').hidden=false;$('home-shelves').hidden=true;loading=false;renderResults(error);$('empty-state').querySelector('[data-retry]')?.addEventListener('click',start,{once:true});}
}
start();
