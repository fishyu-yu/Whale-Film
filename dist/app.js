import './drag-scroll.js';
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
const params=new URLSearchParams(location.search);
const initialState=()=>({view:['discover','categories','history','favorites'].includes(params.get('view'))?params.get('view'):'discover',media:MEDIA_KEYS.includes(params.get('media'))?params.get('media'):MEDIA_KEYS.includes(localStorage.getItem('yingji.media'))?localStorage.getItem('yingji.media'):'movie',q:params.get('q')?.slice(0,100)||'',channel:params.get('channel')||'',genre:params.get('genre')||'',region:params.get('region')||'',year:params.get('year')||'',language:params.get('language')||'',sort:params.get('sort')||'curated'});
const state=initialState();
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
function syncURL(){const p=new URLSearchParams();for(const [key,value]of Object.entries(state))if(value&&(key!=='sort'||value!=='curated')&&(key!=='view'||value!=='discover')&&(key!=='media'||value!=='movie'))p.set(key,value);history.replaceState(null,'',location.pathname+(p.size?'?'+p:'')+location.hash)}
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
let comicSources=null,comicSourceId='',comicSearchVersion=0,comicSearchTimer=null;
function renderComic(){
 const lib=MEDIA_LIBS.comic;
 $('spotlight').hidden=true;$('home-shelves').hidden=true;$('library').hidden=true;$('media-home').hidden=false;
 $('reading-navigation').hidden=true;
 const mediaPanel=document.getElementById('media-filters');if(mediaPanel)mediaPanel.hidden=true;
 $('search-form').hidden=false;$('search').placeholder='搜索漫画、作者';$('search').setAttribute('aria-label','搜索漫画、作者');
 if(document.activeElement!==$('search'))$('search').value=state.q;
 $('clear-search').hidden=!state.q;$('filter-toggle').hidden=true;$('filters').hidden=true;
 document.body.classList.remove('cinema-home');document.body.classList.add('media-page','subpage');
 const skip=document.querySelector('.skip-link');if(skip)skip.href='#media-home';
 document.title=state.q?`搜索 ${state.q} · 漫画 · 映集`:'漫画 · 映集';
 const sources=comicSources===null?'<span class="reading-muted">正在读取源…</span>':comicSources.length?comicSources.map(source=>`<button type="button" class="filter-chip ${comicSourceId===source.id?'selected':''}" data-comic-source="${escapeHTML(source.id)}" aria-pressed="${comicSourceId===source.id}">${escapeHTML(source.name)}</button>`).join(''):'<p class="reading-home-empty">还没有导入漫画源。管理员可在后台「漫画源」导入 Venera 兼容脚本。</p>';
 const chips=`<button type="button" class="filter-chip ${comicSourceId?'':'selected'}" data-comic-source="" aria-pressed="${!comicSourceId}">全部源</button>${sources}`;
 const admin=getUser()?.role==='admin'?'<a class="reading-text-link" href="admin.html#comic-sources">管理漫画源 →</a>':'';
 $('media-home').innerHTML=`<div class="media-hero" style="--tile-accent:${lib.accent}"><div class="media-hero-inner"><span class="media-hero-icon" aria-hidden="true"><span class="material-icons-round">${lib.icon}</span></span><div><h1>${lib.name}</h1><p>${lib.tagline}</p></div></div></div>
  <section class="shelf-section" aria-label="漫画源"><div class="shelf-heading"><div><h2>漫画源</h2></div><span class="shelf-view-all">${admin}</span></div><div class="comic-source-chips">${chips}</div></section>
  <section class="shelf-section" aria-label="搜索结果"><div class="shelf-heading"><h2 id="comic-result-title">${state.q?'搜索结果':'输入关键词开始'}</h2><span id="comic-search-note" class="shelf-view-all"></span></div><div id="comic-results" class="comic-result-grid"></div></section>`;
 if(comicSources===null)loadComicSources();
 if(state.q.trim())scheduleComicSearch();else scheduleComicBrowse();
}
async function loadComicSources(){
 try{const data=await request('/api/comic/sources');comicSources=data.items||[];}catch{comicSources=[];}
 if(state.media==='comic')renderComic();
}
function scheduleComicSearch(){
 clearTimeout(comicSearchTimer);const q=state.q.trim(),source=comicSourceId,version=++comicSearchVersion;
 const box=$('comic-results');if(!box)return;box.innerHTML='<p class="reading-loading">正在搜索…</p>';
 const title=$('comic-result-title');if(title)title.textContent='搜索结果';
 comicSearchTimer=setTimeout(async()=>{
  try{
   const data=await request('/api/comic/search?'+new URLSearchParams({q,...(source?{source}:{})}));
   if(version!==comicSearchVersion||state.media!=='comic')return;
   const items=data.items||[],note=$('comic-search-note');
   if(note)note.textContent=items.length?`${items.length} 部`:'';
   if(!items.length){box.innerHTML=`<p class="reading-home-empty">没有搜到结果${data.errors?.length?'：'+escapeHTML(data.errors.join('；')):'，换个关键词或源再试。'}</p>`;return;}
   box.innerHTML=items.map((m,i)=>movieCard(m,i)).join('');
  }catch(error){if(version===comicSearchVersion)box.innerHTML=`<p class="reading-home-empty">${escapeHTML(error.message||'搜索失败')}</p>`;}
 },350);
}
function scheduleComicBrowse(){
 clearTimeout(comicSearchTimer);const source=comicSourceId,version=++comicSearchVersion;
 const box=$('comic-results');if(!box)return;box.innerHTML='<p class="reading-loading">正在读取源推荐…</p>';
 const title=$('comic-result-title');if(title)title.textContent='推荐';
 comicSearchTimer=setTimeout(async()=>{
  try{
   const data=await request('/api/comic/browse?'+new URLSearchParams(source?{source}:{}));
   if(version!==comicSearchVersion||state.media!=='comic')return;
   const items=data.items||[],note=$('comic-search-note');
   if(note)note.textContent=items.length?`${items.length} 部`:'';
   if(!items.length){box.innerHTML='<p class="reading-home-empty">这个源没有提供推荐页，直接搜索漫画名或作者即可。</p>';return;}
   box.innerHTML=items.map((m,i)=>movieCard(m,i)).join('');
  }catch(error){if(version===comicSearchVersion)box.innerHTML=`<p class="reading-home-empty">${escapeHTML(error.message||'读取推荐失败')}</p>`;}
 },100);
}
function render(){
 try{localStorage.setItem('yingji.media',state.media)}catch{}
 mediaWheel?.label();
 if(state.media==='comic'){renderComic();return;}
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
 if(isDiscover)renderShelves();else loadLibrary();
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
 const sections=shelves.map(([name,items,view])=>`<section class="shelf-section" aria-label="${escapeHTML(name)}"><div class="shelf-heading"><a class="shelf-title-link" href="?media=${media}&view=${view}" data-reading-view="${view}"><h2>${escapeHTML(name)}</h2></a><a class="shelf-view-all" href="?media=${media}&view=${view}" data-reading-view="${view}" aria-label="查看全部${escapeHTML(name)}">查看全部</a></div><div class="poster-row" data-drag-scroll tabindex="0" role="group" aria-label="${escapeHTML(name)}">${items.length?items.map((m,i)=>movieCard(m,i,view==='history')).join(''):`<p class="reading-home-empty">${state.media==='music'?'还没有收录音乐，收录后会出现在这里。':'在上方搜索'+lib.name+'，找到作品后可选择来源开始阅读。'}</p>`}</div></section>`).join('');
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
 if(state.media!=='movie'&&state.media!=='comic'&&state.media!=='novel')return;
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
  return `<section class="shelf-section" aria-labelledby="${id}-title"><div class="shelf-heading"><a class="shelf-title-link" href="?${p}" ${s.history?'data-view="history"':''}><h2 id="${id}-title">${escapeHTML(s.name)}</h2></a><a class="shelf-view-all" href="?${p}" ${s.history?'data-view="history"':''} aria-label="查看全部${escapeHTML(s.name)}">查看全部</a></div><div class="poster-row" id="${id}" data-drag-scroll tabindex="0">${s.items.length?s.items.map((m,j)=>movieCard(m,j,s.history)).join(''):'<p class="shelf-empty">还没有观影记录。</p>'}</div></section>`;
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

function movieCard(m,i,showHistory=state.view==='history'){if(readingUI.isReading(m))return readingUI.card(m,i,showHistory);const w=watchedMap().get(m.id);return `<article class="movie-card" style="--delay:${Math.min(i,11)*22}ms"><a class="poster-link cardImageContainer" href="#movie=${encodeURIComponent(m.id)}" data-movie="${escapeHTML(m.id)}" aria-label="查看${escapeHTML(m.title)}详情"><img src="${escapeHTML(m.poster)}" alt="${escapeHTML(m.title)}海报" loading="lazy" width="400" height="600"><span class="poster-index">${String(m.order+1).padStart(2,'0')}</span>${w?'<span class="watched-badge" title="已看过"><span class="material-icons-round" aria-hidden="true">done</span></span>':''}<span class="poster-overlay"><span><span class="material-icons-round" aria-hidden="true">info_outline</span>查看作品详情</span></span></a><a class="movie-title" href="#movie=${encodeURIComponent(m.id)}" data-movie="${escapeHTML(m.id)}" title="${escapeHTML(m.title)}">${escapeHTML(m.title)}</a><p class="movie-meta"><span>${m.year}</span><i></i><span>${escapeHTML(channelNames[m.channel]||'电影')} · ${escapeHTML(m.genres[0]||'')}</span></p>${showHistory&&w?`<p class="movie-time">${new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(w.at)} · 已观看</p><button class="text-button remove-record" data-remove="${escapeHTML(m.id)}" aria-label="移除${escapeHTML(m.title)}的观影记录">移除记录 ×</button>`:''}</article>`}
const backdropImg=$('backdrop-img');
/* 背景图加载失败先退到同片海报，再退到本地兜底图；轮播标题统一用文字，不再使用片名图。 */
backdropImg.addEventListener('error',()=>{const m=heroList[heroIndex],current=backdropImg.getAttribute('src'),fallback='assets/hero-interstellar.jpg';if(m?.poster&&current!==m.poster){backdropImg.src=m.poster;return}if(current!==fallback)backdropImg.src=fallback});
let heroImages=[];
function preloadHeroes(){heroImages=heroList.map(m=>{const img=new Image();img.decoding='async';img.src=m.backdrop||m.poster||'';return img})}
function renderHero(){const m=heroList[heroIndex];if(!m)return;backdropImg.src=m.backdrop||m.poster||'assets/hero-interstellar.jpg';$('title').textContent=m.title;$('meta').innerHTML=[m.year,...m.genres.slice(0,2),`${m.runtime} 分钟`].map(x=>`<span class="meta-pill">${escapeHTML(x)}</span>`).join('');$('plot').textContent=m.summary;$('hero-detail').dataset.movie=m.id;$('slide-number').textContent=`${heroIndex+1} / ${heroList.length}`;$('carousel-dots').innerHTML=heroList.map((hm,i)=>`<button class="hero-dot ${i===heroIndex?'active':''}" data-slide="${i}" aria-label="精选电影：${escapeHTML(hm.title)}" aria-pressed="${i===heroIndex}"></button>`).join('');scheduleHero()}
function scheduleHero(){clearTimeout(heroTimer);$('hero-pause').setAttribute('aria-pressed',String(heroPaused));$('hero-pause').setAttribute('aria-label',heroPaused?'播放精选轮播':'暂停精选轮播');$('hero-pause').firstElementChild.textContent=heroPaused?'play_arrow':'pause';if(!heroPaused&&!document.hidden&&!$('spotlight').hidden&&!$('detail-dialog').open)heroTimer=setTimeout(()=>{heroIndex=(heroIndex+1)%heroList.length;renderHero()},8000)}
function renderDetail(m){
 if(readingUI.isReading(m)){readingUI.mountDetail(m);return;}
 const rating=Number(m.rating??m.imdbRating),runtime=Number(m.runtime)||0;
 const reading=m.channel==='comic'||m.channel==='novel';
 const duration=runtime?`${Math.floor(runtime/60)?Math.floor(runtime/60)+'小时':''}${runtime%60?runtime%60+'分钟':''}`:'时长暂未收录';
 const directors=String(m.director||'').split(/[、，,]/).map(name=>name.trim()).filter(Boolean);
 $('detail-body').innerHTML=`
  <div class="detail-backdrop ${m.backdrop?'':'detail-backdrop-poster'}"><picture><source media="(max-width: 640px)" srcset="${escapeHTML(m.poster)}"><img src="${escapeHTML(m.backdrop||m.poster)}" alt=""></picture></div>
  <div class="detail-layout">
   <img class="detail-poster" src="${escapeHTML(m.poster)}" alt="${escapeHTML(m.title)}海报" width="400" height="600">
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
  <section class="related-section"><h3>你可能也会喜欢</h3><div class="related-grid">${related(m).map(x=>`<a class="related-card" href="#movie=${encodeURIComponent(x.id)}" data-movie="${escapeHTML(x.id)}"><img src="${escapeHTML(x.poster)}" alt="${escapeHTML(x.title)}海报" loading="lazy" width="44" height="66"><span><strong>${escapeHTML(x.title)}</strong><small>${x.year} · ${escapeHTML(x.genres[0])}</small></span></a>`).join('')}</div></section>`;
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
function closeDetail(){const wasReading=readingUI.isReading(detailMovie);readingUI.unmountDetail();detailVersion++;if($('detail-dialog').open)$('detail-dialog').close();detailId=null;detailMovie=null;scheduleHero();document.body.style.overflow='';history.replaceState(null,'',location.pathname+location.search);lastFocus?.focus?.({preventScroll:true});document.title='映集 · 电影，值得相遇';if(wasReading)render();}
function handleHash(){const id=new URLSearchParams(location.hash.slice(1)).get('movie');if(id)openDetail(id);else if($('detail-dialog').open)closeDetail()}
function reset(){clearTimeout(searchTimer);Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render()}
function switchView(view){clearTimeout(searchTimer);state.view=view;Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render();window.scrollTo({top:0,behavior:'instant'})}
$('hero-pause').addEventListener('click',()=>{heroPaused=!heroPaused;scheduleHero()});document.addEventListener('visibilitychange',scheduleHero);
document.addEventListener('click',event=>{const target=event.target.closest('[data-reading-view]');if(!target)return;event.preventDefault();switchView(target.dataset.readingView);});
document.addEventListener('click',event=>{const chip=event.target.closest('[data-comic-source]');if(!chip)return;comicSourceId=chip.dataset.comicSource||'';renderComic();});
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-view],[data-movie],[data-media-back],[data-media-retry],[data-mfilter],[data-channel],[data-region],[data-genre],[data-year],[data-language],[data-sort],[data-slide],[data-remove],[data-empty-action],[data-home-retry],[data-retry],[data-detail-retry]');if(!target)return;
 if(target.dataset.view){event.preventDefault();switchView(target.dataset.view)}
 else if('mediaBack' in target.dataset){state.q='';$('search').value='';render();window.scrollTo({top:0,behavior:'instant'})}
 else if('mediaRetry' in target.dataset){mediaHomeError=null;mediaHomeData=null;renderMedia()}
 else if('mfilter' in target.dataset){state[target.dataset.mfilter]=target.dataset.value;filtersOpen=true;render()}
 else if(target.dataset.movie){if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();const id=target.dataset.movie;if(new URLSearchParams(location.hash.slice(1)).get('movie')===id)openDetail(id);else location.hash='movie='+encodeURIComponent(id)}
 else if('homeRetry'in target.dataset){homeError=null;loadHome(homeData?.nextOffset||0)}
 else if('retry'in target.dataset){grid.retry();renderResults()}
 else if('detailRetry'in target.dataset){openDetail(detailId)}
 else if(target.dataset.remove){changeHistory('remove',target.dataset.remove)}
 else if(target.dataset.emptyAction==='reset')reset();
 else if('slide'in target.dataset){heroIndex=Number(target.dataset.slide);renderHero()}
 else{for(const key of ['channel','region','genre','year','language','sort'])if(key in target.dataset){state[key]=target.dataset[key];render();break}}
});
function toggleFilters(){if(state.view==='discover'&&!state.q.trim()){state.view='categories';filtersOpen=true}else filtersOpen=!filtersOpen;render()}
$('filter-toggle').addEventListener('click',toggleFilters);
document.addEventListener('click',e=>{
 const mediaPanel=document.getElementById('media-filters');
 if(!filtersOpen||($('filters').hidden&&(!mediaPanel||mediaPanel.hidden)))return;
 if(e.composedPath().includes($('filters'))||(mediaPanel&&!mediaPanel.hidden&&e.composedPath().includes(mediaPanel))||e.target.closest('#filter-toggle')||e.target.closest('#search-form'))return;
 filtersOpen=false;render()
});
initAuthUI();
mediaWheel=initMediaWheel({button:$('media-picker-btn'),libs:MEDIA_LIBS,getMedia:()=>state.media,onOpen:()=>{/* 长按展开频道选择时立即收起筛选下拉 */filtersOpen=false;const mp=document.getElementById('media-filters');if(mp)mp.hidden=true;const f=$('filters');if(f)f.hidden=true;const t=$('filter-toggle');t.setAttribute('aria-expanded','false');t.classList.remove('open');},setMedia:key=>{state.media=key;state.genre='';state.region='';filtersOpen=false;render();window.scrollTo({top:0,behavior:'instant'})},goHome:()=>{clearTimeout(searchTimer);state.view='discover';filtersOpen=false;Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render();window.scrollTo({top:0,behavior:'instant'})}});
/* 首页点击搜索框跳转到片库浏览，但不弹出筛选面板 */
$('search-form').addEventListener('click',e=>{
 if(e.target.closest('#clear-search')||e.target.closest('#filter-toggle'))return;
 if(state.view==='discover'&&!state.q.trim()){state.view='categories';filtersOpen=false;render()}
});
let searchTimer;
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);const value=$('search').value;searchTimer=setTimeout(()=>{state.q=value.slice(0,100);render()},220)});
$('search-form').addEventListener('submit',e=>{e.preventDefault();clearTimeout(searchTimer);state.q=$('search').value.trim().slice(0,100);render()});
$('clear-search').addEventListener('click',()=>{clearTimeout(searchTimer);state.q='';$('search').value='';render();$('search').focus()});
for(const id of ['region','year','language','sort'])$(id).addEventListener('change',()=>{state[id]=$(id).value;render()});
$('custom-year').addEventListener('input',()=>{const v=$('custom-year').value;if(!v||/^\d{4}$/.test(v)&&Number(v)>=1889&&Number(v)<=2100){state.year=v;render()}});
$('custom-year').addEventListener('change',()=>{if(!$('custom-year').checkValidity()){$('custom-year').value=state.year;toast('请输入1889至2100之间的年份')}});
$('reset-filters').addEventListener('click',reset);$('hero-next').addEventListener('click',()=>{if(heroList.length){heroIndex=(heroIndex+1)%heroList.length;renderHero()}});
$('close-detail').addEventListener('click',closeDetail);$('detail-dialog').addEventListener('cancel',e=>{e.preventDefault();closeDetail()});
$('detail-dialog').addEventListener('click',e=>{if(e.target===$('detail-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeDetail()}});
$('clear-history').addEventListener('click',()=>$('confirm-dialog').showModal());$('cancel-clear').addEventListener('click',()=>$('confirm-dialog').close());
$('confirm-clear').addEventListener('click',async()=>{const button=$('confirm-clear');button.disabled=true;const result=await changeHistory('clear');button.disabled=false;if(result!==false)$('confirm-dialog').close()});
document.addEventListener('keydown',e=>{if(e.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!$('detail-dialog').open&&!$('confirm-dialog').open){e.preventDefault();$('search').focus()}if(e.key==='Escape'&&document.activeElement===$('search'))$('search').blur()});
window.addEventListener('hashchange',handleHash);
window.addEventListener('popstate',()=>{const p=new URLSearchParams(location.search);for(const key of ['view','q','channel','genre','region','year','language','sort','media'])state[key]=p.get(key)||(key==='view'?'discover':key==='sort'?'curated':key==='media'?'movie':'');render();handleHash()});
function refreshHistory(){watchQueue=watchQueue.then(async()=>{await loadHistory();await loadHistoryCards();render();if(detailMovie&&!readingUI.isReading(detailMovie))renderDetail(detailMovie)}).catch(error=>toast('历史同步失败：'+error.message))}
window.addEventListener('storage',e=>{if(e.key===KEY||e.key===null){if(!account)saveMirror(localRead(KEY));refreshHistory()}});
window.addEventListener('focus',()=>{if(account)refreshHistory()});
async function start(){
 try{
  const [data]=await Promise.all([request('/api/filters'),loadHistory(true).then(loadHistoryCards).catch(error=>toast('历史同步失败：'+error.message))]);
  filterData=data;buildFilters();if(!channelNames[state.channel])state.channel='';if(!['curated','newest','oldest','rating','title'].includes(state.sort))state.sort='curated';
  await loadHome();handleHash();
 }catch(error){$('spotlight').hidden=true;$('library').hidden=false;$('home-shelves').hidden=true;loading=false;renderResults(error);$('empty-state').querySelector('[data-retry]')?.addEventListener('click',start,{once:true});}
}
start();
