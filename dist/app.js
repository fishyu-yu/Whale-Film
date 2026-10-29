import './drag-scroll.js';
import {readPageRoute,pageURL,detailURL,localAsset,isPagePath,PAGE_KEYS} from './page-router.js';
import {VirtualGrid} from './virtual-grid.js';
import {libraryQuery} from './query-cache.js';
import { initAuthUI, getUser, authHeaders } from './auth-ui.js';
import { initMediaWheel } from './media-wheel.js';
import { initReading } from './reading.js';
const $=id=>document.getElementById(id);
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const account=getUser();
const LEGACY_KEY='yingji.watched.v1', GUEST_KEY='yingji.watched.v2.guest';
const KEY=account?'yingji.watched.v2.user.'+account.id:GUEST_KEY;
function localRead(key){try{const v=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(v)?v.filter(x=>typeof x.id==='string'&&Number.isFinite(x.at)).slice(0,500):[]}catch{return []}}
function localWrite(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
let watched=localRead(KEY), historyMovies=[],historyLoadedKey='',historyVersion=0,watchQueue=Promise.resolve();
const MEDIA_KEYS=['movie','comic','novel','music'];
const MEDIA_LIBS={movie:{name:'影视',icon:'movie',count:'54 部作品',accent:'#4c7dd0',tagline:'光影之间，总有一个属于你的故事。'},comic:{name:'漫画',icon:'auto_stories',count:'100 部作品',accent:'#a06ad8',tagline:'每一话，都值得追更。'},novel:{name:'小说',icon:'menu_book',count:'100 部作品',accent:'#d09a4c',tagline:'文字的世界，比想象更深。'},music:{name:'音乐',icon:'library_music',count:'暂未收录',accent:'#4cbf9a',tagline:'旋律与节奏，即将上线。',square:true}};
const MEDIA_SHELVES={comic:[['继续阅读','history_edu'],['最近更新','update'],['全部漫画','collections_bookmark']],novel:[['继续阅读','history_edu'],['最近加入','fiber_new'],['全部小说','local_library']],music:[['最近加入','fiber_new'],['专辑','album'],['艺人','mic']]};
const initialRoute=readPageRoute(location.href);
const state={...initialRoute.state};
let routeReady=false,restoringRoute=false,searchRouteEditing=false;
// 旧地址只在启动时规范化，不用本地频道偏好覆盖明确的页面地址。
history.replaceState({...history.state,yingjiPage:true},'',pageURL(state,{detailId:initialRoute.detailId}));
const channelNames={movie:'电影',anime:'动漫',tv:'电视剧',comic:'漫画',novel:'小说'};
/* 漫画/小说/音乐各自独立的筛选词表 */
const MEDIA_FILTERS={
 comic:{genres:['耽美','恋爱','校园','霸总','都市','穿越','古风','玄幻','奇幻','科幻','灵异','动作','悬疑','冒险','搞笑','热血','恐怖','系统','逆袭','脑洞','复仇','真人','其它'],areas:['大陆','欧美','港台','日韩','国漫']},
 novel:{genres:['玄幻','仙侠','武侠','都市','历史','军事','悬疑','科幻','游戏','灵异','言情','古风','奇幻','现实','其它'],areas:['大陆','港台','日韩','欧美']},
 music:{genres:['流行','摇滚','民谣','电子','爵士','古典','说唱','金属','蓝调','乡村','原声','其它'],areas:['华语','欧美','日本','韩国','其它']},
};
const MOVIE_CHANNELS=['movie','tv','anime'];
let filterData={genres:[],regions:[],languages:[],total:0},heroList=[],heroIndex=0,homeData=null,homeOffset=0;
let heroTimer,heroPaused=matchMedia('(prefers-reduced-motion: reduce)').matches,lastFocus=null,detailId=null,detailMovie=null,detailVersion=0,toastTimer,filtersOpen=false;
let libraryKey='',loading=false,homeLoading=false,homeError=null;
let grid;
const relatedLists=new Map();
let mediaWheel=null;
let readingCatalogWarnings=[],readingSourceCount=null;
const readingUI=initReading({request,getUser,toast,onStateChange:()=>{mediaHomeData=null;libraryKey='';grid?.cache.invalidate('reading:');}});
function watchedMap(){return new Map(watched.map(w=>[w.id,w]))}
function toast(message){const element=$('toast'),parent=$('detail-dialog').open?$('detail-dialog'):document.body;if(element.parentElement!==parent)parent.append(element);element.textContent=message;element.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>element.classList.remove('visible'),3000)}
async function request(url,{method='GET',body,signal,keepalive=false}={}){
 const response=await fetch(url,{method,signal,keepalive,headers:authHeaders(body===undefined?{'Accept':'application/json'}:{'Content-Type':'application/json'}),body:body===undefined?undefined:JSON.stringify(body)});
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
 Object.assign(state,next);comicSourceId=state.source||'';$('search').value=state.q;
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
function changeHistory(action,id){
 const operation=watchQueue.then(async()=>{
  if(account){const url=action==='clear'?'/api/watched':'/api/watched/'+encodeURIComponent(id);const data=await request(url,{method:action==='add'?'PUT':'DELETE'});saveMirror(data.items);}
  else{
   const next=action==='clear'?[]:action==='remove'?watched.filter(w=>w.id!==id):[{id,at:Date.now()},...watched.filter(w=>w.id!==id)].slice(0,500);
   if(!localWrite(KEY,next))throw new Error('浏览器未允许保存记录');
   let pending=localRead('yingji.guest.pending');pending=action==='clear'?[]:action==='remove'?pending.filter(w=>w.id!==id):[{id,at:Date.now()},...pending.filter(w=>w.id!==id)].slice(0,500);
   localWrite('yingji.guest.pending',pending);localStorage.removeItem('yingji.guest.importId');saveMirror(next);
  }
  await loadHistoryCards();render();if(detailMovie)renderDetail(detailMovie);
  toast(action==='clear'?'观影历史已清空':action==='remove'?'已移除观影记录':'已加入观影历史');
 });
 watchQueue=operation.catch(()=>{});return operation.catch(error=>{toast('同步失败：'+error.message);return false});
}
async function loadHistoryCards(){
 const key=watched.map(w=>w.id).join('|');if(key===historyLoadedKey)return;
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
let comicSourcesPromise=null,comicPanelKey='',comicLastPage=null;
let comicCategories=null,comicCategoriesPromise=null,comicCategoriesError='';
function comicBrowseKey(source,genre=state.genre||''){return genre?JSON.stringify([source,genre]):source;}
function renderComicFilters(){
 const panel=$('comic-filters');if(!panel)return;
 const active=state.media==='comic'&&!['history','favorites'].includes(state.view);
 panel.hidden=!active||!filtersOpen;
 if(!active)return;
 const button=$('filter-toggle');button.hidden=false;button.setAttribute('aria-controls','comic-filters');button.setAttribute('aria-expanded',String(filtersOpen));button.classList.toggle('open',filtersOpen);button.classList.toggle('has-selection',!!state.genre||!!comicSourceId);
 const focused=typeof document!=='undefined'&&panel.contains?.(document.activeElement)?document.activeElement:null;
 const focusGenre=focused?.dataset?.comicGenre,focusSource=focused?.dataset?.comicSource;
 const selected=state.genre||'',categories=comicCategories||[];
 const chip=(id,name,sources=[])=>`<button type="button" class="filter-chip ${selected===id?'selected':''}" data-comic-genre="${escapeHTML(id)}" aria-pressed="${selected===id}" title="${escapeHTML(sources.map(id=>comicSources?.find(source=>source.id===id)?.name||id).join('、'))}">${escapeHTML(name)}</button>`;
 const options=chip('','不限类型')+categories.map(item=>chip(item.id,item.name,item.sources||[])).join('');
 panel.innerHTML=`<div class="filter-row"><span class="filter-label">来源</span><div class="filter-options comic-category-options" role="group" aria-label="按漫画源筛选">${comicSourceMarkup()}</div></div><div class="filter-row"><span class="filter-label">题材</span><div class="filter-options comic-category-options" role="group" aria-label="按漫画题材筛选">${options}</div></div>`;
 if(focused&&!panel.hidden){const sourceFocused=focusSource!==undefined;const replacement=Array.from(panel.querySelectorAll(sourceFocused?'[data-comic-source]':'[data-comic-genre]')).find(chip=>sourceFocused?chip.dataset.comicSource===focusSource:chip.dataset.comicGenre===focusGenre);(replacement&&!replacement.disabled?replacement:button).focus({preventScroll:true});}
 if(filtersOpen&&comicCategories===null&&!comicCategoriesPromise&&!comicCategoriesError)loadComicCategories();
}
function loadComicCategories(){
 if(comicCategoriesPromise)return comicCategoriesPromise;
 comicCategoriesError='';
 comicCategoriesPromise=(async()=>{
  try{const data=await request('/api/comic/categories',{signal:AbortSignal.timeout(60000)});comicCategories=Array.isArray(data.items)?data.items:[];}
  catch(error){comicCategoriesError=error.name==='TimeoutError'?'分类读取超时，请重试。':'分类读取失败：'+(error.message||'请重试。');}
  finally{comicCategoriesPromise=null;if(state.media==='comic')renderComicFilters();}
 })();return comicCategoriesPromise;
}
const comicBrowseCache=new Map(),COMIC_CACHE_TTL=30*60*1000,COMIC_CURSOR_TTL=4*60*1000;
function rememberComicPage(){
 if(state.media==='comic'&&!['history','favorites'].includes(state.view))comicLastPage={...state};
}
function comicChannelPage(){return comicLastPage?{...comicLastPage}:readPageRoute('/comic').state;}
function cancelComicSearch(){
 clearTimeout(comicSearchTimer);comicSearchVersion++;comicSearchController?.abort();comicSearchController=null;
 if(comicBrowseSession){const session=comicBrowseSession;session.entry.scrollY=window.scrollY||0;session.observer?.disconnect();session.cleanup?.();comicBrowseSession=null;}
}
function comicBrowseEntry(source,{fresh=false}={}){
 const genre=state.genre||'',key=comicBrowseKey(source,genre),now=Date.now();
 for(const [id,cached] of comicBrowseCache)if(now-cached.touched>COMIC_CACHE_TTL){cached.controller?.abort();comicBrowseCache.delete(id);}
 let entry=!fresh&&comicBrowseCache.get(key);
 if(!entry){
  comicBrowseCache.get(key)?.controller?.abort();
  entry={source,genre,items:[],ids:new Set(),cursors:new Set(),warnings:new Set(),cursor:null,pollCursor:null,pending:false,hasMore:true,error:null,restart:false,completed:0,total:0,scrollY:0,started:now,touched:now,promise:null,controller:null,box:null,rendered:0};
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
 const params=new URLSearchParams({pageSize:'24',progressive:'1',...(entry.source?{source:entry.source}:{}),...(entry.genre?{genre:entry.genre}:{}),...(cursor?{cursor}:{})});
 const operation=(async()=>{
  try{
   const data=await request('/api/comic/browse?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
   const pending=data.pending===true;
   if(!Array.isArray(data.items)||typeof data.hasMore!=='boolean'||(pending?(typeof data.pollCursor!=='string'||!data.pollCursor):(data.hasMore&&(typeof data.nextCursor!=='string'||!data.nextCursor||entry.cursors.has(data.nextCursor)))))throw new Error('推荐分页信息无效，请重试。');
   for(const item of data.items){if(!item?.id||entry.ids.has(item.id))continue;entry.ids.add(item.id);entry.items.push(item);}
   entry.pending=pending;entry.completed=data.completed||0;entry.total=data.total||0;
   if(pending){entry.pollCursor=data.pollCursor;entry.hasMore=true;}
   else{entry.pollCursor=null;entry.hasMore=data.hasMore;entry.cursor=data.nextCursor||null;if(entry.cursor)entry.cursors.add(entry.cursor);}
   for(const warning of data.errors||[])entry.warnings.add(warning);
   entry.error=null;entry.restart=false;entry.touched=Date.now();
  }catch(error){
   if(controller.signal.aborted)return;
   // 后端重启或游标过期时保留已显示内容，恢复游标后再续载，不用清屏等待。
   if((error.status===400||error.status===410)&&entry.items.length&&cursor){resetComicBrowseCursor(entry);entry.pending=true;}
   else{entry.error=(entry.items.length?'已保留当前漫画。':'')+(error.name==='TimeoutError'?'加载超时，请重试。':error.message||'读取推荐失败，请重试。');entry.restart=error.status===400||error.status===410;}
  }
 })();
 entry.promise=operation.finally(()=>{entry.promise=null;entry.controller=null;});return entry.promise;
}
const comicHeroCache=new Map();
function comicLoadingCards(){return Array.from({length:24},()=>'<div class="comic-loading-card" aria-hidden="true"><div></div><span></span><small></small></div>').join('');}
function comicSourceMarkup(){
 const sources=comicSources===null?'<span class="reading-muted">正在读取源…</span>':comicSources.length?comicSources.filter(source=>source.enabled!==false).map(source=>`<button type="button" class="filter-chip ${comicSourceId===source.id?'selected':''}" data-comic-source="${escapeHTML(source.id)}" aria-pressed="${comicSourceId===source.id}">${escapeHTML(source.name)}</button>`).join(''):'<p class="reading-home-empty">还没有导入漫画源。管理员可在后台「漫画源」导入 Venera 兼容脚本。</p>';
 return `<button type="button" class="filter-chip ${comicSourceId?'':'selected'}" data-comic-source="" aria-pressed="${!comicSourceId}">全部源</button>${sources}`;
}
function paintComicHero(items=[],{loading=false,shuffle=false}={}){
 const host=$('comic-hero');if(!host)return;
 const key=JSON.stringify([comicSourceId,state.q.trim(),state.genre||'']);
 let entry=comicHeroCache.get(key);
 if(!entry){entry={work:null,items:[],failed:new Set()};comicHeroCache.set(key,entry);}
 comicHeroCache.delete(key);comicHeroCache.set(key,entry);
 while(comicHeroCache.size>16)comicHeroCache.delete(comicHeroCache.keys().next().value);
 if(items.length&&entry.provisional){entry.work=null;entry.provisional=false;}
 const pool=items.length?items:entry.items.length?entry.items:comicBrowseCache.get(comicBrowseKey(comicSourceId))?.items||[];
 const candidates=pool.filter(work=>work?.id&&work.title&&/^(?:https?:\/\/|\/(?!\/)|assets\/)/i.test(work.poster||'')&&!/(?:^|\/)reading-cover\.svg(?:[?#]|$)/.test(work.poster)&&!entry.failed.has(work.id));
 entry.items=pool;
 if(shuffle||!entry.work||entry.failed.has(entry.work.id)){
  const choices=candidates.filter(work=>work.id!==entry.work?.id);
  entry.work=(choices.length?choices:candidates)[Math.floor(Math.random()*(choices.length||candidates.length))]||null;
  entry.provisional=!items.length;
 }
 const work=entry.work,signature=JSON.stringify([key,work?.id||'',work?.poster||'',!work&&loading]);
 if(host.comicHeroSignature===signature){const next=$('comic-hero-next');if(next)next.disabled=candidates.length<2;return;}
 host.comicHeroSignature=signature;
 host.setAttribute('aria-busy',String(!work&&loading));
 if(!work){
  host.className='comic-featured'+(loading?' is-loading':' is-empty');
  host.innerHTML=`<div class="comic-featured-copy"><span class="comic-featured-kicker">随手翻开一部</span>${loading?'<div class="comic-featured-skeleton-title" aria-hidden="true"></div><p role="status">正在挑选漫画…</p>':'<h1>暂时没有可展示的海报</h1><p>可以在下方搜索漫画，或选择其他漫画源。</p>'}</div><div class="comic-featured-poster-placeholder" aria-hidden="true"></div>`;
  return;
 }
 host.className='comic-featured';
 const image=escapeHTML(localAsset(work.poster)),title=escapeHTML(work.title),href=escapeHTML(detailURL(work,state));
 host.innerHTML=`<img id="comic-hero-backdrop" class="comic-featured-backdrop" src="${image}" alt="" decoding="async"><div class="comic-featured-copy"><span class="comic-featured-kicker">随手翻开一部</span><h1><a href="${href}" data-movie="${escapeHTML(work.id)}">${title}</a></h1><p>${escapeHTML([work.author||work.director,work.sourceName].filter(Boolean).join(' · ')||'从这一页，走进新的故事。')}</p><div class="comic-featured-actions"><a class="btn btn-play" href="${href}" data-movie="${escapeHTML(work.id)}">查看漫画</a><button id="comic-hero-next" class="btn btn-info" type="button" ${candidates.length<2?'disabled':''}>换一部</button></div></div><a class="comic-featured-poster" href="${href}" data-movie="${escapeHTML(work.id)}" aria-label="查看${title}详情"><img id="comic-hero-poster" src="${image}" alt="${title}海报" width="240" height="360" decoding="async" fetchpriority="high"></a>`;
 const next=$('comic-hero-next');if(next){next.disabled=candidates.length<2;next.onclick=()=>paintComicHero(entry.items,{shuffle:true});}
 const backdrop=$('comic-hero-backdrop');if(backdrop)backdrop.onerror=()=>{backdrop.hidden=true;};
 const poster=$('comic-hero-poster');if(poster)poster.onerror=()=>{if(host.comicHeroSignature!==signature)return;entry.failed.add(work.id);paintComicHero(entry.items,{loading});};
}
function renderComic(){
 rememberComicPage();cancelComicSearch();
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=true;$('media-home').hidden=false;
 $('reading-navigation').hidden=true;
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('search-form').hidden=false;$('search').placeholder='搜索漫画、作者';$('search').setAttribute('aria-label','搜索漫画、作者');
 if(document.activeElement!==$('search'))$('search').value=state.q;
 $('clear-search').hidden=!state.q;$('filters').hidden=true;renderComicFilters();
 document.body.classList.remove('cinema-home');document.body.classList.add('media-page','subpage');
 const skip=document.querySelector('.skip-link');if(skip)skip.href='#media-home';
 document.title=state.q?`搜索 ${state.q} · 漫画 · 映集`:'漫画 · 映集';
 const panelKey=JSON.stringify([comicSourceId,state.q.trim(),state.genre||'']);
 if(comicPanelKey!==panelKey||!$('comic-results')){
 comicPanelKey=panelKey;
 $('media-home').innerHTML=`<section id="comic-hero" class="comic-featured is-loading" aria-label="随机漫画推荐" aria-busy="true"></section>
  <section class="shelf-section" aria-labelledby="comic-result-title"><div class="shelf-heading"><h2 id="comic-result-title">${state.q?'搜索结果':'推荐'}</h2><span id="comic-search-note" class="shelf-view-all"></span></div><div id="comic-results" class="comic-result-grid" aria-busy="false"></div><div id="comic-browse-sentinel" class="comic-browse-status" hidden><span id="comic-browse-message" role="status" aria-live="polite" aria-atomic="true"></span><button id="comic-browse-more" type="button" class="filter-chip" hidden>加载更多</button></div></section>`;
 }
 paintComicHero([],{loading:true});
 if(comicSources===null)loadComicSources();
 if(state.q.trim())scheduleComicSearch();else scheduleComicBrowse();
}
function loadComicSources(){
 if(comicSourcesPromise)return comicSourcesPromise;
 comicSourcesPromise=(async()=>{
  try{const data=await request('/api/comic/sources');comicSources=data.items||[];}catch{comicSources=[];}
  finally{comicSourcesPromise=null;}
  if(state.media==='comic'&&!['history','favorites'].includes(state.view)){
   renderComicFilters();
  }
 })();return comicSourcesPromise;
}
function scheduleComicSearch(){
 cancelComicSearch();const q=state.q.trim(),source=comicSourceId,genre=state.genre||'',version=comicSearchVersion;
 const controller=comicSearchController=new AbortController();
 const box=$('comic-results');if(!box)return;box.innerHTML=comicLoadingCards();box.setAttribute('aria-live','polite');box.setAttribute('aria-busy','true');
 const sentinel=$('comic-browse-sentinel');if(sentinel)sentinel.hidden=true;
 const title=$('comic-result-title');if(title)title.textContent='搜索结果';
 let renderedIds='',hasResults=false;
 const current=()=>version===comicSearchVersion&&state.media==='comic'&&!controller.signal.aborted;
 const poll=async()=>{
  try{
   const data=await request('/api/comic/search?'+new URLSearchParams({q,progressive:'1',...(source?{source}:{}),...(genre?{genre}:{})}),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
   if(!current())return;
   const items=data.items||[],note=$('comic-search-note');
   box.setAttribute('aria-busy',String(data.pending===true));paintComicHero(items,{loading:data.pending===true});
   if(note){note.textContent=[items.length?`${items.length} 部`:'',data.pending?`已搜索 ${data.completed||0}/${data.total||0} 个源，继续搜索…`:data.errors?.length?`${data.errors.length} 个源暂不可用`:''].filter(Boolean).join(' · ');note.title=[...(data.errors||[]),...(data.warnings||[])].join('；');if(data.warnings?.length)note.textContent+=(note.textContent?' · ':'')+data.warnings.join('；');}
   if(items.length){
    const ids=items.map(m=>m.id).join(',');
    if(ids!==renderedIds){box.innerHTML=items.map((m,i)=>movieCard(m,i)).join('');renderedIds=ids;}
    hasResults=true;
   }else if(!data.pending){box.innerHTML=`<p class="reading-home-empty">没有搜到结果${data.errors?.length?'：'+escapeHTML(data.errors.join('；')):'，换个关键词或源再试。'}</p>`;}
   if(data.pending)comicSearchTimer=setTimeout(poll,500);
  }catch(error){
   if(!current())return;
   box.setAttribute('aria-busy','false');paintComicHero([]);
   if(!hasResults)box.innerHTML=`<p class="reading-home-empty">${escapeHTML(error.name==='TimeoutError'?'搜索请求超时，请重试或选择单个源。':error.message||'搜索失败')}</p>`;
   else{const note=$('comic-search-note');if(note)note.textContent='已保留当前结果，其余来源加载失败，请重试。';}
  }
 };
 poll();
}
function scheduleComicBrowse({fresh=false}={}){
 cancelComicSearch();const source=comicSourceId,version=comicSearchVersion;
 const box=$('comic-results'),sentinel=$('comic-browse-sentinel'),message=$('comic-browse-message'),more=$('comic-browse-more');if(!box||!sentinel||!message||!more)return;
 const entry=comicBrowseEntry(source,{fresh});
 if(!entry.promise&&entry.hasMore&&Date.now()-entry.started>COMIC_CURSOR_TTL)resetComicBrowseCursor(entry);
 const session=comicBrowseSession={entry,loading:false,observer:null};
 const current=()=>comicBrowseSession===session&&version===comicSearchVersion&&state.media==='comic';
 const title=$('comic-result-title');if(title)title.textContent=state.genre?state.genre+' · 漫画':'推荐';sentinel.hidden=false;
 const paint=()=>{
  if(!current())return;
  if(entry.box!==box||box.comicBrowseEntry!==entry){box.innerHTML=entry.items.map((m,i)=>movieCard(m,i)).join('');entry.box=box;box.comicBrowseEntry=entry;entry.rendered=entry.items.length;}
  else if(entry.items.length>entry.rendered){if(!entry.rendered)box.innerHTML='';box.insertAdjacentHTML('beforeend',entry.items.slice(entry.rendered).map((m,i)=>movieCard(m,entry.rendered+i)).join(''));entry.rendered=entry.items.length;}
  if(!entry.items.length)box.innerHTML=entry.error?'<p class="reading-home-empty">推荐暂时无法加载，请重试。</p>':!entry.hasMore?`<p class="reading-home-empty">${entry.genre?'当前来源下没有可用的“'+escapeHTML(entry.genre)+'”漫画，可切换源、重置分类或重试。':entry.warnings.size?'暂时没有可用的源推荐，请重试或选择其他源。':'这个源没有提供推荐页，直接搜索漫画名或作者即可。'}</p>`:comicLoadingCards();
  const waiting=session.loading||entry.pending;box.setAttribute('aria-busy',String(waiting));more.hidden=waiting;more.disabled=waiting;
  paintComicHero(entry.items,{loading:!entry.items.length&&entry.hasMore&&!entry.error});
  const note=$('comic-search-note');if(note){note.textContent=[entry.items.length?`已加载 ${entry.items.length} 部`:'',entry.pending?`其余来源加载中 ${entry.completed}/${entry.total}`:'',entry.warnings.size?`${entry.warnings.size} 个源暂不可用`:''].filter(Boolean).join(' · ');note.title=[...entry.warnings].join('；');}
  if(entry.error){message.textContent=entry.error;more.hidden=false;more.disabled=false;more.textContent=entry.restart?'重新加载':'重试加载';return;}
  if(waiting){message.textContent=entry.items.length?'已显示可用漫画，其余来源正在后台加载…':'正在读取源推荐…';return;}
  if(entry.hasMore){message.textContent='下拉继续加载漫画';more.textContent='加载更多';}
  else{message.textContent=entry.items.length?(entry.warnings.size?'当前可用推荐已加载完，部分漫画源暂不可用。':'已经到底了，全部推荐已加载完。'):'';more.hidden=!entry.warnings.size;more.textContent='重新加载';}
 };
 const load=async()=>{
  if(!current()||session.loading||!entry.hasMore||entry.error)return;
  session.loading=true;session.observer?.disconnect();paint();
  await fetchComicBrowsePage(entry);
  if(!current())return;
  session.loading=false;paint();
  if(entry.error)return;
  if(entry.pending)comicSearchTimer=setTimeout(load,400);
  else if(entry.hasMore)session.observer?.observe(sentinel);
 };
 more.onclick=()=>{if(!current())return;if(entry.restart||!entry.hasMore){scheduleComicBrowse({fresh:true});return;}entry.error=null;load();};
 if(typeof IntersectionObserver!=='undefined'){
  session.observer=new IntersectionObserver(entries=>{if(!entry.pending&&entries.some(item=>item.isIntersecting))load();},{rootMargin:'0px 0px 240px 0px'});
 }else{
  const check=()=>{if(!entry.pending&&sentinel.getBoundingClientRect().top<=window.innerHeight+240)load();};
  window.addEventListener('scroll',check,{passive:true});window.addEventListener('resize',check);
  session.cleanup=()=>{window.removeEventListener('scroll',check);window.removeEventListener('resize',check);};
 }
 paint();
 if(entry.items.length&&entry.scrollY>0)window.scrollTo({top:entry.scrollY,behavior:'instant'});
 if(entry.promise||entry.pending||(!entry.items.length&&entry.hasMore))comicSearchTimer=setTimeout(load,0);
 else if(!entry.error&&entry.hasMore)session.observer?.observe(sentinel);
}
function render(){
 syncURL();
 try{localStorage.setItem('yingji.media',state.media)}catch{}
 mediaWheel?.label();
 if(state.media==='comic'&&!['history','favorites'].includes(state.view)){if(grid?.active)grid.suspend();renderComic();return;}
 cancelComicSearch();
 const comicPanel=$('comic-filters');if(comicPanel)comicPanel.hidden=true;
 $('filter-toggle').setAttribute('aria-controls',state.media==='movie'?'filters':'media-filters');$('filter-toggle').classList.remove('has-selection');
 if(state.media!=='movie'){renderMedia();return;}
 $('reading-navigation').hidden=true;$('search').placeholder='搜索电影、英文名、导演';$('search').setAttribute('aria-label','搜索电影、英文名或导演');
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
 $('library-title').innerHTML=(isHistory?'我的观影历史':state.q?'搜索结果':label||'找到你的那一部')+'<span class="heading-dot">.</span>';
 $('section-kicker').textContent=isHistory?'YOUR PERSONAL FILM DIARY':state.q?'SEARCH THE COLLECTION':'A WORLD OF CINEMA';
 $('section-description').textContent=isHistory?'你观看过的作品都会留在这里。':state.q?`与“${state.q}”有关的电影、电视剧与动漫。`:'电影、动漫、电视剧，从一张海报开始，走进另一个世界。';
 $('collection-note').textContent=isHistory?'你的观影记忆，留在这里':'精挑细选，每一部都值得';$('history-actions').hidden=!isHistory||!watched.length;
 $('sort-label').hidden=isHistory;const visible=filtersOpen&&!isDiscover;$('filters').hidden=!visible;$('filter-toggle').hidden=false;$('filter-toggle').setAttribute('aria-expanded',String(visible));$('filter-toggle').classList.toggle('open',visible);
 $('reset-filters').textContent='重置筛选 ↺';renderFilterState();syncURL();scheduleHero();
 document.querySelector('.skip-link').href=isDiscover?'#home-shelves':'#library';
 if(!detailId)document.title=isHistory?'观影历史 · 映集':state.q?`搜索 ${state.q} · 映集`:'映集 · 电影，值得相遇';
 if(isDiscover){renderShelves();if(!homeData&&!homeLoading&&!homeError)loadHome().catch(()=>{});}else loadLibrary();
}
let mediaHomeData=null,mediaHomeLoading=false,mediaHomeError=null;
/* 走阅读接口的频道（有来源、收藏与阅读进度）；音乐只走作品库接口。 */
const MEDIA_READ_KEYS=['comic','novel'];
const MEDIA_DATA_KEYS=['comic','novel','music'];
async function loadMediaHome(){
 const media=state.media;mediaHomeLoading=true;mediaHomeError=null;
 try{
  if(media==='music'){
   const [recent,curated]=await Promise.all([
    request('/api/movies?channel=music&sort=newest&pageSize=20'),
    request('/api/movies?channel=music&pageSize=20'),
   ]);
   if(state.media!==media)return;
   mediaHomeData={media,shelves:[
    ...(curated.items.length?[['专辑推荐',curated.items,'categories']]:[]),
    ...(recent.items.length?[['最近加入',recent.items,'categories']]:[]),
   ]};
   return;
  }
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
 const sections=shelves.map(([name,items,view])=>`<section class="shelf-section" aria-label="${escapeHTML(name)}"><div class="shelf-heading"><a class="shelf-title-link" href="${pageURL({...state,media,view,q:''})}" data-reading-view="${view}"><h2>${escapeHTML(name)}</h2></a><a class="shelf-view-all" href="${pageURL({...state,media,view,q:''})}" data-reading-view="${view}" aria-label="查看全部${escapeHTML(name)}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${escapeHTML(name)}">${items.length?items.map((m,i)=>movieCard(m,i,view==='history')).join(''):`<p class="reading-home-empty">${state.media==='music'?'还没有收录音乐，收录后会出现在这里。':'在上方搜索'+lib.name+'，找到作品后可选择来源开始阅读。'}</p>`}</div></section>`).join('');
 const status=mediaHomeError?'<div class="scroll-status" role="status"><button class="text-button" data-media-retry>重试加载</button></div>':!fresh?'<div class="scroll-status" role="status">正在加载…</div>':'';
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
 panel.innerHTML=rows.map(([label,key,values])=>{
  const current=String(state[key]||'');
  const chip=(value,text)=>`<button class="filter-chip ${current===value?'selected':''}" data-mfilter="${key}" data-value="${escapeHTML(value)}" aria-pressed="${current===value}">${escapeHTML(text)}</button>`;
  return `<div class="filter-row"><span class="filter-label">${label}</span><div class="filter-options" role="group" aria-label="${label}筛选">${chip('', '全部')}${values.map(v=>chip(v,v)).join('')}</div></div>`;
 }).join('');
 panel.hidden=!filtersOpen;
}
function renderMedia(){
 const lib=MEDIA_LIBS[state.media],media=state.media,hasData=MEDIA_DATA_KEYS.includes(media);
 $('reading-navigation').hidden=!MEDIA_READ_KEYS.includes(media);
 $('reading-navigation').querySelectorAll('[data-reading-view]').forEach(button=>{const active=button.dataset.readingView===state.view;button.classList.toggle('is-active',active);button.setAttribute('aria-current',active?'page':'false');});
 const isDiscover=!state.q.trim()&&state.view==='discover';
 if(grid?.active)grid.suspend();
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=isDiscover;$('media-home').hidden=!isDiscover;
 $('search-form').hidden=false;
 $('search').placeholder=media==='comic'?'搜索漫画、作者':media==='novel'?'搜索小说、作者':media==='music'?'搜索歌曲、专辑或艺人':'搜索电影、英文名、导演';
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
  ${(MEDIA_SHELVES[state.media]||[]).map(([name,icon])=>`<section class="shelf-section" aria-label="${name}"><div class="shelf-heading"><h2>${name}</h2></div><div class="poster-row ${lib.square?'media-square-row':''}" data-drag-scroll tabindex="0" role="group" aria-label="${name}"><div class="media-empty-card"><span class="material-icons-round" aria-hidden="true">${icon}</span><p>这里还空着</p><small>内容收录后将展示在这里</small></div></div></section>`).join('')}`;
  }else{
   const stale=!mediaHomeData||mediaHomeData.media!==media;
   if(stale&&!mediaHomeLoading&&!mediaHomeError)loadMediaHome();
   $('media-home').innerHTML=renderMediaHome();
  }
 }else{
  $('movie-grid').innerHTML='';$('results-count').textContent='';$('library-status').innerHTML='';
  $('sort-tabs').hidden=true;$('sort-label').hidden=true;$('filters').hidden=true;$('history-actions').hidden=true;
  if(hasData)renderMediaFilters();
  $('empty-state').hidden=true;
  $('library-title').innerHTML=(state.view==='history'?'继续阅读':state.view==='favorites'?'我的收藏':state.q?'搜索结果':lib.name+'库')+'<span class="heading-dot">.</span>';
  $('section-kicker').textContent=media==='comic'?'THE COMIC COLLECTION':media==='novel'?'THE NOVEL COLLECTION':media==='music'?'THE MUSIC COLLECTION':'THE MEDIA COLLECTION';
  $('section-description').textContent=state.view==='history'?'接着上次的章节读下去。':state.view==='favorites'?'喜欢的作品，收进自己的书架。':state.q?`与“${state.q}”有关的${lib.name}。`:media==='music'?'找到想听的专辑，放进自己的歌单。':`从一张封面开始，选择来源，开启阅读。`;
  $('collection-note').textContent='精挑细选，每一部都值得';
  loadLibrary();
 }
 syncURL();scheduleHero();
 if(!detailId)document.title=isDiscover?`${lib.name} · 映集`:state.q?`搜索 ${state.q} · ${lib.name} · 映集`:`${lib.name}库 · 映集`;
}
function renderResults(error){
 if(!MEDIA_KEYS.includes(state.media))return;
 const status=grid?.status()||{count:0,loading:false,done:false};error=error||status.error;loading=status.loading;
 const isMedia=state.media!=='movie',lib=MEDIA_LIBS[state.media];
 $('movie-grid').setAttribute('aria-busy',String(loading));
 $('results-count').textContent=status.count?'已加载 '+status.count+' 部'+(isMedia||state.view==='history'?'':' · 片库 '+filterData.total+' 部'):loading?'正在加载…':error?'加载失败':'';
 $('empty-state').hidden=status.count>0||loading||!status.done&&!error;
 if(!$('empty-state').hidden)$('empty-state').innerHTML=error?'<h3>暂时无法加载</h3><p>'+escapeHTML(error.message)+'</p><button class="btn btn-info" data-retry>重试</button>':`<h3>暂时没有找到匹配的${isMedia?lib.name:'作品'}</h3><p>可以调整搜索条件。</p><button class="btn btn-info" data-empty-action="reset">重置搜索</button>`;
 $('library-status').innerHTML=error&&status.count?'<span>加载暂时中断</span><button class="text-button" data-retry>重试加载</button>':loading?'正在加载更多…':status.done&&status.count?'已经到底了':'';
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
 if(filters.media==='music')filters.channel='music';
 const query=libraryQuery(filters),isHistory=filters.view==='history';
 const readingMedia=MEDIA_READ_KEYS.includes(filters.media),personalReading=readingMedia&&(isHistory||filters.view==='favorites');
 if(filters.media==='movie'&&!filters.channel)query.set('channels','movie,tv,anime');
 const key=(readingMedia?'reading:'+(account?.id||'guest')+':'+filters.view+':':isHistory?'history:'+(account?.id||'guest')+':'+historyVersion+':':'catalog:')+query;
 $('movie-grid').classList.toggle('history-grid',state.view==='history');
 if(key!==libraryKey||!grid.active){
  grid.suspend();
  if(libraryKey&&$('movie-grid').getBoundingClientRect().top<0)$('library').scrollIntoView({block:'start',behavior:'instant'});
  libraryKey=key;
  readingCatalogWarnings=[];
  let personalItems;
  grid.activate(key,async(index,cursor,signal)=>{
   if(personalReading){
    if(!personalItems)personalItems=readingUI.getLibrary(filters.media,{favorite:filters.view==='favorites'}).then(data=>data.items.filter(m=>(!isHistory||m.readingState?.chapterId)&&(!filters.q||[m.title,m.originalTitle,m.author,m.director].join(' ').normalize('NFKC').toLowerCase().includes(filters.q.normalize('NFKC').toLowerCase()))));
    const all=await personalItems;signal.throwIfAborted();return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};
   }
   if(isHistory){await loadHistoryCards();signal.throwIfAborted();const all=historyFiltered(filters);return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};}
   if(readingMedia){const p=new URLSearchParams(query);p.set('kind',filters.media);p.delete('channel');p.delete('channels');if(cursor)p.set('cursor',cursor);const data=await request('/api/reading/catalog?'+p,{signal});if(!signal.aborted){readingCatalogWarnings=data.warnings||[];readingSourceCount=data.sourceCount??null;}return data;}
   const p=new URLSearchParams(query);if(cursor)p.set('cursor',cursor);return request('/api/movies?'+p,{signal});
  });
 }else grid.refresh();
 renderResults();
}
function renderShelves(){
 if(!homeData)return;
 /* 只做展示、不提供播放后，观影记录不再产生；没有记录时不占一个空货架。 */
 const historyItems=historyMovies.filter(m=>MOVIE_CHANNELS.includes(m.channel)).slice(0,20);
 const shelves=[...(historyItems.length?[{id:'history',name:'观影历史',history:true,items:historyItems}]:[]),...homeData.shelves];
 $('home-shelves').innerHTML=shelves.map((s,i)=>{
  const id='shelf-page-'+i,p=new URLSearchParams({view:s.history?'history':'categories'});
  if(s.media)p.set('media',s.media);
  for(const key of ['channel','genre','region','year'])if(s[key])p.set(key,s[key]);
  return `<section class="shelf-section" aria-labelledby="${id}-title"><div class="shelf-heading"><a class="shelf-title-link" href="${pageURL(readPageRoute('/?'+p).state)}" ${s.history?'data-view="history"':''}><h2 id="${id}-title">${escapeHTML(s.name)}</h2></a><a class="shelf-view-all" href="${pageURL(readPageRoute('/?'+p).state)}" ${s.history?'data-view="history"':''} aria-label="查看全部${escapeHTML(s.name)}">查看全部</a></div><div class="poster-row" id="${id}" data-drag-scroll tabindex="0">${s.items.length?s.items.map((m,j)=>movieCard(m,j,s.history)).join(''):'<p class="shelf-empty">还没有观影记录。</p>'}</div></section>`;
 }).join('')+'<div id="home-sentinel" class="scroll-status" role="status">'+(homeError?'<button class="text-button" data-home-retry>重试加载</button>':homeLoading?'正在加载更多…':homeData.hasMore?'':'已经到底了')+'</div>';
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

function movieCard(m,i,showHistory=state.view==='history'){if(readingUI.isReading(m))return readingUI.card(m,i,showHistory);const w=watchedMap().get(m.id);return `<article class="movie-card" style="--delay:${Math.min(i,11)*22}ms"><a class="poster-link cardImageContainer" href="${escapeHTML(detailURL(m,state))}" data-movie="${escapeHTML(m.id)}" aria-label="查看${escapeHTML(m.title)}详情"><img src="${escapeHTML(localAsset(m.poster))}" alt="${escapeHTML(m.title)}海报" loading="lazy" width="400" height="600"><span class="poster-index">${String(m.order+1).padStart(2,'0')}</span>${w?'<span class="watched-badge" title="已看过"><span class="material-icons-round" aria-hidden="true">done</span></span>':''}<span class="poster-overlay"><span><span class="material-icons-round" aria-hidden="true">info_outline</span>查看作品详情</span></span></a><a class="movie-title" href="${escapeHTML(detailURL(m,state))}" data-movie="${escapeHTML(m.id)}" title="${escapeHTML(m.title)}">${escapeHTML(m.title)}</a><p class="movie-meta"><span>${m.year}</span><i></i><span>${escapeHTML(channelNames[m.channel]||'电影')} · ${escapeHTML(m.genres[0]||'')}</span></p>${showHistory&&w?`<p class="movie-time">${new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(w.at)} · 已观看</p><button class="text-button remove-record" data-remove="${escapeHTML(m.id)}" aria-label="移除${escapeHTML(m.title)}的观影记录">移除记录 ×</button>`:''}</article>`}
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

async function openDetail(id){
 readingUI.unmountDetail();
 const version=++detailVersion,dialog=$('detail-dialog');if(!dialog.open)lastFocus=document.activeElement;
 detailId=id;detailMovie=null;$('detail-body').innerHTML='<p class="shelf-empty">正在加载影片详情…</p>';
 if(!dialog.open)dialog.showModal();document.body.style.overflow='hidden';scheduleHero();
 try{
  const [data,recommendations]=await Promise.all([request('/api/movies/'+encodeURIComponent(id)),request('/api/movies/'+encodeURIComponent(id)+'/related').catch(()=>({items:[]}))]);
  if(version!==detailVersion||detailId!==id)return;detailMovie=data.movie;relatedLists.clear();relatedLists.set(id,recommendations.items);renderDetail(data.movie);dialog.scrollTop=0;document.title=`${data.movie.title} · 映集`;
 }catch(error){if(version!==detailVersion)return;$('detail-body').innerHTML=`<div class="empty-state"><h3>影片详情加载失败</h3><p>${escapeHTML(error.message)}</p><button class="btn btn-info" data-detail-retry>重试</button></div>`;}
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
 try{Object.assign(state,route.state);comicSourceId=state.source||'';if(changed){$('search').value=state.q;render();}handleHash();}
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
document.addEventListener('click',event=>{const chip=event.target.closest('[data-comic-source]');if(!chip)return;comicSourceId=chip.dataset.comicSource||'';state.source=comicSourceId;syncURL();renderComic();});
document.addEventListener('click',event=>{
 const genre=event.target.closest('[data-comic-genre]');
 if(genre&&state.media==='comic'){state.genre=genre.dataset.comicGenre||'';filtersOpen=true;window.scrollTo({top:0,behavior:'instant'});render();return;}
});
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-view],[data-movie],[data-media-back],[data-media-retry],[data-mfilter],[data-channel],[data-region],[data-genre],[data-year],[data-language],[data-sort],[data-slide],[data-remove],[data-empty-action],[data-home-retry],[data-retry],[data-detail-retry]');if(!target)return;
 if(target.dataset.view){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();switchView(target.dataset.view)}
 else if('mediaBack' in target.dataset){state.q='';$('search').value='';render();window.scrollTo({top:0,behavior:'instant'})}
 else if('mediaRetry' in target.dataset){mediaHomeError=null;mediaHomeData=null;renderMedia()}
 else if('mfilter' in target.dataset){state[target.dataset.mfilter]=target.dataset.value;filtersOpen=true;render()}
 else if(target.dataset.movie){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();clearTimeout(searchTimer);searchRouteEditing=false;const id=target.dataset.movie;if(readPageRoute(location.href).detailId===id)openDetail(id);else{history.pushState({yingjiPage:true,yingjiDetail:true},'',pageURL(state,{detailId:id}));handleHash();}}
 else if('homeRetry'in target.dataset){homeError=null;loadHome(homeData?.nextOffset||0)}
 else if('retry'in target.dataset){grid.retry();renderResults()}
 else if('detailRetry'in target.dataset){openDetail(detailId)}
 else if(target.dataset.remove){changeHistory('remove',target.dataset.remove)}
 else if(target.dataset.emptyAction==='reset')reset();
 else if('slide'in target.dataset){heroIndex=Number(target.dataset.slide);renderHero()}
 else{for(const key of ['channel','region','genre','year','language','sort'])if(key in target.dataset){state[key]=target.dataset[key];render();break}}
});
function toggleFilters(){if(state.media==='comic'&&!['history','favorites'].includes(state.view)){filtersOpen=!filtersOpen;renderComicFilters();return;}if(state.view==='discover'&&!state.q.trim()){state.view='categories';filtersOpen=true}else filtersOpen=!filtersOpen;render()}
$('filter-toggle').addEventListener('click',toggleFilters);
document.addEventListener('click',e=>{
 const panels=[$('filters'),$('media-filters'),$('comic-filters')].filter(Boolean);
 if(!filtersOpen||panels.every(panel=>panel.hidden))return;
 if(panels.some(panel=>e.composedPath().includes(panel))||e.target.closest('#filter-toggle')||e.target.closest('#search-form')||e.target.closest('[data-comic-source]'))return;
 filtersOpen=false;if(state.media==='comic'&&!['history','favorites'].includes(state.view))renderComicFilters();else render()
});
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
$('clear-history').addEventListener('click',()=>$('confirm-dialog').showModal());$('cancel-clear').addEventListener('click',()=>$('confirm-dialog').close());
$('confirm-clear').addEventListener('click',async()=>{const button=$('confirm-clear');button.disabled=true;const result=await changeHistory('clear');button.disabled=false;if(result!==false)$('confirm-dialog').close()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&filtersOpen&&!$('detail-dialog').open&&!$('confirm-dialog').open){filtersOpen=false;if(state.media==='comic'&&!['history','favorites'].includes(state.view))renderComicFilters();else render();$('filter-toggle').focus();}if(e.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!$('detail-dialog').open&&!$('confirm-dialog').open){e.preventDefault();$('search').focus()}if(e.key==='Escape'&&document.activeElement===$('search'))$('search').blur()});
window.addEventListener('hashchange',handleHash);
window.addEventListener('popstate',restorePageRoute);
function refreshHistory(){watchQueue=watchQueue.then(async()=>{await loadHistory();await loadHistoryCards();render();if(detailMovie&&!readingUI.isReading(detailMovie))renderDetail(detailMovie)}).catch(error=>toast('历史同步失败：'+error.message))}
window.addEventListener('storage',e=>{if(e.key===KEY||e.key===null){if(!account)saveMirror(localRead(KEY));refreshHistory()}});
window.addEventListener('focus',()=>{if(account)refreshHistory()});
async function start(){
 try{
  const [data]=await Promise.all([request('/api/filters'),loadHistory(true).then(loadHistoryCards).catch(error=>toast('历史同步失败：'+error.message))]);
  filterData=data;buildFilters();if(!channelNames[state.channel])state.channel='';if(!['curated','newest','oldest','rating','title'].includes(state.sort))state.sort='curated';
  routeReady=true;render();handleHash();if(state.media==='movie')await loadHome();
 }catch(error){$('spotlight').hidden=true;$('library').hidden=false;$('home-shelves').hidden=true;loading=false;renderResults(error);$('empty-state').querySelector('[data-retry]')?.addEventListener('click',start,{once:true});}
}
start();
