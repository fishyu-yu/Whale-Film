import './drag-scroll.js';
import {VirtualGrid} from './virtual-grid.js';
import {libraryQuery} from './query-cache.js';
import { initAuthUI, getUser, authHeaders } from './auth-ui.js';
const $=id=>document.getElementById(id);
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const account=getUser();
const LEGACY_KEY='yingji.watched.v1', GUEST_KEY='yingji.watched.v2.guest';
const KEY=account?'yingji.watched.v2.user.'+account.id:GUEST_KEY;
function localRead(key){try{const v=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(v)?v.filter(x=>typeof x.id==='string'&&Number.isFinite(x.at)).slice(0,500):[]}catch{return []}}
function localWrite(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}}
let watched=localRead(KEY), historyMovies=[],historyLoadedKey='',historyVersion=0,watchQueue=Promise.resolve();
const params=new URLSearchParams(location.search);
const initialState=()=>({view:['discover','categories','history'].includes(params.get('view'))?params.get('view'):'discover',q:params.get('q')?.slice(0,100)||'',channel:params.get('channel')||'',genre:params.get('genre')||'',region:params.get('region')||'',year:params.get('year')||'',language:params.get('language')||'',sort:params.get('sort')||'curated'});
const state=initialState();
const channelNames={movie:'电影',anime:'动漫',tv:'电视剧'};
let filterData={genres:[],regions:[],languages:[],total:0},heroList=[],heroIndex=0,homeData=null,homeOffset=0;
let heroTimer,heroPaused=matchMedia('(prefers-reduced-motion: reduce)').matches,lastFocus=null,detailId=null,detailMovie=null,detailVersion=0,toastTimer,filtersOpen=true;
let libraryKey='',loading=false,homeLoading=false,homeError=null;
let grid;
const relatedLists=new Map();
function watchedMap(){return new Map(watched.map(w=>[w.id,w]))}
function toast(message){const element=$('toast'),parent=$('detail-dialog').open?$('detail-dialog'):document.body;if(element.parentElement!==parent)parent.append(element);element.textContent=message;element.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>element.classList.remove('visible'),3000)}
async function request(url,{method='GET',body,signal}={}){
 const response=await fetch(url,{method,signal,headers:authHeaders(body===undefined?{'Accept':'application/json'}:{'Content-Type':'application/json'}),body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'加载失败，请稍后重试');return data;
}
function syncURL(){const p=new URLSearchParams();for(const [key,value]of Object.entries(state))if(value&&(key!=='sort'||value!=='curated')&&(key!=='view'||value!=='discover'))p.set(key,value);history.replaceState(null,'',location.pathname+(p.size?'?'+p:'')+location.hash)}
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
function historyFiltered(filters=state){const words=filters.q.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);return historyMovies.filter(m=>words.every(w=>searchText(m).includes(w))&&(!filters.channel||filters.channel===m.channel)&&(!filters.genre||m.genres.includes(filters.genre))&&(!filters.region||m.countries.includes(filters.region))&&(!filters.language||m.language===filters.language)&&(!filters.year||m.year<Number(filters.year)))}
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
function render(){
 const isHistory=state.view==='history',isDiscover=state.view==='discover'&&!state.q.trim();
 if(isDiscover&&grid?.active)grid.suspend();
 $('spotlight').hidden=!isDiscover||!heroList.length;$('home-shelves').hidden=!isDiscover;$('library').hidden=isDiscover;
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
 $('sort-label').hidden=isHistory;const visible=filtersOpen&&!isDiscover;$('filters').hidden=!visible;$('filter-toggle').setAttribute('aria-expanded',String(visible));$('filter-toggle').classList.toggle('open',visible);
 $('reset-filters').textContent='重置筛选 ↺';renderFilterState();syncURL();scheduleHero();
 document.querySelector('.skip-link').href=isDiscover?'#home-shelves':'#library';
 if(!detailId)document.title=isHistory?'观影历史 · 映集':state.q?`搜索 ${state.q} · 映集`:'映集 · 电影，值得相遇';
 if(isDiscover)renderShelves();else loadLibrary();
}
function renderResults(error){
 const status=grid?.status()||{count:0,loading:false,done:false};error=error||status.error;loading=status.loading;
 $('movie-grid').setAttribute('aria-busy',String(loading));
 $('results-count').textContent=status.count?'已加载 '+status.count+' 部'+(state.view==='history'?'':' · 片库 '+filterData.total+' 部'):loading?'正在加载…':error?'加载失败':'';
 $('empty-state').hidden=status.count>0||loading||!status.done&&!error;
 if(!$('empty-state').hidden)$('empty-state').innerHTML=error?'<h3>暂时无法加载</h3><p>'+escapeHTML(error.message)+'</p><button class="btn btn-info" data-retry>重试</button>':'<h3>暂时没有找到匹配的作品</h3><p>可以调整搜索或筛选条件。</p><button class="btn btn-info" data-empty-action="reset">重置筛选</button>';
 $('library-status').innerHTML=error&&status.count?'<span>加载暂时中断</span><button class="text-button" data-retry>重试加载</button>':loading?'正在加载更多…':status.done&&status.count?'已经到底了':'';
}
grid=new VirtualGrid({element:$('movie-grid'),renderItem:(movie,index)=>movieCard(movie,index,state.view==='history'),onState:()=>renderResults()});
function loadLibrary(){
 const filters={...state},query=libraryQuery(filters),isHistory=filters.view==='history';
 const key=(isHistory?'history:'+(account?.id||'guest')+':'+historyVersion+':':'catalog:')+query;
 $('movie-grid').classList.toggle('history-grid',state.view==='history');
 if(key!==libraryKey||!grid.active){
  grid.suspend();
  if(libraryKey&&$('movie-grid').getBoundingClientRect().top<0)$('library').scrollIntoView({block:'start',behavior:'instant'});
  libraryKey=key;
  grid.activate(key,async(index,cursor,signal)=>{
   if(isHistory){await loadHistoryCards();signal.throwIfAborted();const all=historyFiltered(filters);return {items:all.slice(index*60,(index+1)*60),hasMore:(index+1)*60<all.length,nextCursor:String(index+1)};}
   const p=new URLSearchParams(query);if(cursor)p.set('cursor',cursor);return request('/api/movies?'+p,{signal});
  });
 }else grid.refresh();
 renderResults();
}
function renderShelves(){
 if(!homeData)return;
 const shelves=[{id:'history',name:'观影历史',history:true,items:historyMovies.slice(0,20)},...homeData.shelves];
 $('home-shelves').innerHTML=shelves.map((s,i)=>{
  const id='shelf-page-'+i,p=new URLSearchParams({view:s.history?'history':'categories'});for(const key of ['channel','genre','region','year'])if(s[key])p.set(key,s[key]);
  return `<section class="shelf-section" aria-labelledby="${id}-title"><div class="shelf-heading"><a class="shelf-title-link" href="?${p}" ${s.history?'data-view="history"':''}><h2 id="${id}-title">${escapeHTML(s.name)}</h2></a><a class="shelf-view-all" href="?${p}" ${s.history?'data-view="history"':''} aria-label="查看全部${escapeHTML(s.name)}">查看全部</a></div><div class="poster-row" id="${id}" data-drag-scroll tabindex="0">${s.items.length?s.items.map((m,j)=>movieCard(m,j,s.history)).join(''):'<p class="shelf-empty">还没有观影记录。</p>'}</div></section>`;
 }).join('')+'<div id="home-sentinel" class="scroll-status" role="status">'+(homeError?'<button class="text-button" data-home-retry>重试加载</button>':homeLoading?'正在加载更多…':homeData.hasMore?'':'已经到底了')+'</div>';
 homeObserver.disconnect();homeObserver.observe($('home-sentinel'));
}
const homeObserver=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)&&homeData?.hasMore&&!homeLoading&&!homeError&&!$('home-shelves').hidden)loadHome(homeData.nextOffset);},{rootMargin:'700px'});
async function loadHome(offset=0){
 if(homeLoading)return;homeLoading=true;homeError=null;if(homeData)renderShelves();
 try{const data=await request('/api/home?offset='+offset);homeOffset=offset;homeData=offset?{...data,shelves:[...homeData.shelves,...data.shelves]}:data;heroList=data.hero;heroIndex=Math.min(heroIndex,Math.max(0,heroList.length-1));renderHero();}
 catch(error){homeError=error;if(!homeData)throw error;}
 finally{homeLoading=false;if(homeData){render();}}
}
function related(m){return relatedLists.get(m.id)||[]}

function movieCard(m,i,showHistory=state.view==='history'){const w=watchedMap().get(m.id);return `<article class="movie-card" style="--delay:${Math.min(i,11)*22}ms"><a class="poster-link cardImageContainer" href="#movie=${encodeURIComponent(m.id)}" data-movie="${escapeHTML(m.id)}" aria-label="查看${escapeHTML(m.title)}详情"><img src="${escapeHTML(m.poster)}" alt="${escapeHTML(m.title)}海报" loading="lazy" width="400" height="600"><span class="poster-index">${String(m.order+1).padStart(2,'0')}</span>${w?'<span class="watched-badge" title="已看过"><span class="material-icons-round" aria-hidden="true">done</span></span>':''}<span class="poster-overlay"><span><span class="material-icons-round" aria-hidden="true">info_outline</span>查看作品详情</span></span></a><a class="movie-title" href="#movie=${encodeURIComponent(m.id)}" data-movie="${escapeHTML(m.id)}" title="${escapeHTML(m.title)}">${escapeHTML(m.title)}</a><p class="movie-meta"><span>${m.year}</span><i></i><span>${escapeHTML(channelNames[m.channel]||'电影')} · ${escapeHTML(m.genres[0]||'')}</span></p>${showHistory&&w?`<p class="movie-time">${new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(w.at)} · 已观看</p><button class="text-button remove-record" data-remove="${escapeHTML(m.id)}" aria-label="移除${escapeHTML(m.title)}的观影记录">移除记录 ×</button>`:''}</article>`}
function renderHero(){const m=heroList[heroIndex];if(!m)return;$('backdrop-img').src=m.backdrop||'assets/hero-interstellar.jpg';$('title').textContent=m.title;$('hero-logo').src=m.logo||`assets/${m.id}-logo.png`;$('hero-logo').alt=m.originalTitle||m.title;$('hero-english').textContent=m.originalTitle.toUpperCase();$('meta').innerHTML=[m.year,...m.genres.slice(0,2),`${m.runtime} 分钟`].map(x=>`<span class="meta-pill">${escapeHTML(x)}</span>`).join('');$('plot').textContent=m.summary;$('hero-detail').dataset.movie=m.id;$('slide-number').textContent=`${heroIndex+1} / ${heroList.length}`;$('carousel-dots').innerHTML=heroList.map((hm,i)=>`<button class="hero-dot ${i===heroIndex?'active':''}" data-slide="${i}" aria-label="精选电影：${escapeHTML(hm.title)}" aria-pressed="${i===heroIndex}"></button>`).join('');scheduleHero()}
function scheduleHero(){clearTimeout(heroTimer);$('hero-pause').setAttribute('aria-pressed',String(heroPaused));$('hero-pause').setAttribute('aria-label',heroPaused?'播放精选轮播':'暂停精选轮播');$('hero-pause').firstElementChild.textContent=heroPaused?'play_arrow':'pause';if(!heroPaused&&!document.hidden&&!$('spotlight').hidden&&!$('detail-dialog').open)heroTimer=setTimeout(()=>{heroIndex=(heroIndex+1)%heroList.length;renderHero()},8000)}
function renderDetail(m){
 const rating=Number(m.rating??m.imdbRating),runtime=Number(m.runtime)||0;
 const duration=runtime?`${Math.floor(runtime/60)?Math.floor(runtime/60)+'小时':''}${runtime%60?runtime%60+'分钟':''}`:'时长暂未收录';
 const directors=String(m.director||'').split(/[、，,]/).map(name=>name.trim()).filter(Boolean);
 $('detail-body').innerHTML=`
  <div class="detail-backdrop ${m.backdrop?'':'detail-backdrop-poster'}"><picture><source media="(max-width: 640px)" srcset="${escapeHTML(m.poster)}"><img src="${escapeHTML(m.backdrop||m.poster)}" alt=""></picture></div>
  <div class="detail-layout">
   <img class="detail-poster" src="${escapeHTML(m.poster)}" alt="${escapeHTML(m.title)}海报" width="400" height="600">
   <div class="detail-copy">
    <div class="detail-heading">
     <p class="detail-kicker">THE FILM COLLECTION · ${String(m.order+1).padStart(2,'0')}</p>
     <h2 id="detail-title">${escapeHTML(m.title)}</h2><p class="original-title">${escapeHTML(m.originalTitle)}</p>
    </div>
    <div class="detail-pills">${[m.year,...m.genres,`${m.runtime} 分钟`].map(x=>`<span class="meta-pill">${escapeHTML(x)}</span>`).join('')}</div>
    <div class="detail-mobile-meta">${rating>0&&rating<=10?`<span class="detail-rating"><span aria-hidden="true">★</span> ${rating.toFixed(1)}</span>`:''}${m.year?`<span>${escapeHTML(m.year)}</span>`:''}${m.genres.length?`<span>${escapeHTML(m.genres.join(' / '))}</span>`:''}</div>
    <p class="detail-mobile-runtime">${escapeHTML(duration)}</p>
    <p class="detail-summary">${escapeHTML(m.summary)}</p>
    ${directors.length?`<section class="detail-credits" aria-labelledby="detail-credits-title"><h3 id="detail-credits-title">演职人员</h3><div class="detail-credits-row">${directors.map(name=>`<article class="detail-credit"><div class="detail-credit-avatar" aria-hidden="true">${escapeHTML(Array.from(name)[0])}</div><p>${escapeHTML(name)}</p><small>导演</small></article>`).join('')}</div></section>`:''}
    <div class="watch-actions"><button class="btn btn-play" id="play-btn" data-play="${escapeHTML(m.id)}"><span class="material-icons-round" aria-hidden="true">play_arrow</span>播放</button></div>
   </div>
  </div>
  <section class="related-section"><h3>你可能也会喜欢</h3><div class="related-grid">${related(m).map(x=>`<a class="related-card" href="#movie=${encodeURIComponent(x.id)}" data-movie="${escapeHTML(x.id)}"><img src="${escapeHTML(x.poster)}" alt="${escapeHTML(x.title)}海报" loading="lazy" width="44" height="66"><span><strong>${escapeHTML(x.title)}</strong><small>${x.year} · ${escapeHTML(x.genres[0])}</small></span></a>`).join('')}</div></section>`;
$('play-btn').addEventListener('click',async event=>{
 const button=event.currentTarget;button.disabled=true;
 try{if(await changeHistory('add',m.id)!==false)toast('已加入观影历史，播放功能即将上线');}
 finally{button.disabled=false;}
});
}

async function openDetail(id){
 const version=++detailVersion,dialog=$('detail-dialog');if(!dialog.open)lastFocus=document.activeElement;
 detailId=id;detailMovie=null;$('detail-body').innerHTML='<p class="shelf-empty">正在加载影片详情…</p>';
 if(!dialog.open)dialog.showModal();document.body.style.overflow='hidden';scheduleHero();
 try{
  const [data,recommendations]=await Promise.all([request('/api/movies/'+encodeURIComponent(id)),request('/api/movies/'+encodeURIComponent(id)+'/related').catch(()=>({items:[]}))]);
  if(version!==detailVersion||detailId!==id)return;detailMovie=data.movie;relatedLists.clear();relatedLists.set(id,recommendations.items);renderDetail(data.movie);dialog.scrollTop=0;document.title=`${data.movie.title} · 映集`;
 }catch(error){if(version!==detailVersion)return;$('detail-body').innerHTML=`<div class="empty-state"><h3>影片详情加载失败</h3><p>${escapeHTML(error.message)}</p><button class="btn btn-info" data-detail-retry>重试</button></div>`;}
}
function closeDetail(){detailVersion++;if($('detail-dialog').open)$('detail-dialog').close();detailId=null;detailMovie=null;scheduleHero();document.body.style.overflow='';history.replaceState(null,'',location.pathname+location.search);lastFocus?.focus?.({preventScroll:true});document.title='映集 · 电影，值得相遇'}
function handleHash(){const id=new URLSearchParams(location.hash.slice(1)).get('movie');if(id)openDetail(id);else if($('detail-dialog').open)closeDetail()}
function reset(){clearTimeout(searchTimer);Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render()}
function switchView(view){clearTimeout(searchTimer);state.view=view;Object.assign(state,{q:'',channel:'',genre:'',region:'',year:'',language:'',sort:'curated'});render();window.scrollTo({top:0,behavior:'instant'})}
$('hero-pause').addEventListener('click',()=>{heroPaused=!heroPaused;scheduleHero()});document.addEventListener('visibilitychange',scheduleHero);
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-view],[data-movie],[data-channel],[data-region],[data-genre],[data-year],[data-language],[data-sort],[data-slide],[data-remove],[data-empty-action],[data-home-retry],[data-retry],[data-detail-retry]');if(!target)return;
 if(target.dataset.view){event.preventDefault();switchView(target.dataset.view)}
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
document.addEventListener('click',e=>{if(!filtersOpen||$('filters').hidden)return;if(e.composedPath().includes($('filters'))||e.target.closest('#filter-toggle')||e.target.closest('#search-form'))return;filtersOpen=false;render()});
initAuthUI();
$('search-form').addEventListener('click',e=>{if(e.target.closest('#clear-search')||e.target.closest('#filter-toggle'))return;toggleFilters()});
$('search-form').addEventListener('submit',e=>{e.preventDefault();clearTimeout(searchTimer);state.q=$('search').value.trim().slice(0,100);render()});
let searchTimer;
$('search').addEventListener('input',()=>{clearTimeout(searchTimer);const value=$('search').value;searchTimer=setTimeout(()=>{state.q=value.slice(0,100);render()},220)});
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
window.addEventListener('popstate',()=>{const p=new URLSearchParams(location.search);for(const key of ['view','q','channel','genre','region','year','language','sort'])state[key]=p.get(key)||(key==='view'?'discover':key==='sort'?'curated':'');render();handleHash()});
function refreshHistory(){watchQueue=watchQueue.then(async()=>{await loadHistory();await loadHistoryCards();render();if(detailMovie)renderDetail(detailMovie)}).catch(error=>toast('历史同步失败：'+error.message))}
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
