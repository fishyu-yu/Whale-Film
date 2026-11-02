/* 漫画与小说共用作品详情、收藏、选源和阅读进度。内容按章节请求。 */
import {detailURL,readPageRoute,localAsset} from './page-router.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isReading = work => ['comic', 'novel'].includes(work?.channel);
const descriptionOf = work => work?.summarySource === 'builtin-collection' ? '' : work?.summary || '';
const safeImage = value => /^(?:https?:\/\/|\/(?!\/)|assets\/)/i.test(String(value || '')) ? String(localAsset(value)) : '';
/* 防盗链源（爱看漫/GoDa 等）直接用代理图，其余源仍直连、代理只做失败兜底。 */
const coverImages = work => {
  const direct = safeImage(work.poster), proxy = safeImage(work.posterFallback);
  return work.posterNeedsProxy && proxy ? { image: proxy, fallback: direct } : { image: direct, fallback: proxy };
};
/* 代理偶发 502（源站限流/队列）时先重试一次代理，再退回直连或占位图。 */
function retryProxiedImage(img) {
  const src = img.getAttribute('src') || '';
  if (!src.includes('/api/reading/images/') || img.dataset.proxyRetry) return false;
  img.dataset.proxyRetry = '1';
  const retry = src + (src.includes('?') ? '&' : '?') + 'retry=1';
  setTimeout(() => { if (img.isConnected) img.src = retry; }, 800);
  return true;
}
const normalizeTitle = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const icon = name => `<span class="material-icons-round" aria-hidden="true">${name}</span>`;
const chapterKey = chapter => String(chapter?.id ?? '');

/* 封面优先直连源站；防盗链失败时切到服务端代理，再失败才隐藏破图露出占位封面。 */
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img?.tagName === 'IMG' && img.closest('.reading-cover, .reading-detail-cover'))) return;
  if (retryProxiedImage(img)) return;
  const fallback = img.dataset.fallback;
  if (fallback) { img.removeAttribute('data-fallback'); img.hidden = false; img.src = fallback; return; }
  img.hidden = true;
  img.closest('.reading-detail')?.classList.add('is-no-cover');
}, true);

/* 有些源站会把直连请求挂住，既不返回也不触发 error。图片进入视口附近 3.5 秒仍未加载时，
   自动切到后端代理；只扫描视口附近的货架，离屏的懒加载图不会把服务器打满。 */
const imageFallbackTimers = new WeakMap();
const IMAGE_FALLBACK_DELAY = 3500;
function scheduleImageFallback(img) {
  if (!img?.dataset?.fallback || imageFallbackTimers.has(img)) return;
  /* 已经在走代理的图片不再因超时切回直连（防盗链源直连必失败），交给 error 重试逻辑。 */
  if ((img.getAttribute('src') || '').includes('/api/reading/images/')) return;
  imageFallbackTimers.set(img, setTimeout(() => {
    imageFallbackTimers.delete(img);
    if (img.dataset.fallback && (!img.complete || img.naturalWidth === 0)) {
      const fallback = img.dataset.fallback;
      img.removeAttribute('data-fallback');
      img.hidden = false;
      img.src = fallback;
    }
  }, IMAGE_FALLBACK_DELAY));
}
function scheduleNearbyImageFallbacks() {
  if (document.hidden) return;
  const sections = document.querySelectorAll('#comic-results .shelf-section');
  if (sections.length) {
    for (const section of sections) {
      const rect = section.getBoundingClientRect();
      if (rect.bottom < -400 || rect.top > innerHeight + 400) continue;
      section.querySelectorAll('img[data-fallback]').forEach(scheduleImageFallback);
    }
  } else {
    document.querySelectorAll('#comic-results img[data-fallback]').forEach(scheduleImageFallback);
  }
  document.querySelectorAll('#comic-personal img[data-fallback], #novel-shelves img[data-fallback], #novel-random img[data-fallback], .reading-detail-cover img[data-fallback], .reader-page img[data-fallback]').forEach(scheduleImageFallback);
}
let imageFallbackScanTimer = 0;
function queueImageFallbackScan() {
  if (imageFallbackScanTimer) return;
  imageFallbackScanTimer = setTimeout(() => { imageFallbackScanTimer = 0; scheduleNearbyImageFallbacks(); }, 300);
}
if (typeof window !== 'undefined' && typeof setTimeout === 'function' && typeof setInterval === 'function') {
  window.addEventListener('scroll', queueImageFallbackScan, { passive: true });
  window.addEventListener('resize', queueImageFallbackScan);
  setTimeout(scheduleNearbyImageFallbacks, 1200);
  setTimeout(scheduleNearbyImageFallbacks, 3000);
  setInterval(() => { if (!document.hidden) scheduleNearbyImageFallbacks(); }, 4000);
}

export function alignReadingChapter(chapters, state, entryId) {
  if (!state?.chapterId && !state?.chapterTitle) return null;
  if (String(state.entryId) === String(entryId)) {
    const same = chapters.find(chapter => chapterKey(chapter) === String(state.chapterId));
    if (same) return same;
  }
  const title = normalizeTitle(state.chapterTitle);
  if (!title) return null;
  const matches = chapters.filter(chapter => normalizeTitle(chapter.title) === title);
  return matches.length === 1 ? matches[0] : null;
}

export function initReading({request, getUser, toast, onStateChange = () => {}}) {
  const states = new Map();
  const progressConflicts = new Set();
  let detail = null, reader = null, detailVersion = 0, readerVersion = 0;
  let sourceController, chapterController, contentController, previewController, saveTimer, saveQueue = Promise.resolve();
  let knownWorks = new Map(), sourceEntries = [], chapters = [], selectedEntry = null, previewRef = null;
  const dialog = document.getElementById('reader-dialog');
  const viewport = document.getElementById('reader-viewport');
  const contentBox = document.getElementById('reader-content');
  /* 小说的来源区默认收起（换源按钮才展开），需要定位到它时先展开，否则 scrollIntoView 无效。 */
  function revealSourceSection() {
    const section = document.querySelector('.reading-source-section');
    if (!section) return;
    const toggle = document.querySelector('[data-reading-switch]');
    if (section.hidden) {
      /* 没有换源按钮说明是漫画详情（来源整块收起）：保持原行为，不替它展开。 */
      if (!toggle) return;
      section.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
    }
    section.scrollIntoView({behavior:'smooth', block:'start'});
  }
  const owner = () => getUser()?.id || 'guest';
  const storageKey = () => 'yingji.reading.v1.' + owner();
  const endpoint = id => '/api/reading/works/' + encodeURIComponent(id);
  /* 悬停预取：详情资料与来源列表提前在后台加载，点开时复用同一份请求结果。
     每个作品一个缓存槽，60 秒内复用；请求失败不留缓存，消费端自动回退到实时请求。 */
  const prefetchCache = new Map(), PREFETCH_TTL = 60 * 1000, PREFETCH_MAX = 8;
  function prefetchEntry(id) {
    const entry = prefetchCache.get(String(id));
    return entry && Date.now() - entry.at < PREFETCH_TTL ? entry : null;
  }
  function prefetchWork(id) {
    id = String(id || '');
    if (!id) return null;
    const known = prefetchEntry(id);
    if (known) return known;
    while (prefetchCache.size >= PREFETCH_MAX) prefetchCache.delete(prefetchCache.keys().next().value);
    const entry = { at: Date.now(), work: null, sources: null, workId: id };
    /* 详情壳与来源列表都等这一个 Promise：预取在途时不会重复请求，自动选源也就不会被晚到的响应打断。 */
    entry.ready = Promise.all([
      request(endpoint(id)).catch(() => null),
      request(endpoint(id) + '/sources').catch(() => null),
    ]).then(([work, sources]) => {
      entry.work = work; entry.sources = sources; entry.at = Date.now();
      if (!work && !sources) prefetchCache.delete(id);
      /* 来源到手后顺手把目录也取下来：长篇作品的目录要 2~7 秒，悬停这段提前量正好吸收掉。 */
      entry.entryId = sources?.items?.[0]?.id || null;
      warmChapters(entry);
      return entry;
    });
    prefetchCache.set(id, entry);
    return entry;
  }
  /* 目录预热：只对「最后悬停的那一张卡」在 350 毫秒后发起一次请求，
     扫视货架不会把每个源都打一遍；失败不记状态，下次悬停还能重试。 */
  let warmTimer = 0;
  function warmChapters(entry) {
    const entryId = entry?.entryId;
    if (!entryId || entry.chaptersWarm) return;
    clearTimeout(warmTimer);
    warmTimer = setTimeout(() => {
      if (entry.chaptersWarm) return;
      if (cacheGet(chaptersCache, entryId)) { entry.chaptersWarm = true; return; }
      entry.chaptersWarm = true;
      request('/api/reading/entries/' + encodeURIComponent(entryId) + '/chapters')
        .then(data => {
          if (!data?.items) return;
          cacheSet(chaptersCache, entryId, data);
          /* 目录到手后连正文一起预热：点开详情时目录和正文都已经是现成的，
             不会出现「章节列表出来了、正文还在转圈」。 */
          warmContent(entry, entryId, data.items);
        })
        .catch(() => { entry.chaptersWarm = false; });
    }, 350);
  }
  const prefetchValue = async (entry, key) => { if (!entry) return null; await entry.ready; return entry[key]; };
  let records = readRecords(), recordsOwner = owner();
  function syncOwner() {
    if (recordsOwner === owner()) return;
    states.clear(); knownWorks.clear(); progressConflicts.clear();
    recordsOwner = owner(); records = readRecords();
  }

  function readRecords() {
    try {
      const data = JSON.parse(localStorage.getItem(storageKey()) || '{}');
      return data && !Array.isArray(data) && typeof data === 'object' ? data : {};
    } catch { return {}; }
  }
  function remember(work, state) {
    if (!work?.id || !state) return;
    const current = {...state, updatedAt: state.updatedAt || Date.now()};
    states.set(work.id, current);
    records[work.id] = {work: compactWork(work), state: current};
    const keys = Object.keys(records).sort((a, b) => Number(records[b]?.state?.updatedAt || 0) - Number(records[a]?.state?.updatedAt || 0));
    for (const key of keys.slice(200)) delete records[key];
    try { localStorage.setItem(storageKey(), JSON.stringify(records)); } catch {}
  }
  function compactWork(work) {
    const {id,title,originalTitle,channel,poster,director,author,year,genres,countries,language,summarySource} = work;
    return {id,title,originalTitle,channel,poster,director,author,year,summary:descriptionOf(work).slice(0,2000),summarySource,genres:genres || [],countries:countries || [],language};
  }
  function getState(id) { syncOwner(); return states.get(id) || records[id]?.state || null; }
  function rememberWork(work) { if (work?.id) knownWorks.set(work.id, work); }
  const getWork = id => knownWorks.get(String(id)) || null;
  function announce(text, error = false) {
    const node = document.getElementById('reader-save-status');
    if (node) { node.textContent = text; node.classList.toggle('is-error', error); }
  }
  function saveState(work, patch, {quiet = false} = {}) {
    const savedOwner = owner();
    const task = async () => {
      if (owner() !== savedOwner) return null;
      if (patch.entryId !== undefined && progressConflicts.has(work.id)) { if (reader?.work.id === work.id) announce('另一处进度已更新，请重新打开作品详情', true); return null; }
      const previous = getState(work.id) || {};
      if (!getUser()) {
        const next = {...previous, ...patch, ...(patch.chapterId ? {historyAt:Date.now()} : {}), updatedAt: Date.now()};
        remember(work, next); onStateChange(work, next); if (detail?.work.id === work.id) updateDetailState();
        if (reader?.work.id === work.id) announce('已保存在此浏览器');
        return next;
      }
      try {
        const response = await request(endpoint(work.id) + '/state', {method:'PUT', body:{...patch, expectedRevision:Number(previous.revision) || 0}, keepalive:true});
        if (owner() !== savedOwner) return null;
        const next = response.state || {...previous, ...patch};
        remember(work, next); onStateChange(work, next); if (detail?.work.id === work.id) updateDetailState();
        if (reader?.work.id === work.id) announce('进度已同步');
        return next;
      } catch (error) {
        if (error.status === 409) { progressConflicts.add(work.id); if (error.data?.state) remember(work, error.data.state); }
        if (reader?.work.id === work.id) announce(error.status === 409 ? '另一处进度已更新，请重新打开详情继续' : '进度未同步，稍后重试', true);
        if (!quiet) toast(error.message || '保存失败，请重试');
        throw error;
      }
    };
    const operation = saveQueue.then(task);
    saveQueue = operation.catch(() => {});
    return operation;
  }

  function card(work, index = 0, showHistory = false) {
    rememberWork(work);
    const state = work.readingState || getState(work.id);
    const { image, fallback: imageFallback } = coverImages(work);    /* 进度条：历史与收藏卡都显示（收藏同样记录了阅读进度）；只浏览未阅读的不显示。 */
    const progress = (() => {
      const index = Number(state?.chapterIndex), total = Number(state?.chapterTotal);
      if (!state?.chapterId || !Number.isFinite(index) || index < 0) return null;
      const done = total > 0 ? Math.min(index + 1, total) : index + 1;
      const label = total > 0 ? `已看 ${done} / ${total} 章` : `已看 ${done} 章`;
      const fill = total > 0 ? Math.min(100, Math.max(2, Math.round((index + 1) / total * 100))) : 100;
      /* 只画海报底边一条彩条，文字信息放在 title 里，hover 才出现。 */
      return `<span class="reading-progress" title="${esc(label)} · ${fill}%"><span class="reading-progress-fill" style="width:${fill}%"></span></span>`;
    })();
    /* 记录自带章节信息：源失效后仍看得出停在第几话、章节叫什么。 */
    const chapterLine = (() => {
      const index = Number(state?.chapterIndex);
      const hasIndex = Number.isFinite(index) && index >= 0 && (state?.chapterId || state?.chapterTitle);
      const title = String(state?.chapterTitle || '').trim();
      if (!hasIndex && !title) return '';
      const unit = work.channel === 'comic' ? '话' : '章';
      const head = hasIndex ? `第 ${index + 1} ${unit}` : '';
      const text = [head, title].filter(Boolean).join(' · ');
      return `<p class="reading-chapter-line" title="${esc(text)}">${esc(text)}</p>`;
    })();
    const staleBadge = work.unavailable ? `<span class="reading-stale-badge" title="来源已停用或作品快照已丢失">来源信息已失效</span>` : '';
    return `<article class="movie-card reading-card" style="--delay:${Math.min(index,11)*22}ms;--reading-accent:${work.channel === 'comic' ? '#ac83d8' : '#d9ad70'}"><a class="poster-link cardImageContainer reading-cover" href="${esc(detailURL(work,readPageRoute(location.href).state))}" data-movie="${esc(work.id)}" aria-label="查看${esc(work.title)}详情"><span class="reading-cover-fallback">${icon(work.channel === 'comic' ? 'auto_stories' : 'menu_book')}<span>${esc(work.title)}</span></span>${image ? `<img src="${esc(image)}" data-fallback="${esc(imageFallback)}" alt="${esc(work.title)}封面" loading="lazy" decoding="async" referrerpolicy="no-referrer" width="400" height="600">` : ''}${state?.favorite ? `<span class="reading-favorite-badge" title="已收藏">${icon('bookmark')}</span>` : ''}${!showHistory && work.sourceCount ? `<span class="reading-source-badge">${Number(work.sourceCount)} 个来源</span>` : ''}<span class="poster-overlay"><span>${icon('auto_stories')}查看作品详情</span></span>${progress ? progress : ''}</a><a class="movie-title" href="${esc(detailURL(work,readPageRoute(location.href).state))}" data-movie="${esc(work.id)}" title="${esc(work.title)}">${esc(work.title)}</a>${chapterLine}${staleBadge}</article>`;
  }

  async function getLibrary(kind, {favorite = false} = {}) {
    syncOwner();
    const savedOwner = owner();
    if (getUser()) {
      const response = await request('/api/reading/library?' + new URLSearchParams({kind, ...(favorite ? {favorite:'true'} : {})}));
      if (owner() !== savedOwner) return {items:[]};
      for (const work of response.items || []) { rememberWork(work); if (work.readingState) remember(work, work.readingState); }
      return response;
    }
    records = readRecords();
    let items = Object.values(records).filter(record => record?.work?.channel === kind && (favorite ? record.state?.favorite : record.state?.historyAt || record.state?.chapterId)).sort((a,b) => Number(b.state?.historyAt || b.state?.updatedAt || 0) - Number(a.state?.historyAt || a.state?.updatedAt || 0)).map(record => ({...record.work, readingState:record.state}));
    // Image tickets expire and the server can restart. Refresh metadata in one
    // bounded request while retaining each visitor's local reading state.
    if(items.length){try{const latest=await request('/api/movies/lookup',{method:'POST',body:{ids:items.map(item=>item.id)}}),byId=new Map((latest.items||[]).map(item=>[item.id,item]));items=items.map(item=>({...item,...byId.get(item.id),readingState:item.readingState}));}catch{}}
    if (owner() !== savedOwner) return {items:[]};
    return {items};
  }

  function visit(work) {
    const savedOwner = owner();
    const task = async () => {
      if (owner() !== savedOwner) return;
      const previous = getState(work.id) || {};
      const next = getUser() ? (await request(endpoint(work.id) + '/history', {method:'PUT', body:{}})).state : {...previous, historyAt:Date.now(), updatedAt:Date.now()};
      if (owner() !== savedOwner) return;
      remember(work, next); onStateChange(work, next);
      if (detail?.work.id === work.id) updateDetailState();
    };
    const operation = saveQueue.then(task); saveQueue = operation.catch(() => {});
    return operation;
  }
  async function clearHistory(kind, id) {
    await saveQueue;
    if (getUser()) await request(id ? endpoint(id) + '/history' : '/api/reading/history?kind=' + encodeURIComponent(kind), {method:'DELETE'});
    for (const [key, record] of Object.entries(records)) {
      if (record.work?.channel !== kind || (id && key !== id)) continue;
      const next = {...record.state, historyAt:0, chapterId:null, chapterTitle:'', chapterIndex:0, entryId:null, position:0, page:0};
      if (next.favorite) { records[key] = {...record, state:next}; states.set(key, next); }
      else { delete records[key]; states.delete(key); }
    }
    try { localStorage.setItem(storageKey(), JSON.stringify(records)); } catch {}
    onStateChange();
  }

  function unmountDetail() {
    if (detail?.inline) saveInlineProgress();
    detailVersion++; sourceController?.abort(); chapterController?.abort(); previewController?.abort();
    detail = null; selectedEntry = null; sourceEntries = []; chapters = []; previewRef = null;
    if (dialog.open) closeReader();
  }

  function renderDetailShell(work) {
    const state = getState(work.id);
    const { image, fallback: imageFallback } = coverImages(work);
    const author = work.author || work.director || '作者资料暂未收录';
    const type = work.channel === 'comic' ? '漫画' : '小说';
    const container = document.getElementById('detail-body');
    container.innerHTML = `<div class="reading-detail" data-reading-kind="${work.channel}"><div class="reading-detail-summary"><div class="reading-detail-cover reading-cover"><span class="reading-cover-fallback">${icon(work.channel === 'comic' ? 'auto_stories' : 'menu_book')}</span>${image ? `<img src="${esc(image)}" data-fallback="${esc(imageFallback)}" alt="${esc(work.title)}封面" decoding="async" referrerpolicy="no-referrer" width="400" height="600">` : ''}</div><div class="reading-detail-copy"><p class="reading-eyebrow">映集 · ${type}</p><h2 id="detail-title">${esc(work.title)}</h2>${work.originalTitle && work.originalTitle !== work.title ? `<p class="reading-original-title">${esc(work.originalTitle)}</p>` : ''}<p class="reading-author">${esc(author)}</p><div class="reading-tags">${[work.year, ...(work.genres || []).slice(0,5)].filter(Boolean).map(tag => `<span>${esc(tag)}</span>`).join('')}</div><p class="reading-description">${esc(descriptionOf(work) || '暂无作品简介，选择来源后可查看该来源的资料。')}</p><div class="reading-detail-actions"><button type="button" class="btn btn-play" data-reading-start>${icon('menu_book')}${state?.chapterTitle ? '继续阅读' : '选择来源阅读'}</button><button type="button" class="btn btn-info" data-reading-favorite aria-pressed="${!!state?.favorite}">${icon(state?.favorite ? 'bookmark' : 'bookmark_border')}<span>${state?.favorite ? '已收藏' : '收藏作品'}</span></button></div><p class="reading-resume-note" id="reading-resume-note">${state?.chapterTitle ? '上次读到：' + esc(state.chapterTitle) : getUser() ? '收藏与进度会随账号保存。' : '当前为访客，收藏与进度保存在此浏览器。'}</p></div></div><section class="reading-preview-section" id="reading-preview-section" hidden aria-labelledby="reading-preview-title"><div class="reading-section-heading"><div><p class="reading-eyebrow" id="reading-preview-eyebrow">章节内容</p><h3 id="reading-preview-title">章节内容</h3></div><button type="button" class="reading-small-button" data-reading-expand>${icon('open_in_full')}在阅读器中打开</button></div><div id="reading-preview" class="reading-preview" role="button" tabindex="0" aria-label="点击在阅读器中打开这一章"></div></section><section class="reading-source-section" aria-labelledby="reading-source-title"><div class="reading-section-heading"><div><p class="reading-eyebrow">选择适合你的阅读来源</p><h3 id="reading-source-title">阅读来源</h3></div><button type="button" class="reading-small-button" data-reading-search>${icon('refresh')}查找来源</button></div><form id="reading-source-search" class="reading-source-search"><label for="reading-source-query" class="sr-only">使用书名或别名查找来源</label><input id="reading-source-query" maxlength="100" value="${esc(work.title)}" placeholder="换个书名或别名查找"><button type="submit">查找</button></form><div id="reading-sources" aria-live="polite"><p class="reading-muted">正在读取来源…</p></div></section><section class="reading-chapter-section" id="reading-chapter-section" hidden aria-labelledby="reading-chapter-title"><div class="reading-section-heading"><div><p class="reading-eyebrow" id="reading-selected-source"></p><h3 id="reading-chapter-title">章节目录</h3></div><button type="button" class="reading-small-button" data-reading-reverse>${icon('swap_vert')}倒序</button></div><p id="reading-alignment" class="reading-alignment" hidden></p><label class="reading-chapter-filter"><span class="sr-only">搜索章节</span><input id="reading-chapter-query" type="search" placeholder="搜索章节名称" autocomplete="off"></label><div id="reading-chapters" class="reading-chapter-list"></div></section></div>`;
    {
      /* 漫画与小说共用内嵌阅读：来源与章节目录先收起，详情页直接把整章内容铺开。
         头部是「封面左上 + 右侧标题/作者/标签/简介/收藏」，去掉继续阅读与上次读到提示；
         目录、换源、上一章/下一章都在底部工具栏里。 */
      container.querySelector('.reading-source-section')?.setAttribute('hidden', '');
      container.querySelector('#reading-chapter-section')?.setAttribute('hidden', '');
      container.querySelectorAll('[data-reading-expand]').forEach(node => node.remove());
      container.querySelector('[data-reading-start]')?.remove();
      container.querySelector('#reading-resume-note')?.remove();
      container.querySelector('.reading-detail')?.classList.add('reading-detail-inline');
      /* 宽屏用封面做一层虚化背景，版式对齐电影详情。 */
      const resuming = Number(getState(work.id)?.chapterIndex) > 0;
      if (image && !resuming) container.querySelector('.reading-detail')?.insertAdjacentHTML('afterbegin', `<div class="reading-detail-backdrop" aria-hidden="true"><img src="${esc(image)}" alt=""></div>`);
      /* 章节内容移到封面大图之外，背景虚化只包住头部。 */
      const shell = container.querySelector('.reading-detail'), sectionBox = container.querySelector('#reading-preview-section');
      if (shell && sectionBox) shell.after(sectionBox);
      /* 返回按钮放进封面里：跟内容一起滚动，不悬浮在正文上。 */
      if (shell) {
        shell.style.position = 'relative';
        /* 只有第一话才显示封面头部；读到后面的话直接进内容。 */
        if (Number(getState(work.id)?.chapterIndex) > 0) shell.classList.add('is-chapter-hidden');
        const back = document.createElement('button');
        back.type = 'button'; back.id = 'detail-inline-back'; back.className = 'reading-inline-back';
        back.setAttribute('aria-label', '返回上一页');
        back.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        back.addEventListener('click', () => document.getElementById('close-detail')?.click());
        shell.insertBefore(back, shell.firstChild);
      }
      container.querySelector('#reading-preview-section')?.classList.add('is-inline');
      const firstPreview = container.querySelector('#reading-preview');
      const firstSection = container.querySelector('#reading-preview-section');
      if (firstSection) firstSection.hidden = false;
      if (firstPreview) { firstPreview.className = 'reading-preview reading-preview-inline'; firstPreview.innerHTML = spinnerHTML('正在加载章节内容…'); }
      container.querySelector('#reading-preview-section .reading-section-heading')?.setAttribute('hidden', '');
      wireInlineReader();
    }
    /* 内嵌模式会移除继续阅读按钮与上次读到提示，绑定一律允许元素不存在。 */
    container.querySelector('[data-reading-favorite]')?.addEventListener('click', toggleFavorite);
    container.querySelector('[data-reading-start]')?.addEventListener('click', continueReading);
    container.querySelector('[data-reading-search]')?.addEventListener('click', () => loadSources(true));
    container.querySelector('#reading-source-search')?.addEventListener('submit', event => { event.preventDefault(); loadSources(true); });
    container.querySelector('#reading-chapter-query')?.addEventListener('input', () => { detail.chapterVisible=160; renderChapters(); });
    container.querySelector('[data-reading-reverse]')?.addEventListener('click', event => { detail.reversed = !detail.reversed; event.currentTarget.innerHTML = icon('swap_vert') + (detail.reversed ? '正序' : '倒序'); renderChapters(); });
    const previewBox = container.querySelector('#reading-preview');
    previewBox.addEventListener('click', event => {
      const retry = event.target.closest('.reader-image-retry');
      if (retry) { const image = retry.closest('.reader-page').querySelector('img'), src = image.getAttribute('src'); if (src) { retry.textContent = '正在重新加载…'; image.removeAttribute('src'); image.src = src; } return; }
      if (event.target.closest('[data-preview-retry]')) return;
      if (detail?.inline) return;
      openPreviewReader();
    });
    previewBox.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (!detail?.inline) openPreviewReader(); } });
    container.querySelectorAll('[data-reading-expand]').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); openPreviewReader(); }));
  }

  async function mountDetail(work) {
    unmountDetail();
    const version = detailVersion;
    /* 漫画与小说都走内嵌阅读：正文直接在详情页往下滚。 */
    rememberWork(work); detail = {work, version, reversed:false, inline: true};
    renderDetailShell(work);
    const prefetch = prefetchEntry(work.id);
    const dataPromise = saveQueue.then(async () => prefetch ? (await prefetchValue(prefetch, 'work')) || request(endpoint(work.id)) : request(endpoint(work.id))).then(data => {
      if (!detail || version !== detailVersion) return;
      if (data.state) remember(data.work || work, data.state);
      else if (getUser()) { states.delete(work.id); delete records[work.id]; }
      progressConflicts.delete(work.id);
      if (data.work) { detail.work = {...work, ...data.work}; rememberWork(detail.work); updateDetailMetadata(detail.work); }
      updateDetailState();
      /* 服务端进度晚于来源自动选中到达时，按续看章节刷新预览。 */
      if (selectedEntry && chapters.length) loadPreview();
    }).catch(error => { const note = document.getElementById('reading-resume-note'); if (note && detail && version === detailVersion) note.textContent = getUser() ? '阅读记录暂时无法加载：' + error.message : '访客记录保存在此浏览器。'; });
    detail.stateReady = dataPromise.then(() => {
      if (detail?.version !== version) return;
      return visit(detail.work).catch(error => {
        const note = document.getElementById('reading-resume-note');
        if (note && detail?.version === version) note.textContent = '历史记录未同步：' + error.message;
      });
    });
    await loadSources(false);
    await dataPromise;
  }

  function updateDetailMetadata(work) {
    const title = document.getElementById('detail-title'); if (title) title.textContent = work.title;
    const tags = document.querySelector('.reading-tags'); if (tags) tags.innerHTML = [work.year, ...(work.genres || []).slice(0,5)].filter(Boolean).map(tag => `<span>${esc(tag)}</span>`).join('');
    const author = document.querySelector('.reading-author'); if (author) author.textContent = work.author || work.director || '作者资料暂未收录';
    const description = document.querySelector('.reading-description'); if (description) description.textContent = descriptionOf(work) || '暂无作品简介，选择来源后可查看该来源的资料。';
    const image = document.querySelector('.reading-detail-cover img');
    const { image: url, fallback } = coverImages(work);
    if (image) image.dataset.fallback = fallback || '';
    if (url && image && image.getAttribute('src') !== url) { image.hidden = false; image.src = url; image.alt = work.title + '封面'; }
    else if (url && !image) { const element = document.createElement('img'); element.src = url; element.dataset.fallback = fallback || ''; element.alt = work.title + '封面'; element.width = 400; element.height = 600; document.querySelector('.reading-detail-cover')?.append(element); }
  }

  function updateDetailState() {
    if (!detail) return;
    const state = getState(detail.work.id), favorite = document.querySelector('[data-reading-favorite]');
    if (favorite) { favorite.setAttribute('aria-pressed', String(!!state?.favorite)); favorite.innerHTML = icon(state?.favorite ? 'bookmark' : 'bookmark_border') + `<span>${state?.favorite ? '已收藏' : '收藏作品'}</span>`; }
    const start = document.querySelector('[data-reading-start]');
    if (start) start.innerHTML = icon('menu_book') + (state?.chapterTitle ? '继续阅读' : selectedEntry ? '开始阅读' : '选择来源阅读');
    const note = document.getElementById('reading-resume-note');
    if (note && state?.chapterTitle) note.textContent = '上次读到：' + state.chapterTitle;
  }
  async function toggleFavorite(event) {
    const work = detail?.work; if (!work) return;
    const button = event.currentTarget; button.disabled = true;
    try { await detail?.stateReady; if (detail?.work.id !== work.id) return; const state = await saveState(work, {favorite:!getState(work.id)?.favorite}); if (detail?.work.id === work.id) updateDetailState(); if (state) toast(state.favorite ? '已加入收藏' : '已取消收藏'); }
    catch {} finally { button.disabled = false; }
  }
  async function loadSources(search) {
    if (!detail) return;
    sourceController?.abort(); chapterController?.abort();
    const controller = sourceController = new AbortController(), version = detailVersion, work = detail.work;
    selectedEntry = null; chapters = []; previewRef = null; previewController?.abort();
    const chapterSection = document.getElementById('reading-chapter-section'); if (chapterSection) chapterSection.hidden = true;
    const previewSection = document.getElementById('reading-preview-section');
    /* 漫画详情是内嵌阅读：加载期间保留内容区并转圈，避免打开后一片空白。 */
    if (previewSection) previewSection.hidden = !detail.inline;
    if (detail.inline) { const previewBox = document.getElementById('reading-preview'); if (previewBox) { previewBox.className = 'reading-preview reading-preview-inline'; previewBox.innerHTML = spinnerHTML('正在读取章节目录…'); } }
    const box = document.getElementById('reading-sources');
    box.innerHTML = `<div class="reading-loading">${icon('travel_explore')}<span>${search ? '正在查找可用来源…' : '正在读取来源…'}</span></div>`;
    try {
      const query = document.getElementById('reading-source-query')?.value.trim() || work.title;
      /* 非搜索加载优先消费悬停预取的来源列表：点开时来源已经就绪，不再重复请求。 */
      const prefetch = search ? null : prefetchEntry(work.id);
      const data = (prefetch && await prefetchValue(prefetch, 'sources')) || await request(endpoint(work.id) + '/sources' + (search ? '/search' : ''), {method:search ? 'POST' : 'GET', ...(search ? {body:{q:query}} : {}), signal:controller.signal});
      if (!detail || version !== detailVersion || controller.signal.aborted) return;
      sourceEntries = data.items || [];
      renderSources(data.errors || data.warnings || []);
      const state = getState(work.id);
      if (state?.entryId && sourceEntries.some(entry => String(entry.id) === String(state.entryId))) selectSource(state.entryId, false);
      else if (sourceEntries.length === 1) selectSource(sourceEntries[0].id, false);
    } catch (error) {
      if (error.name === 'AbortError' || !detail || version !== detailVersion) return;
      box.innerHTML = `<div class="reading-empty"><p>${esc(error.message)}</p><button type="button" class="btn btn-info" data-source-retry>重试加载</button></div>`;
      box.querySelector('[data-source-retry]').onclick = () => loadSources(search);
    }
  }
  function renderSources(errors = []) {
    const box = document.getElementById('reading-sources'); if (!box || !detail) return;
    const warning = errors.length ? `<p class="reading-warning">${esc(errors.map(error => typeof error === 'string' ? error : error.message || error.error || '部分来源暂时不可用').join('；'))}</p>` : '';
    if (!sourceEntries.length) {
      box.innerHTML = `<div class="reading-empty">${icon('travel_explore')}<h4>还没有匹配到阅读来源</h4><p>点击“查找来源”，或换一个书名、原名重新搜索。</p><p>如果尚未接入来源，请联系站点管理员。</p></div>${warning}`;
      return;
    }
    box.innerHTML = `<div class="reading-source-list">${sourceEntries.map(entry => `<button type="button" class="reading-source-option${String(selectedEntry?.id) === String(entry.id) ? ' is-selected' : ''}" data-reading-entry="${esc(entry.id)}" aria-pressed="${String(selectedEntry?.id) === String(entry.id)}"><span class="reading-source-symbol">${icon('auto_stories')}</span><span class="reading-source-copy"><strong>${esc(entry.sourceName || '阅读来源')}</strong><span>${esc(entry.title || detail.work.title)}${entry.author ? ' · ' + esc(entry.author) : ''}</span></span>${icon('chevron_right')}</button>`).join('')}</div>${warning}`;
    box.querySelectorAll('[data-reading-entry]').forEach(button => button.addEventListener('click', () => selectSource(button.dataset.readingEntry, true)));
  }
  async function selectSource(entryId, scroll = false) {
    const entry = sourceEntries.find(item => String(item.id) === String(entryId)); if (!entry || !detail) return;
    chapterController?.abort(); const controller = chapterController = new AbortController(), version = detailVersion;
    selectedEntry = entry; chapters = []; detail.chapterVisible=160; renderSources();
    const section = document.getElementById('reading-chapter-section'); if (section && !detail.inline) section.hidden = false;
    document.getElementById('reading-selected-source').textContent = entry.sourceName || '已选来源';
    document.getElementById('reading-chapters').innerHTML = '<p class="reading-muted">正在加载章节目录…</p>';
    document.getElementById('reading-alignment').hidden = true;
    if (scroll) section.scrollIntoView({behavior:'smooth', block:'start'});
    /* 目录到手就立刻铺满界面：正文是另一条独立的请求，慢也只在正文区显示进度。 */
    const showChapters = data => {
      chapters = data.items || [];
      detail.sourceAlignment = { entryId: entry.id, resume: data.resume || null };
      const state = getState(detail.work.id), matched = alignedChapter(state);
      const note = document.getElementById('reading-alignment');
      if (state?.chapterTitle) {
        note.hidden = false;
        note.textContent = matched ? `已找到上次章节：${matched.title}` : `上次读到“${state.chapterTitle}”，请在这个来源确认对应章节。`;
      }
      updateDetailState();
      /* 抢跑时用的是本地暂存对象：目录回来后换成真章节，标题与上下话按钮才准。 */
      if (detail.inline && detail.inlineChapter) {
        const real = chapters.find(item => chapterKey(item) === chapterKey(detail.inlineChapter));
        if (real) detail.inlineChapter = real;
      }
      /* 收藏/历史里的书：正文已经按上次位置跑起来了就不再重拉，目录只负责把列表补齐。 */
      const matchedNow = alignedChapter(getState(detail.work.id));
      const alreadyShown = previewRef?.chapter && matchedNow && chapterKey(previewRef.chapter) === chapterKey(matchedNow)
        && document.querySelector('#reading-preview .reader-page');
      if (alreadyShown) {
        if (detail.inlineChapter) detail.inlineChapter = matchedNow;
        /* 真实目录到了，章节序号才准：顶部栏显隐与上下话按钮按新序号重算。 */
        document.querySelector('.reading-detail')?.classList.toggle('is-chapter-hidden', currentInlineIndex() > 0);
        updateDetailTopbar();
        updateDetailToolbar(document.querySelectorAll('#reading-preview .reader-page').length);
        if (!document.getElementById('detail-directory')?.hidden) renderInlineDirectory();
      } else loadPreview();
      /* 内嵌阅读的章节区块是收起的，画了也看不见；等正文请求发出后再补，别抢首屏。 */
      if (!detail.inline) renderChapters();
      else setTimeout(() => { if (detail && detail.version === version) renderChapters(); }, 40);
    };
    /* 收藏/历史里的书：不等目录，先用保存的章节号把正文拉起来——目录慢几秒也不耽误看。 */
    const savedState = getState(detail.work.id);
    if (savedState?.entryId && String(savedState.entryId) === String(entry.id) && savedState.chapterId) {
      chapters = [{ id: String(savedState.chapterId), title: savedState.chapterTitle || '上次读到', number: 0 }];
      loadPreview(null, { quiet: true });
    }
    /* 内存 → 本地留档：任一份命中都先把目录画出来，正文紧跟着开始加载。 */
    const memory = cacheGet(chaptersCache, entry.id);
    if (memory) { showChapters(memory); return; }
    const stored = readStoredChapters(entry.id);
    let shownFast = false;
    if (stored?.items?.length) { showChapters(stored); shownFast = true; }
    try {
      const data = await request('/api/reading/entries/' + encodeURIComponent(entry.id) + '/chapters', {signal:controller.signal});
      if (!detail || version !== detailVersion || controller.signal.aborted || selectedEntry?.id !== entry.id) return;
      if (data?.items) {
        cacheSet(chaptersCache, entry.id, data);
        /* 打开过的都留一份本地目录（上限 CHAPTER_STORE_MAX 部）：下次点开不用再等源站目录，
           正文可以立刻抢跑。纯浏览也不会无限增长。 */
        storeChapters(entry.id, data);
      }
      /* 已经用本地目录铺过界面：只有条目真的变了（出新话/换了内容）才重画，避免正文被重置。 */
      if (shownFast && data?.items?.length === chapters.length && String(data.items[0]?.id) === String(chapters[0]?.id)) {
        detail.sourceAlignment = { entryId: entry.id, resume: data.resume || detail.sourceAlignment?.resume || null };
        return;
      }
      showChapters(data);
    } catch (error) {
      if (error.name === 'AbortError' || !detail || version !== detailVersion) return;
      /* 本地目录已经能看，后台校准失败就静默保留，不把界面推回错误态。 */
      if (shownFast) return;
      previewRef = null; previewController?.abort();
      /* 目录失败也保留「章节内容」区：来源已经自动选中，就地给出失败原因与重试，而不是整块消失。 */
      const previewSection = document.getElementById('reading-preview-section'), previewBox = document.getElementById('reading-preview');
      if (previewSection && previewBox) {
        previewSection.hidden = false;
        document.getElementById('reading-preview-eyebrow').textContent = entry.sourceName || '阅读来源';
        document.getElementById('reading-preview-title').textContent = '章节内容';
        previewBox.className = 'reading-preview';
        previewBox.innerHTML = `<div class="reading-empty"><p>${esc(error.message)}</p><button class="btn btn-info" type="button" data-preview-retry>重试加载这一话</button></div>`;
        previewBox.querySelector('[data-preview-retry]').onclick = event => { event.stopPropagation(); selectSource(entry.id, false); };
      }
      document.getElementById('reading-chapters').innerHTML = `<div class="reading-empty"><p>${esc(error.message)}</p>${/403|地区|region|反爬/i.test(error.message) ? '<p class="reading-muted">该来源可能限制了服务器所在地区，可在下方换一个来源，或用其他书名查找。</p>' : ''}<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><button class="btn btn-info" type="button" data-chapter-retry>重试目录</button><button class="btn btn-info" type="button" data-chapter-other-source>查找其他来源</button></div></div>`;
      document.querySelector('[data-chapter-retry]').onclick = () => selectSource(entry.id);
      document.querySelector('[data-chapter-other-source]')?.addEventListener('click', () => { loadSources(true); document.getElementById('reading-source-query')?.focus(); });
    }
  }
  function alignedChapter(state) {
    const alignment=detail?.sourceAlignment;
    if (getUser() && alignment?.entryId===selectedEntry?.id && alignment.resume?.chapterId)
      return chapters.find(chapter=>chapterKey(chapter)===String(alignment.resume.chapterId)) || null;
    return alignReadingChapter(chapters,state,selectedEntry?.id);
  }
  function renderChapters() {
    const box = document.getElementById('reading-chapters'); if (!box || !detail) return;
    const query = normalizeTitle(document.getElementById('reading-chapter-query')?.value);
    let items = chapters.filter(chapter => !query || normalizeTitle(chapter.title).includes(query));
    if (detail.reversed) items = items.slice().reverse();
    const active = alignedChapter(getState(detail.work.id));
    const visible=detail.chapterVisible||160;
    box.innerHTML = items.length ? items.slice(0,visible).map(chapter => `<button type="button" class="reading-chapter${active && chapterKey(active) === chapterKey(chapter) ? ' is-current' : ''}" data-reading-chapter="${esc(chapterKey(chapter))}" title="${esc(chapter.title)}">${chapter.volume ? `<small>${esc(chapter.volume)}</small>` : ''}<span>${esc(chapter.title || '未命名章节')}</span>${active && chapterKey(active) === chapterKey(chapter) ? '<em>上次阅读</em>' : ''}</button>`).join('')+(items.length>visible?`<button type="button" class="reading-small-button" data-chapter-more>显示更多（已显示 ${visible} / ${items.length}）</button>`:'') : `<p class="reading-muted">${query ? '没有匹配的章节。' : '这个来源还没有章节，试试其他来源。'}</p>`;
    box.querySelector('[data-chapter-more]')?.addEventListener('click',()=>{detail.chapterVisible=visible+160;renderChapters();});
    box.querySelectorAll('[data-reading-chapter]').forEach(button => button.addEventListener('click', () => {
      const chapter = chapters.find(item => chapterKey(item) === button.dataset.readingChapter);
      if (!chapter || !selectedEntry) return;
      const state = getState(detail.work.id), matched = alignedChapter(state);
      openReader(detail.work, selectedEntry, chapter, matched && chapterKey(matched) === chapterKey(chapter) && String(state?.entryId)===String(selectedEntry.id) ? state : null);
    }));
  }
  async function continueReading() {
    if (!detail) return;
    if (detail.inline) {
      /* 漫画详情内嵌阅读：直接回到「章节内容」，不再进阅读器。 */
      if (!sourceEntries.length) await loadSources(true);
      const section = document.getElementById('reading-preview-section');
      const pages = document.querySelectorAll('#reading-preview .reader-page');
      if (detail.inlineResume && pages.length) { restoreInlinePage(Math.min(pages.length - 1, Number(detail.inlineResume.page) || 0)); return; }
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const state = getState(detail.work.id);
    if (state?.entryId) {
      if (!selectedEntry || String(selectedEntry.id) !== String(state.entryId)) await selectSource(state.entryId);
      if (!detail) return;
      const chapter = alignedChapter(state);
      if (chapter && selectedEntry) { openReader(detail.work, selectedEntry, chapter, state); return; }
    }
    if (selectedEntry && chapters.length) {
      const matched = alignedChapter(state);
      const chapter = matched || chapters[0];
      openReader(detail.work, selectedEntry, chapter, matched && String(state?.entryId) === String(selectedEntry.id) ? state : null);
      return;
    }
    revealSourceSection();
    if (!sourceEntries.length) await loadSources(true);
    else if (sourceEntries.length === 1 && !selectedEntry) await selectSource(sourceEntries[0].id, true);
  }

  /* 章节内容预览：详情打开后自动选中来源，下方直接展示当前章节内容，点击进入阅读器选集。 */
  const PREVIEW_PAGES = 4, PREVIEW_PARAGRAPHS = 12;
  /* 本次会话的章节列表与章节内容缓存：重开刚看过的作品直接复用，不再等源站。 */
  /* 目录与正文都在内存里留久一点：正文一章几十 KB，60 条也就一两 MB，
     换来的是同一本书来回翻时不再等源站。 */
  const chaptersCache = new Map(), contentCache = new Map(), CACHE_TTL = 30 * 60 * 1000, CACHE_MAX = 60;
  const cacheGet = (map, key) => { const hit = map.get(key); if (!hit) return null; if (Date.now() - hit.at > CACHE_TTL) { map.delete(key); return null; } return hit.value; };
  const cacheSet = (map, key, value) => { while (map.size >= CACHE_MAX) map.delete(map.keys().next().value); map.set(key, { value, at: Date.now() }); };
  /* 目录本地留档：整页刷新、开新标签、服务端重启之后，再打开同一部作品
     也能先把完整目录铺出来，不用干等着源站（长篇要 2~7 秒）。 */
  const CHAPTER_STORE = 'yingji.reading.chapters.v1', CHAPTER_STORE_TTL = 7 * 24 * 60 * 60 * 1000, CHAPTER_STORE_MAX = 12;
  function readStoredChapters(entryId) {
    try {
      const all = JSON.parse(localStorage.getItem(CHAPTER_STORE) || '{}');
      const hit = all[entryId];
      if (!hit || !Array.isArray(hit.items) || !hit.items.length) return null;
      if (Date.now() - Number(hit.at || 0) > CHAPTER_STORE_TTL) return null;
      return { items: hit.items, resume: hit.resume || null };
    } catch { return null; }
  }
  function storeChapters(entryId, data) {
    if (!entryId || !Array.isArray(data?.items) || !data.items.length) return;
    try {
      const all = JSON.parse(localStorage.getItem(CHAPTER_STORE) || '{}');
      all[entryId] = { at: Date.now(), items: data.items, resume: data.resume || null };
      const keys = Object.keys(all);
      /* 只留最近的若干部作品：目录数组不小，别把 localStorage 撑满。 */
      if (keys.length > CHAPTER_STORE_MAX) {
        keys.sort((a, b) => Number(all[a]?.at || 0) - Number(all[b].at || 0))
          .slice(0, keys.length - CHAPTER_STORE_MAX).forEach(key => delete all[key]);
      }
      localStorage.setItem(CHAPTER_STORE, JSON.stringify(all));
    } catch {}
  }
  const spinnerHTML = text => `<div class="reading-loading"><span class="reading-spinner" aria-hidden="true"></span><span>${esc(text)}</span></div>`;
  /* 连续阅读：同一话渲染成一个 section，滚到底自动接下一话。 */
  const pendingFetches = new Map();
  /* 悬停预取的正文：目录一到就把「续读章节或第一章」先抓下来。
     点开详情时 loadPreview 会命中同一个 pendingFetches / contentCache，
     不会出现「章节列表已经出来了，正文还在转圈」。 */
  function warmContent(entry, entryId, items) {
    if (!Array.isArray(items) || !items.length) return;
    let state = null;
    try { state = entry?.workId ? getState(entry.workId) : null; } catch { state = null; }
    const resumeId = state && String(state.entryId) === String(entryId) ? String(state.chapterId || '') : '';
    const chapter = (resumeId && items.find(item => String(item.id) === resumeId)) || items[0];
    if (!chapter) return;
    const key = entryId + ':' + chapterKey(chapter);
    if (cacheGet(contentCache, key) || pendingFetches.has(key)) return;
    const task = request('/api/reading/entries/' + encodeURIComponent(entryId) + '/chapters/' + encodeURIComponent(chapterKey(chapter)), { signal: AbortSignal.timeout(25000) })
      .then(response => { if (response?.content) cacheSet(contentCache, key, response); return response; })
      .finally(() => pendingFetches.delete(key));
    task.catch(() => {});
    pendingFetches.set(key, task);
  }
  function fetchChapterContent(chapter) {
    const key = selectedEntry.id + ':' + chapterKey(chapter);
    const cached = cacheGet(contentCache, key);
    if (cached) return Promise.resolve(cached);
    if (!pendingFetches.has(key)) {
      const task = request('/api/reading/entries/' + encodeURIComponent(selectedEntry.id) + '/chapters/' + encodeURIComponent(chapterKey(chapter)), { signal: AbortSignal.timeout(25000) })
        .then(response => { if (response?.content) cacheSet(contentCache, key, response); pendingFetches.delete(key); return response; })
        .catch(error => { pendingFetches.delete(key); throw error; });
      pendingFetches.set(key, task);
    }
    return pendingFetches.get(key);
  }
  const chapterSectionHTML = (chapter, pages) => `<section class="inline-chapter" data-chapter-id="${esc(chapterKey(chapter))}">${pages.map((page, index) => previewPage(page, index, chapter.title)).join('')}</section>`;
  const chapterDividerHTML = chapter => `<div class="inline-chapter-divider"><span>${esc(chapter.title || (detail?.work.channel === 'novel' ? '下一章' : '下一话'))}</span></div>`;
  const streamNext = () => {
    if (!detail?.streamChapter) return null;
    const index = chapters.findIndex(chapter => chapterKey(chapter) === chapterKey(detail.streamChapter));
    return index >= 0 && index < chapters.length - 1 ? chapters[index + 1] : null;
  };
  /* 静默预热图片：只填 src，走浏览器缓存（immutable），翻过去时几乎秒开。 */
  function preloadChapterImages(pages, count = 3) {
    (pages || []).slice(0, count).forEach(page => {
      const url = safeImage(typeof page === 'string' ? page : page.url);
      if (!url) return;
      const img = new Image();
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => { const fallback = typeof page === 'string' ? '' : safeImage(page.fallback); if (fallback) new Image().src = fallback; };
      img.src = url;
    });
  }
  /* 下一话提前取好，滚到底时直接拼进来，不用等；顺带预热前 3 张图。 */
  function prefetchNextChapter() {
    const next = streamNext();
    if (!next) return;
    fetchChapterContent(next).then(response => preloadChapterImages(response?.content?.pages, 3)).catch(() => {});
  }
  /* 续读场景专用：正文首屏先稳住，下一话的请求和图片预热延后再跑，别跟当前话抢带宽。 */
  let warmNextTimer = 0;
  function warmNextLater() {
    clearTimeout(warmNextTimer);
    warmNextTimer = setTimeout(() => { if (detail?.inline) prefetchNextChapter(); }, 1600);
  }
  let appending = false;
  const inlineTextChapterHTML = (chapter, content) => `<section class="inline-chapter" data-chapter-id="${esc(chapterKey(chapter))}">${(content.paragraphs || []).map(paragraph => `<p>${esc(paragraph)}</p>`).join('')}</section>`;
  async function appendNextChapter() {
    if (!detail?.inline || appending) return;
    const next = streamNext();
    const pagesBox = document.querySelector('#reading-preview .reading-preview-pages');
    if (!next || !pagesBox) return;
    appending = true;
    const more = document.createElement('div');
    more.className = 'inline-chapter-loading';
    more.innerHTML = spinnerHTML(detail.work.channel === 'novel' ? '正在加载下一章…' : '正在加载下一话…');
    pagesBox.append(more);
    try {
      const response = await fetchChapterContent(next);
      if (!detail?.inline) return;
      const content = response?.content || {};
      /* 漫画接图片章节，小说接纯文本章节：同一列里继续往下读，不跳页。 */
      const html = content.type === 'text'
        ? inlineTextChapterHTML(next, content)
        : (content.pages || []).length ? chapterSectionHTML(next, content.pages) : '';
      if (!html) return;
      detail.streamChapter = next;
      pagesBox.insertAdjacentHTML('beforeend', chapterDividerHTML(next) + html);
      prefetchNextChapter();
    } catch { /* 失败就停在当前话，下次滚动再试 */ }
    finally { more.remove(); appending = false; }
  }
  function maybeAppendNext() {
    if (!detail?.inline || !detail.streamChapter) return;
    const remaining = detailDialog.scrollHeight - detailDialog.scrollTop - detailDialog.clientHeight;
    if (remaining < 1400) appendNextChapter();
  }
  /* 只回收“当前话之前”的旧章节（保留上一话），当前话及后面已加载的内容都不动，
     这样往回翻再往前翻不会重新加载。回收时同步补偿 scrollTop，阅读位置不跳。 */
  function pruneChapters(currentId) {
    const wrap = document.querySelector('#reading-preview .reading-preview-pages');
    if (!wrap) return;
    const ids = chapters.map(chapterKey);
    const index = ids.indexOf(currentId);
    if (index < 0) return;
    const keep = new Set(ids.slice(Math.max(0, index - 1)));
    const current = wrap.querySelector(`.inline-chapter[data-chapter-id="${currentId}"]`);
    if (!current) return;
    const removals = [];
    for (const node of Array.from(wrap.querySelectorAll('.inline-chapter'))) {
      if (keep.has(node.dataset.chapterId)) continue;
      const divider = node.previousElementSibling?.classList?.contains('inline-chapter-divider') ? node.previousElementSibling : null;
      removals.push({ node, divider });
    }
    if (!removals.length) return;
    /* 用“当前话的 offsetTop 变化量”补偿滚动位置：无论删掉多少，视口内容都不动。 */
    const before = current.offsetTop, scrollBefore = detailDialog.scrollTop;
    chromeIgnoreScrollUntil = Date.now() + 160;
    for (const { node, divider } of removals) { divider?.remove(); node.remove(); }
    const delta = before - current.offsetTop;
    if (delta) detailDialog.scrollTop = Math.max(0, scrollBefore - delta);
    const last = wrap.querySelector('.inline-chapter:last-of-type');
    const lastChapter = last ? chapters.find(chapter => chapterKey(chapter) === last.dataset.chapterId) : null;
    if (lastChapter) detail.streamChapter = lastChapter;
  }
  /* 当前看到哪一话：以顶部为准，跨过分隔线就切换章节标题与上下话状态。 */
  function syncStreamChapter() {
    if (!detail?.inline || inlineDragging) return;
    const sections = Array.from(document.querySelectorAll('#reading-preview .inline-chapter'));
    if (!sections.length) return;
    const top = detailDialog.scrollTop + 100;
    let current = sections[0];
    for (const node of sections) if (node.offsetTop <= top) current = node;
    if (chapterKey(detail.inlineChapter) === current.dataset.chapterId) return;
    const found = chapters.find(chapter => chapterKey(chapter) === current.dataset.chapterId);
    if (!found) return;
    detail.inlineChapter = found;
    updateDetailTopbar();
    updateDetailToolbar();
    pruneChapters(current.dataset.chapterId);
  }
  const previewPage = (page, index, title) => {
    const url = safeImage(typeof page === 'string' ? page : page.url);
    const fallback = typeof page === 'string' ? '' : safeImage(page.fallback);
    return `<figure class="reader-page" data-page="${index}"><img ${url ? `src="${esc(url)}"` : ''}${fallback ? ` data-fallback="${esc(fallback)}"` : ''} alt="${esc(title || '章节内容')}，第 ${index + 1} 页" loading="${index < 2 ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"><figcaption>第 ${index + 1} 页</figcaption><button type="button" class="reader-image-retry" hidden>图片加载失败，点击重试</button></figure>`;
  };
  const previewMore = note => `<div class="reading-preview-more">${note ? `<span>${esc(note)}</span>` : ''}<button type="button" class="btn btn-play" data-reading-expand>${icon('menu_book')}在阅读器中继续</button></div>`;
  function openPreviewReader() {
    if (!detail || detail.inline || !previewRef || !selectedEntry) return;
    openReader(detail.work, selectedEntry, previewRef.chapter, previewRef.resume);
  }
  async function loadPreview(target = null, { quiet = false } = {}) {
    if (!detail || !selectedEntry) return;
    if (!chapters.length && !target) return;
    previewController?.abort();
    const controller = previewController = new AbortController(), version = detailVersion;
    const section = document.getElementById('reading-preview-section'), box = document.getElementById('reading-preview');
    if (!section || !box) return;
    const state = getState(detail.work.id), matched = alignedChapter(state);
    const resume = matched && state?.entryId && String(state.entryId) === String(selectedEntry.id) ? state : null;
    /* 传了 target 就是换话：从这一话开头读，不再套用上次进度。 */
    const chapter = target || matched || chapters[0];
    previewRef = {chapter, resume: target ? null : resume};
    section.hidden = false;
    document.getElementById('reading-preview-eyebrow').textContent = selectedEntry.sourceName || '阅读来源';
    document.getElementById('reading-preview-title').textContent = chapter.title || '未命名章节';
    const contentKey = selectedEntry.id + ':' + chapterKey(chapter);
    const cachedContent = cacheGet(contentCache, contentKey);
    box.className = 'reading-preview' + (detail.inline ? ' reading-preview-inline' : '');
    if (!cachedContent) box.innerHTML = spinnerHTML('正在加载「' + (chapter.title || '章节内容') + '」…');
    const resumeJump = !!resume && !target && Number(resume.chapterIndex) > 0;
    if (detail.inline) {
      detail.inlineChapter = chapter;
      section.classList.add('is-inline');
      updateDetailToolbar(0);
      updateDetailTopbar();
      document.querySelector('.reading-detail')?.classList.toggle('is-chapter-hidden', currentInlineIndex() > 0);
      /* 目录抽屉是收起的：不在这时候把整本目录的按钮画出来，正文先占住主线程。 */
      if (!document.getElementById('detail-directory')?.hidden) renderInlineDirectory();
      if (target) scrollToInlineStart();
      /* 读到第一话之后的作品，打开时不再停在封面简介，直接落到上次位置。 */
      else if (resumeJump) detailDialog.scrollTop = Math.max(0, section.offsetTop - 12);
    }
    try {
      const response = cachedContent || await request('/api/reading/entries/' + encodeURIComponent(selectedEntry.id) + '/chapters/' + encodeURIComponent(chapterKey(chapter)), {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])});
      if (!detail || version !== detailVersion || previewController !== controller || controller.signal.aborted) return;
      if (!cachedContent && response?.content) cacheSet(contentCache, contentKey, response);
      const type = response.content?.type;
      if (type === 'images') {
        const pages = response.content.pages || [];
        if (!pages.length) throw new Error('这一章暂时没有图片，可在阅读器中重试或切换来源。');
        /* 漫画详情：整章铺开，读完直接往下滚；小说仍只预览前几页，正文在阅读器里看。 */
        box.className = 'reading-preview reading-preview-images' + (detail.inline ? ' reading-preview-inline' : '');
        if (detail.inline) {
          box.innerHTML = `<div class="reading-preview-pages">${chapterSectionHTML(chapter, pages)}</div>`;
          detail.streamChapter = chapter;
          updateDetailToolbar(pages.length);
          detail.inlineResume = resume;
          if (resumeJump) restoreInlinePage(Math.min(pages.length - 1, Number(resume.page) || 0));
          saveInlineProgress();
          /* 续读（收藏/历史里的书）先只管这一话：下一话等正文首屏稳定后再悄悄预取。 */
          if (resumeJump) warmNextLater(); else prefetchNextChapter();
        } else {
          box.innerHTML = `<div class="reading-preview-pages">${pages.slice(0, Math.min(PREVIEW_PAGES, pages.length)).map((page, index) => previewPage(page, index, chapter.title)).join('')}</div>` + previewMore(pages.length > PREVIEW_PAGES ? `共 ${pages.length} 页，已预览前 ${PREVIEW_PAGES} 页` : '');
        }
      } else if (type === 'text') {
        const paragraphs = response.content.paragraphs || [];
        if (!paragraphs.length) throw new Error('这一章暂时没有正文，可在阅读器中重试或切换来源。');
        const shown = detail.inline ? paragraphs.length : Math.min(PREVIEW_PARAGRAPHS, paragraphs.length);
        box.className = 'reading-preview reading-preview-text' + (detail.inline ? ' reading-preview-inline' : '');
        const body = paragraphs.slice(0, shown).map(paragraph => `<p>${esc(paragraph)}</p>`).join('');
        /* 内嵌时包一层 .inline-chapter：进度条、目录高亮、上一章定位都按章节区块算；
           外层 .reading-preview-pages 是连续阅读容器，滚到底把下一章接在同一列里。 */
        box.innerHTML = detail.inline
          ? `<div class="reading-preview-pages"><section class="inline-chapter" data-chapter-id="${esc(chapterKey(chapter))}">${body}</section></div>`
          : body + (paragraphs.length <= PREVIEW_PARAGRAPHS ? '' : previewMore(`共 ${paragraphs.length} 段，已预览前 ${PREVIEW_PARAGRAPHS} 段`));
        if (detail.inline) {
          detail.streamChapter = chapter;
          detail.inlineResume = resume;
          if (resumeJump) restoreInlinePosition(resume);
          if (resumeJump) warmNextLater(); else prefetchNextChapter();
          saveInlineProgress();
          /* 章短于一屏时不会产生滚动事件，这里补一次“是否该接下一章”。 */
          requestAnimationFrame(() => { if (detail?.inline) maybeAppendNext(); });
        }
      } else throw new Error('这个来源返回了不支持的阅读内容。');
    } catch (error) {
      if (!detail || version !== detailVersion || previewController !== controller || controller.signal.aborted) return;
      /* 抢跑的那一次失败不打扰用户：目录回来后按正常流程会重来一遍。 */
      if (quiet) return;
      box.className = 'reading-preview' + (detail.inline ? ' reading-preview-inline' : '');
      box.innerHTML = `<div class="reading-empty"><p>${esc(error.name === 'TimeoutError' ? '章节内容加载超时，请重试。' : error.message)}</p><button type="button" class="btn btn-info" data-preview-retry>重试加载</button><button type="button" class="btn btn-info" data-preview-source>换个来源</button></div>`;
      box.querySelector('[data-preview-retry]').onclick = event => { event.stopPropagation(); loadPreview(target); };
      box.querySelector('[data-preview-source]').onclick = event => { event.stopPropagation(); openSourcePicker('detail'); };
    }
  }

  /* ---------- 漫画详情内嵌阅读：整章内容直接铺在详情页，点一下出现底部工具栏 ---------- */
  const detailDialog = document.getElementById('detail-dialog');
  let inlineScrollTimer, inlineDragging = false;
  const inlineToolbar = () => document.getElementById('detail-reader-toolbar');
  function currentInlineIndex() {
    if (!detail?.inlineChapter) return -1;
    return chapters.findIndex(chapter => chapterKey(chapter) === chapterKey(detail.inlineChapter));
  }
  /* 滑动条只表示「当前这一话」的进度，拼接多话后不会被整页长度带跑。 */
  function chapterScrollRange() {
    const section = detail?.inlineChapter ? document.querySelector(`#reading-preview .inline-chapter[data-chapter-id="${chapterKey(detail.inlineChapter)}"]`) : null;
    if (!section) return null;
    return { top: section.offsetTop, max: Math.max(0, section.offsetHeight - detailDialog.clientHeight) };
  }
  function inlinePageInfo() {
    const section = detail?.inlineChapter ? document.querySelector(`#reading-preview .inline-chapter[data-chapter-id="${chapterKey(detail.inlineChapter)}"]`) : null;
    const pages = Array.from(section ? section.querySelectorAll('.reader-page') : document.querySelectorAll('#reading-preview .reader-page'));
    if (!pages.length) {
      /* 小说正文没有分页：按本章滚过的比例记进度，续读还原与进度条同一口径。 */
      const range = chapterScrollRange();
      const position = range && range.max > 0 ? Math.max(0, Math.min(1, (detailDialog.scrollTop - range.top) / range.max)) : 0;
      return { page: 0, total: 0, position };
    }
    /* offsetTop 比逐页 getBoundingClientRect 便宜得多，滚动时不会触发大量重排。 */
    const top = detailDialog.scrollTop + 60;
    let index = pages.findIndex(node => node.offsetTop + node.offsetHeight > top);
    if (index < 0) index = pages.length - 1;
    const node = pages[index];
    const position = node ? Math.max(0, Math.min(1, (top - node.offsetTop) / Math.max(1, node.offsetHeight))) : 0;
    return { page: Math.max(0, index), total: pages.length, position };
  }
  let chromeShownAt = 0, chromeBaseScroll = 0;
  function setDetailToolbar(visible) {
    const bar = inlineToolbar(), topbar = document.getElementById('detail-reader-topbar');
    if (bar) { bar.classList.toggle('is-open', !!visible); bar.setAttribute('aria-hidden', String(!visible)); }
    /* 章节标题、返回按钮与底部工具栏是一组：同时出现、同时收起。 */
    if (topbar) { topbar.classList.toggle('is-open', !!visible); topbar.setAttribute('aria-hidden', String(!visible)); }
    if (!visible && !detail?.directoryPinned) document.getElementById('detail-directory').hidden = true;
    detailDialog.dataset.readerChrome = visible ? 'open' : 'closed';
    /* 记下展开时的位置：之后只有真的滚出一段距离才自动收起。 */
    if (visible) { chromeShownAt = Date.now(); chromeBaseScroll = detailDialog.scrollTop; }
  }
  function updateDetailTopbar() {
    const source = document.getElementById('detail-reader-source'), chapter = document.getElementById('detail-reader-chapter');
    if (source) source.textContent = selectedEntry?.sourceName || '章节内容';
    if (chapter) chapter.textContent = detail?.inlineChapter?.title || '章节内容';
  }
  function toggleDetailToolbar() { const bar = inlineToolbar(); if (bar) setDetailToolbar(!bar.classList.contains('is-open')); }
  function updateDetailToolbar(pageCount = 0) {
    const index = currentInlineIndex();
    const previous = document.getElementById('detail-tool-previous'), next = document.getElementById('detail-tool-next');
    if (previous) previous.disabled = index <= 0;
    if (next) next.disabled = index < 0 || index >= chapters.length - 1;
    const label = document.getElementById('detail-progress-label');
    /* 图片章节显示页码，小说正文没有分页，退到章节位置。 */
    if (label) {
      if (pageCount) label.textContent = `第 1 / ${pageCount} 页`;
      else if (detail?.work.channel === 'novel' && chapters.length) label.textContent = `第 ${Math.max(1, index + 1)} / ${chapters.length} 章`;
    }
  }
  function setDetailChapterLabels() {
    const unit = detail?.work.channel === 'novel' ? '章' : '话';
    document.querySelectorAll('.detail-reader-step-label').forEach((node, index) => { node.textContent = (index === 0 ? '上一' : '下一') + unit; });
    document.getElementById('detail-tool-previous')?.setAttribute('aria-label', '上一' + unit);
    document.getElementById('detail-tool-next')?.setAttribute('aria-label', '下一' + unit);
  }
  function renderInlineDirectory() {
    const box = document.getElementById('detail-directory-list'); if (!box) return;
    const query = normalizeTitle(document.getElementById('detail-directory-search')?.value || '');
    const items = chapters.filter(chapter => !query || normalizeTitle(chapter.title).includes(query));
    box.innerHTML = items.length ? items.map(chapter => `<button type="button" data-detail-jump="${esc(chapterKey(chapter))}" class="${detail?.inlineChapter && chapterKey(detail.inlineChapter) === chapterKey(chapter) ? 'is-current' : ''}">${esc(chapter.title)}</button>`).join('') : '<p class="reading-muted">没有匹配的章节。</p>';
    box.querySelectorAll('[data-detail-jump]').forEach(button => button.onclick = () => {
      const chapter = chapters.find(item => chapterKey(item) === button.dataset.detailJump);
      document.getElementById('detail-directory').hidden = true;
      if (chapter) loadPreview(chapter);
    });
    const current = box.querySelector('.is-current');
    if (current) current.scrollIntoView({ block: 'nearest' });
  }
  function applyDetailTheme(theme, { persist = true } = {}) {
    const body = document.getElementById('detail-body'); if (!body) return;
    body.dataset.readerTheme = theme;
    const button = document.getElementById('detail-tool-theme');
    if (button) {
      const day = theme !== 'dark';
      button.innerHTML = icon(day ? 'light_mode' : 'dark_mode') + `<span>${day ? '日间' : '夜间'}</span>`;
      button.setAttribute('aria-pressed', String(day));
    }
    document.querySelectorAll('[data-detail-theme]').forEach(node => node.classList.toggle('is-active', node.dataset.detailTheme === theme));
    if (persist) { try { const prefs = JSON.parse(localStorage.getItem('yingji.reader.preferences') || '{}'); localStorage.setItem('yingji.reader.preferences', JSON.stringify({ ...prefs, theme })); } catch {} }
  }
  function applyInlineWidth(value, { persist = true } = {}) {
    const body = document.getElementById('detail-body'); if (!body) return;
    const width = value === 'none' ? 'none' : (Number(value) > 0 ? Number(value) + 'px' : '900px');
    body.style.setProperty('--inline-width', width);
    document.querySelectorAll('[data-detail-width]').forEach(node => node.classList.toggle('is-active', String(node.dataset.detailWidth) === String(value)));
    if (persist) { try { const prefs = JSON.parse(localStorage.getItem('yingji.reader.preferences') || '{}'); localStorage.setItem('yingji.reader.preferences', JSON.stringify({ ...prefs, inlineWidth: String(value) })); } catch {} }
  }
  /* 换话后直接落到正文；图片陆续加载会改变高度，前后各校正一次。 */
  function scrollToInlineStart() {
    const section = document.getElementById('reading-preview-section'); if (!section) return;
    chromeIgnoreScrollUntil = Date.now() + 800;
    const to = Math.max(0, section.offsetTop - 6);
    detailDialog.scrollTop = to;
    requestAnimationFrame(() => { if (detail?.inline) detailDialog.scrollTop = to; });
    setTimeout(() => { if (detail?.inline) detailDialog.scrollTop = to; }, 360);
  }
  function restoreInlinePage(index) {
    chromeIgnoreScrollUntil = Date.now() + 800;
    requestAnimationFrame(() => {
      if (!detail?.inline) return;
      const section = document.querySelector(`#reading-preview .inline-chapter[data-chapter-id="${chapterKey(detail.inlineChapter)}"]`);
      const node = section?.querySelector(`.reader-page[data-page="${index}"]`) || document.querySelector(`#reading-preview .reader-page[data-page="${index}"]`);
      if (!node) return;
      detailDialog.scrollTop += node.getBoundingClientRect().top - detailDialog.getBoundingClientRect().top - 72;
      /* 续读落点的图别等滚动才拉：落点前后 2 页立即加载，落点那张最优先 */
      if (section) section.querySelectorAll('.reader-page img').forEach((img, i) => {
        if (Math.abs(i - index) <= 2) { img.loading = 'eager'; if (i === index) img.fetchPriority = 'high'; }
      });
    });
  }
  /* 小说没有分页：续读位置按「本章滚过的比例」还原，和进度条同一口径。 */
  function restoreInlinePosition(resume) {
    const position = Math.max(0, Math.min(1, Number(resume?.position) || 0));
    if (!position) return;
    chromeIgnoreScrollUntil = Date.now() + 800;
    requestAnimationFrame(() => {
      if (!detail?.inline || !detail.inlineChapter) return;
      const section = document.querySelector(`#reading-preview .inline-chapter[data-chapter-id="${chapterKey(detail.inlineChapter)}"]`);
      if (!section) return;
      const range = Math.max(0, section.offsetHeight - detailDialog.clientHeight);
      detailDialog.scrollTop = section.offsetTop + position * range;
    });
  }
  function saveInlineProgress() {
    if (!detail?.inline || !selectedEntry || !detail.inlineChapter) return;
    const info = inlinePageInfo(), index = currentInlineIndex();
    saveState(detail.work, { entryId: selectedEntry.id, chapterId: chapterKey(detail.inlineChapter), chapterTitle: detail.inlineChapter.title, chapterIndex: Math.max(0, index), chapterTotal: chapters.length, page: info.page, position: info.position }, { quiet: true }).catch(() => {});
  }
  function moveInlineChapter(direction) {
    const index = currentInlineIndex();
    const chapter = chapters[index + direction];
    if (!chapter) return;
    const jump = () => {
      const node = document.querySelector(`#reading-preview .inline-chapter[data-chapter-id="${chapterKey(chapter)}"]`);
      if (!node) return false;
      detail.inlineChapter = chapter;
      updateDetailTopbar();
      updateDetailToolbar();
      chromeIgnoreScrollUntil = Date.now() + 800;
      detailDialog.scrollTop = Math.max(0, node.offsetTop - 8);
      return true;
    };
    /* 已经连续拼进页面的章节直接滚过去；下一话还没拼就先追加再滚，保持连续阅读。 */
    if (jump()) return;
    if (direction > 0) { appendNextChapter().then(jump); return; }
    loadPreview(chapter);
  }
  function inlineChromeHTML() {
    return `<header class="detail-reader-topbar" id="detail-reader-topbar" aria-hidden="true"><button type="button" class="detail-reader-back" id="detail-reader-back" aria-label="返回上一页"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><div class="detail-reader-titles"><span class="detail-reader-source" id="detail-reader-source">章节内容</span><strong class="detail-reader-chapter" id="detail-reader-chapter">章节内容</strong></div></header>
<nav class="detail-reader-toolbar" id="detail-reader-toolbar" aria-label="阅读控制" aria-hidden="true">
<div class="detail-reader-nav">
<button type="button" class="detail-reader-step" id="detail-tool-previous" aria-label="上一话"><span class="material-icons-round" aria-hidden="true">chevron_left</span><span class="detail-reader-step-label">上一话</span></button>
<label class="detail-reader-progress"><input id="detail-progress" type="range" min="0" max="1000" step="1" value="0" aria-label="本章阅读进度"><span class="detail-reader-progress-label" id="detail-progress-label">第 1 页</span></label>
<button type="button" class="detail-reader-step" id="detail-tool-next" aria-label="下一话"><span class="detail-reader-step-label">下一话</span><span class="material-icons-round" aria-hidden="true">chevron_right</span></button>
</div>
<div class="detail-reader-actions">
<button type="button" class="detail-reader-action" id="detail-tool-directory"><span class="material-icons-round" aria-hidden="true">format_list_bulleted</span><span>目录</span></button>
<button type="button" class="detail-reader-action" id="detail-tool-source"><span class="material-icons-round" aria-hidden="true">swap_horiz</span><span>换源</span></button>
<button type="button" class="detail-reader-action" id="detail-tool-theme" aria-pressed="false"><span class="material-icons-round" aria-hidden="true">light_mode</span><span>日间</span></button>
<button type="button" class="detail-reader-action" id="detail-tool-settings"><span class="material-icons-round" aria-hidden="true">tune</span><span>设置</span></button>
</div></nav>
<aside class="detail-reader-drawer" id="detail-directory" aria-label="章节目录" hidden>
<div class="detail-reader-drawer-head"><h3>章节目录</h3><button type="button" class="detail-reader-close" id="detail-directory-close" aria-pressed="false" aria-label="固定章节目录（不随底栏收起）"><span class="material-icons-round" aria-hidden="true">push_pin</span></button></div>
<label class="sr-only" for="detail-directory-search">搜索章节</label>
<input id="detail-directory-search" type="search" placeholder="搜索章节名称" autocomplete="off">
<div class="detail-reader-drawer-list" id="detail-directory-list"></div>
</aside>
<aside class="detail-reader-sheet" id="detail-reader-settings" aria-label="阅读设置" hidden>
<div class="detail-reader-drawer-head"><h3>阅读设置</h3><button type="button" class="detail-reader-close" id="detail-settings-close" aria-label="关闭阅读设置"><span class="material-icons-round" aria-hidden="true">close</span></button></div>
<p class="detail-reader-hint">阅读背景</p>
<div class="detail-reader-themes"><button type="button" data-detail-theme="dark">深色</button><button type="button" data-detail-theme="paper">纸白</button><button type="button" data-detail-theme="sepia">暖纸</button></div>
<p class="detail-reader-hint">正文宽度（大屏生效，小屏自动满宽）</p>
<div class="detail-reader-themes"><button type="button" data-detail-width="720">窄</button><button type="button" data-detail-width="900">标准</button><button type="button" data-detail-width="1100">宽</button><button type="button" data-detail-width="none">全宽</button></div>
<p class="detail-reader-hint">进度会自动保存；点内容可收起底部工具栏。</p>
</aside>`;
  }
  function wireInlineReader() {
    const body = document.getElementById('detail-body'); if (!body) return;
    /* 防御：重复挂载时先清掉旧控件，避免同 id 出现多份导致点击只作用在其中一份。 */
    body.querySelectorAll('#detail-reader-topbar, #detail-reader-toolbar, #detail-directory, #detail-reader-settings').forEach(node => node.remove());
    body.insertAdjacentHTML('beforeend', inlineChromeHTML());
    setDetailChapterLabels();
    const bar = inlineToolbar(); bar.removeAttribute('hidden'); setDetailToolbar(false);
    detailDialog.dataset.readerChrome = 'closed';
    document.getElementById('detail-reader-back').onclick = () => document.getElementById('close-detail')?.click();
    document.getElementById('detail-tool-previous').onclick = () => moveInlineChapter(-1);
    document.getElementById('detail-tool-next').onclick = () => moveInlineChapter(1);
    document.getElementById('detail-tool-directory').onclick = () => {
      const drawer = document.getElementById('detail-directory');
      drawer.hidden = false; renderInlineDirectory();
      document.getElementById('detail-directory-search').focus({ preventScroll: true });
    };
    document.getElementById('detail-directory-close').onclick = () => {
      detail.directoryPinned = !detail.directoryPinned;
      syncPinButtons();
      if (!detail.directoryPinned) document.getElementById('detail-directory').hidden = true;
    };
    document.getElementById('detail-directory-search').oninput = renderInlineDirectory;
    document.getElementById('detail-tool-settings').onclick = () => { const sheet = document.getElementById('detail-reader-settings'); sheet.hidden = !sheet.hidden; };
    document.getElementById('detail-tool-source').onclick = () => openSourcePicker('detail');
    document.getElementById('detail-settings-close').onclick = () => { document.getElementById('detail-reader-settings').hidden = true; };
    document.querySelectorAll('[data-detail-theme]').forEach(node => node.onclick = () => applyDetailTheme(node.dataset.detailTheme));
    document.querySelectorAll('[data-detail-width]').forEach(node => node.onclick = () => applyInlineWidth(node.dataset.detailWidth));
    applyInlineWidth(preferences.inlineWidth || '900', { persist: false });
    document.getElementById('detail-tool-theme').onclick = () => applyDetailTheme((body.dataset.readerTheme || 'dark') === 'dark' ? 'paper' : 'dark');
    const progress = document.getElementById('detail-progress');
    progress.addEventListener('input', () => {
      inlineDragging = true;
      chromeIgnoreScrollUntil = Date.now() + 800;
      const range = chapterScrollRange();
      if (range) detailDialog.scrollTop = range.top + (Number(progress.value) / 1000) * range.max;
    });
    progress.addEventListener('change', () => {
      inlineDragging = false;
      saveInlineProgress();
      /* 松手后按当前话的区间再对一次滑块，避免停在别的章节的进度上。 */
      syncStreamChapter();
      const range = chapterScrollRange();
      if (range && range.max > 0) progress.value = String(Math.round(Math.min(1, Math.max(0, (detailDialog.scrollTop - range.top) / range.max)) * 1000));
    });
    applyDetailTheme(body.dataset.readerTheme || (preferences.theme === 'dark' ? 'dark' : preferences.theme || 'dark'), { persist: false });
  }
  document.addEventListener('keydown', event => {
    if (!detail?.inline || event.key !== 'Escape') return;
    const drawer = document.getElementById('detail-directory'), sheet = document.getElementById('detail-reader-settings');
    if (drawer && !drawer.hidden) { drawer.hidden = true; return; }
    if (sheet && !sheet.hidden) { sheet.hidden = true; return; }
    setDetailToolbar(false);
  });
  /* 点内容显隐工具栏：拖动滚动、点按钮、选中文字都不触发。
     注意：这里必须只绑定一次。此前写在 wireInlineReader 里，每打开一次详情就多一套监听，
     第二次打开后一次点击会开关两次，表现就是「有时点了没反应」。 */
  let detailTapStart = null;
  detailDialog.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) { detailTapStart = null; return; }
    detailTapStart = { x: event.clientX, y: event.clientY, at: Date.now() };
  }, { passive: true });
  /* 手势被系统接管（滚动/缩放/长按）时不会再有 pointerup，必须清掉起点，避免误判。 */
  detailDialog.addEventListener('pointercancel', () => { detailTapStart = null; }, { passive: true });
  detailDialog.addEventListener('pointerup', event => {
    const tap = detailTapStart; detailTapStart = null;
    if (!tap || !detail?.inline) return;
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 12 || Date.now() - tap.at > 800) return;
    if (event.target.closest('button, a, input, label, select, textarea, #detail-directory, #detail-reader-settings, #detail-reader-toolbar, #detail-reader-topbar')) return;
    if (String(window.getSelection?.() || '')) return;
    toggleDetailToolbar();
  });
  let chromeIgnoreScrollUntil = 0, scrollFrame = 0, userScrollUntil = 0;
  /* 只有真实手势滚动才收起控件：图片加载、换话定位、锚定调整等程序化滚动不算。
     （否则换话后工具栏会莫名其妙自己消失。） */
  const markUserScroll = () => { userScrollUntil = Date.now() + 260; };
  detailDialog.addEventListener('wheel', markUserScroll, { passive: true });
  detailDialog.addEventListener('touchmove', markUserScroll, { passive: true });
  detailDialog.addEventListener('scroll', () => {
    if (!detail?.inline) return;
    /* 滑动漫画时自动收起顶部栏与底部工具栏；换话/拖进度条/布局抖动不触发。 */
    const bar = document.getElementById('detail-reader-toolbar');
    if (bar?.classList.contains('is-open') && !inlineDragging) {
      if (Date.now() > userScrollUntil) chromeBaseScroll = detailDialog.scrollTop;
      else if (Date.now() > chromeIgnoreScrollUntil && Date.now() - chromeShownAt > 160 && Math.abs(detailDialog.scrollTop - chromeBaseScroll) > 36) setDetailToolbar(false);
    }
    /* 进度与页码每帧最多更新一次，避免滚动时整段重算。 */
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!detail?.inline) return;
      syncStreamChapter();
      const progress = document.getElementById('detail-progress');
      const info = inlinePageInfo();
      if (progress && !inlineDragging) {
        const range = chapterScrollRange();
        const ratio = range && range.max > 0 ? (detailDialog.scrollTop - range.top) / range.max : 0;
        progress.value = String(Math.round(Math.min(1, Math.max(0, ratio)) * 1000));
      }
      const label = document.getElementById('detail-progress-label');
      if (label) {
        if (info.total) label.textContent = `第 ${info.page + 1} / ${info.total} 页`;
        else if (detail?.work.channel === 'novel' && chapters.length) label.textContent = `第 ${Math.max(1, currentInlineIndex() + 1)} / ${chapters.length} 章`;
      }
      maybeAppendNext();
    });
    clearTimeout(inlineScrollTimer);
    inlineScrollTimer = setTimeout(saveInlineProgress, 900);
  }, { passive: true });

  /* 阅读器内书架按钮：等同收藏作品，状态与详情页收藏同步。 */
  function updateReaderBookshelf() {
    const button = document.getElementById('reader-bookshelf');
    if (!button || !reader) return;
    const favorite = !!getState(reader.work.id)?.favorite;
    button.innerHTML = icon(favorite ? 'bookmark' : 'bookmark_border') + `<span>${favorite ? '已在书架' : '加入书架'}</span>`;
    button.setAttribute('aria-pressed', String(favorite));
    button.title = favorite ? '从书架移除' : '加入书架';
  }
  async function toggleReaderFavorite() {
    if (!reader?.work) return;
    const button = document.getElementById('reader-bookshelf'), work = reader.work;
    button.disabled = true;
    try {
      await detail?.stateReady;
      if (!reader || reader.work.id !== work.id) return;
      const state = await saveState(work, {favorite: !getState(work.id)?.favorite});
      if (state) toast(state.favorite ? '已加入书架' : '已移出书架');
    } catch {} finally {
      button.disabled = false;
      if (reader?.work.id === work.id) updateReaderBookshelf();
    }
  }
  function captureProgress() {
    if (!reader?.loaded || !reader.chapter) return null;
    const chapter = readerStreamChapter();
    let position = viewport.scrollHeight > viewport.clientHeight ? viewport.scrollTop / (viewport.scrollHeight - viewport.clientHeight) : 0;
    let page = 0;
    if (reader.type === 'images') {
      const pages = Array.from(contentBox.querySelectorAll('.reader-page'));
      const top = viewport.getBoundingClientRect().top;
      let nearest = pages.findIndex(node => node.getBoundingClientRect().bottom > top + 40);
      if (nearest < 0) nearest = Math.max(0,pages.length - 1);
      const node = pages[nearest]; page = nearest;
      position = node ? Math.max(0,Math.min(1,(top - node.getBoundingClientRect().top) / Math.max(1,node.getBoundingClientRect().height))) : 0;
    } else if (reader.type === 'text') {
      const range = readerProgressRange();
      position = range.max > 0 ? (viewport.scrollTop - range.start) / range.max : 0;
    }
    return {work:reader.work, patch:{entryId:reader.entry.id, chapterId:chapterKey(chapter), chapterTitle:chapter.title, chapterIndex:Number(chapter.index) || 0, ...(reader.chapters?.length ? {chapterTotal:reader.chapters.length} : {}), position:Math.max(0,Math.min(1,position)), page}};
  }
  function flushProgress() {
    clearTimeout(saveTimer); const snapshot = captureProgress();
    if (snapshot) return saveState(snapshot.work, snapshot.patch, {quiet:true}).catch(() => {});
    return Promise.resolve();
  }
  function scheduleSave() {
    if (!reader?.loaded || reader.restoring) return;
    clearTimeout(saveTimer); saveTimer = setTimeout(flushProgress, 1100);
    const snapshot = captureProgress();
    if (snapshot) document.getElementById('reader-position').textContent = reader.type === 'images' ? `第 ${snapshot.patch.page + 1} / ${reader.pageCount || 1} 页` : Math.round(snapshot.patch.position * 100) + '%';
    syncToolbarProgress();
  }
  function restoreImageAnchor() {
    const anchor = reader?.restoreAnchor; if (!anchor) return;
    const target = contentBox.querySelector(`[data-page="${anchor.page}"]`);
    if (target) viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top + target.offsetHeight * anchor.position;
  }
  function releaseRestore() {
    if (!reader?.restoreAnchor) return;
    reader.restoreAnchor = null; reader.restoring = false;
  }
  /* ---- 小说连续阅读：滚到底自动接下一章，和漫画详情的连续阅读同一套行为 ---- */
  const readerStreamChapter = () => reader?.streamChapter || reader?.chapter || null;
  const readerStreamBox = () => contentBox.querySelector('.reader-stream');
  function readerSectionOf(chapter) {
    const box = readerStreamBox();
    return box && chapter ? box.querySelector(`.reader-chapter[data-chapter-id="${chapterKey(chapter)}"]`) : null;
  }
  /* 阅读器专用的章节请求：和详情预览共用 contentCache / pendingFetches，跨界面命中同一份结果。 */
  function readerFetchContent(chapter) {
    if (!reader || !chapter) return Promise.reject(new Error('阅读器未打开'));
    const key = reader.entry.id + ':' + chapterKey(chapter);
    const cached = cacheGet(contentCache, key);
    if (cached) return Promise.resolve(cached);
    if (!pendingFetches.has(key)) {
      const task = request('/api/reading/entries/' + encodeURIComponent(reader.entry.id) + '/chapters/' + encodeURIComponent(chapterKey(chapter)), { signal: AbortSignal.timeout(25000) })
        .then(response => { if (response?.content) cacheSet(contentCache, key, response); pendingFetches.delete(key); return response; })
        .catch(error => { pendingFetches.delete(key); throw error; });
      pendingFetches.set(key, task);
    }
    return pendingFetches.get(key);
  }
  function readerNextChapter() {
    if (!reader?.chapters?.length) return null;
    const index = reader.chapters.findIndex(chapter => chapterKey(chapter) === chapterKey(readerStreamChapter()));
    return index >= 0 && index < reader.chapters.length - 1 ? reader.chapters[index + 1] : null;
  }
  function readerChapterHTML(chapter, content) {
    const sourceUrl = content?.sourceUrl || '';
    const note = content?.accessNote
      ? `<p class="reader-attribution">${esc(content.accessNote)}${/^https:\/\/book\.sfacg\.com\/Novel\/\d+\/$/.test(sourceUrl) ? ` · <a href="${esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">前往原站</a>` : ''}</p>`
      : '';
    return `<section class="reader-chapter" data-chapter-id="${esc(chapterKey(chapter))}"><h2>${esc(chapter.title)}</h2>${(content?.paragraphs || []).map(paragraph => `<p>${esc(paragraph)}</p>`).join('')}${note}</section>`;
  }
  const readerChapterDividerHTML = chapter => `<div class="reader-chapter-divider"><span>${esc(chapter.title || '下一章')}</span></div>`;
  let readerAppending = false;
  async function appendReaderNextChapter() {
    if (!reader || reader.type !== 'text' || readerAppending) return;
    const current = reader, version = readerVersion;
    const next = readerNextChapter(), box = readerStreamBox();
    if (!next || !box) return;
    readerAppending = true;
    /* 预取已就位时不插入任何加载提示：滚到底直接就是下一章的正文。 */
    const cached = cacheGet(contentCache, reader.entry.id + ':' + chapterKey(next));
    const marker = cached ? null : document.createElement('div');
    if (marker) { marker.className = 'reader-chapter-loading'; marker.innerHTML = spinnerHTML('正在加载下一章…'); box.append(marker); }
    try {
      const response = cached || await readerFetchContent(next);
      if (reader !== current || version !== readerVersion) return;
      const paragraphs = response?.content?.paragraphs || [];
      if (!paragraphs.length) throw new Error('这一章暂时没有正文');
      marker?.remove();
      box.insertAdjacentHTML('beforeend', readerChapterDividerHTML(next) + readerChapterHTML(next, response.content));
      prefetchReaderNext();
    } catch { /* 停在当前章；继续滚动会再试 */ }
    finally { marker?.remove(); readerAppending = false; }
  }
  function prefetchReaderNext() {
    const next = readerNextChapter();
    if (next) readerFetchContent(next).catch(() => {});
  }
  function markReaderStreamEnd() {
    const box = readerStreamBox();
    if (!box || box.querySelector('.reader-stream-end') || readerNextChapter()) return;
    box.insertAdjacentHTML('beforeend', '<p class="reader-stream-end">已经是最后一章</p>');
  }
  function maybeAppendReaderNext() {
    if (!reader || reader.type !== 'text' || !reader.loaded) return;
    if (!readerNextChapter()) { markReaderStreamEnd(); return; }
    const remaining = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    if (remaining < 800) appendReaderNextChapter();
  }
  /* 以视口顶部为准判断读到哪一章：跨过分隔线就更新标题、目录与上下章按钮。 */
  function syncReaderStreamChapter() {
    if (!reader || reader.type !== 'text') return;
    const sections = Array.from(contentBox.querySelectorAll('.reader-chapter'));
    if (!sections.length) return;
    const top = viewport.scrollTop + 120;
    let node = sections[0];
    for (const section of sections) if (section.offsetTop <= top) node = section;
    const chapter = reader.chapters.find(item => chapterKey(item) === node.dataset.chapterId);
    if (!chapter) return;
    if (chapterKey(readerStreamChapter()) !== chapterKey(chapter)) {
      reader.streamChapter = chapter; reader.chapter = chapter;
      document.getElementById('reader-chapter-title').textContent = chapter.title;
      updateReaderNavigation();
      if (!document.getElementById('reader-directory').hidden) renderReaderDirectory();
    }
    pruneReaderChapters(chapter);
  }
  /* 只回收“当前章之前”的旧章节（保留上一章）；回收时补偿滚动位置，阅读位置不跳。 */
  function pruneReaderChapters(chapter) {
    const box = readerStreamBox();
    if (!box) return;
    const ids = reader.chapters.map(chapterKey), index = ids.indexOf(chapterKey(chapter));
    if (index < 0) return;
    const keep = new Set(ids.slice(Math.max(0, index - 1)));
    const current = readerSectionOf(chapter);
    if (!current) return;
    const removals = [];
    for (const node of Array.from(box.querySelectorAll('.reader-chapter'))) {
      if (keep.has(node.dataset.chapterId)) continue;
      const divider = node.previousElementSibling?.classList?.contains('reader-chapter-divider') ? node.previousElementSibling : null;
      removals.push({ node, divider });
    }
    if (!removals.length) return;
    const before = current.offsetTop, scrollBefore = viewport.scrollTop;
    for (const { node, divider } of removals) { divider?.remove(); node.remove(); }
    const delta = before - current.offsetTop;
    if (delta) viewport.scrollTop = Math.max(0, scrollBefore - delta);
  }
  /* 进度条与进度保存都按“当前章”计算：接章后不会把进度摊到整本书上。 */
  function readerProgressRange() {
    if (reader?.type === 'text') {
      const section = readerSectionOf(readerStreamChapter());
      if (section) return { start: section.offsetTop, max: Math.max(0, section.offsetHeight - viewport.clientHeight) };
    }
    return { start: 0, max: Math.max(0, viewport.scrollHeight - viewport.clientHeight) };
  }
  function renderReaderDirectory() {
    const query = normalizeTitle(document.getElementById('reader-directory-search').value);
    const box = document.getElementById('reader-directory-list');
    const items=(reader?.chapters || []).filter(chapter => !query || normalizeTitle(chapter.title).includes(query)),visible=reader?.directoryVisible||160;
    box.innerHTML = items.slice(0,visible).map(chapter => `<button type="button" data-reader-jump="${esc(chapterKey(chapter))}" class="${chapterKey(reader?.chapter) === chapterKey(chapter) ? 'is-current' : ''}">${esc(chapter.title)}</button>`).join('')+(items.length>visible?`<button type="button" data-reader-more>显示更多（${visible} / ${items.length}）</button>`:'') || '<p class="reading-muted">没有匹配的章节。</p>';
    box.querySelector('[data-reader-more]')?.addEventListener('click',()=>{reader.directoryVisible=visible+160;renderReaderDirectory();});
    box.querySelectorAll('[data-reader-jump]').forEach(button => button.onclick = () => { const chapter = reader.chapters.find(item => chapterKey(item) === button.dataset.readerJump); document.getElementById('reader-directory').hidden = true; loadChapter(chapter); });
  }
  function updateReaderNavigation() {
    const index = reader?.chapters.findIndex(item => chapterKey(item) === chapterKey(reader.chapter)) ?? -1;
    const previous = !reader?.loaded || index <= 0, next = !reader?.loaded || index < 0 || index >= reader.chapters.length - 1;
    document.getElementById('reader-previous').disabled = previous;
    document.getElementById('reader-next').disabled = next;
    document.getElementById('reader-bottom-previous').disabled = previous;
    document.getElementById('reader-bottom-next').disabled = next;
    document.getElementById('reader-tool-previous').disabled = previous;
    document.getElementById('reader-tool-next').disabled = next;
  }

  /* 底部工具栏：点击章节内容显隐，提供上一话 / 进度 / 下一话 / 目录 / 日间 / 设置。
     参考主流漫画 App 的沉浸阅读：默认收起，单击内容展开，再点收起。 */
  const toolbar = document.getElementById('reader-toolbar');
  const progressInput = document.getElementById('reader-progress');
  const progressLabel = document.getElementById('reader-progress-label');
  let progressDragging = false;
  function setToolbar(visible) {
    if (!toolbar) return;
    toolbar.removeAttribute('hidden');
    dialog.dataset.toolbar = visible ? 'visible' : 'hidden';
    dialog.style.setProperty('--reader-toolbar-h', visible ? (toolbar.scrollHeight || 0) + 'px' : '0px');
    if (visible) updateReaderNavigation();
    if (!visible && !reader?.directoryPinned) document.getElementById('reader-directory').hidden = true;
  }
  function toggleToolbar() { setToolbar(dialog.dataset.toolbar !== 'visible'); }
  function syncToolbarProgress() {
    if (!progressInput) return;
    const range = readerProgressRange();
    const ratio = range.max > 0 ? (viewport.scrollTop - range.start) / range.max : 0;
    const clamped = Math.max(0, Math.min(1, ratio));
    if (!progressDragging) progressInput.value = String(Math.round(clamped * 1000));
    progressInput.disabled = !reader?.loaded;
    if (!progressLabel) return;
    if (reader?.type === 'images') {
      const pages = Array.from(contentBox.querySelectorAll('.reader-page'));
      const top = viewport.getBoundingClientRect().top;
      let index = pages.findIndex(node => node.getBoundingClientRect().bottom > top + 40);
      if (index < 0) index = Math.max(0, pages.length - 1);
      progressLabel.textContent = `第 ${index + 1} / ${reader.pageCount || pages.length || 1} 页`;
    } else progressLabel.textContent = Math.round(clamped * 100) + '%';
  }
  function setChapterLabels(kind) {
    const unit = kind === 'novel' ? '章' : '话';
    document.querySelectorAll('.reader-tool-step-label').forEach((node, index) => { node.textContent = (index === 0 ? '上一' : '下一') + unit; });
    for (const [id, label] of [['reader-previous', '上一'], ['reader-next', '下一'], ['reader-tool-previous', '上一'], ['reader-tool-next', '下一']]) document.getElementById(id)?.setAttribute('aria-label', label + unit);
  }
  function toggleDirectory(force) {
    const box = document.getElementById('reader-directory');
    const open = force === undefined ? box.hidden : force;
    box.hidden = !open;
    if (open) { renderReaderDirectory(); document.getElementById('reader-directory-search').focus({ preventScroll: true }); }
    else if (reader?.directoryPinned) { reader.directoryPinned = false; syncPinButtons(); }
  }
  function syncPinButtons() {
    const detailBtn = document.getElementById('detail-directory-close');
    if (detailBtn) { detailBtn.setAttribute('aria-pressed', String(!!detail?.directoryPinned)); detailBtn.classList.toggle('is-pinned', !!detail?.directoryPinned); }
    const readerBtn = document.getElementById('reader-directory-close');
    if (readerBtn) { readerBtn.setAttribute('aria-pressed', String(!!reader?.directoryPinned)); readerBtn.classList.toggle('is-pinned', !!reader?.directoryPinned); }
  }
  function toggleSettings(force) {
    const box = document.getElementById('reader-settings');
    box.hidden = force === undefined ? !box.hidden : !force;
  }
  async function switchReaderSource(entryId) {
    if (!reader) return;
    const target = (reader.sources || []).find(item => item.id === entryId);
    if (!target) return;
    if (target.id === reader.entry.id) return;
    const current = reader;
    try {
      const response = await request('/api/reading/entries/' + encodeURIComponent(target.id) + '/chapters');
      if (reader !== current) return;
      const nextChapters = response.items || [];
      if (!nextChapters.length) throw new Error('这个来源没有返回章节');
      /* 对齐：先按当前话标题找同名章节，找不到就用相同的序号，再退回第一章。 */
      const title = normalizeTitle(current.chapter?.title || '');
      const index = Math.max(0, current.chapters.findIndex(item => chapterKey(item) === chapterKey(current.chapter)));
      const same = title ? nextChapters.find(item => normalizeTitle(item.title) === title) : null;
      const next = same || nextChapters[Math.min(index, nextChapters.length - 1)] || nextChapters[0];
      current.entry = target;
      current.chapters = nextChapters.slice();
      selectedEntry = target;
      chapters = current.chapters;
      document.getElementById('reader-source-label').textContent = target.sourceName || '阅读来源';
      await loadChapter(next, null, true);
      if (same) toast(`已切换到「${target.sourceName || '新来源'}」，定位到「${next.title}」`);
      else toast(`已切换到「${target.sourceName || '新来源'}」，定位到第 ${nextChapters.indexOf(next) + 1} 章`);
    } catch (error) {
      if (reader !== current) return;
      toast('换源失败：' + (error.message || '未知错误'));
    }
  }
  function updateThemeButton() {
    const button = document.getElementById('reader-tool-theme'); if (!button) return;
    const day = themeControl.value !== 'dark';
    button.innerHTML = icon(day ? 'light_mode' : 'dark_mode') + `<span>${day ? '日间' : '夜间'}</span>`;
    button.setAttribute?.('aria-pressed', String(day));
  }
  async function openReader(work, entry, chapter, resume = null) {
    if (!chapter) return;
    const version = detailVersion;
    await detail?.stateReady;
    if (!detail || detailVersion !== version || detail.work.id !== work.id) return;
    if (dialog.open) await flushProgress();
    reader = {work, entry, chapter:null, streamChapter:null, chapters:chapters.slice(), sources:null, directoryPinned:false, loaded:false, type:work.channel === 'comic' ? 'images' : 'text'};
    dialog.dataset.kind = work.channel;
    document.getElementById('reader-work-title').textContent = work.title;
    document.getElementById('reader-source-label').textContent = entry.sourceName || '阅读来源';
    setChapterLabels(work.channel);
    setToolbar(false);
    syncToolbarProgress();
    updateReaderBookshelf();
    document.getElementById('reader-directory').hidden = true;
    document.getElementById('reader-settings').hidden = true;
    document.getElementById('reader-directory-search').value = '';
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    await loadChapter(chapter, resume, false);
  }
  async function loadChapter(chapter, resume = null, savePrevious = true) {
    if (!reader || !chapter) return;
    const originalReader = reader;
    if (savePrevious) await flushProgress();
    if (!reader || reader !== originalReader) return;
    contentController?.abort(); const controller = contentController = new AbortController(), version = ++readerVersion;
    const current = reader;
    current.loaded = false; current.chapter = chapter;
    document.getElementById('reader-chapter-title').textContent = chapter.title;
    document.getElementById('reader-position').textContent = '';
    contentBox.innerHTML = '<div class="reader-message" role="status">正在加载这一章…</div>';
    document.getElementById('reader-bottom-nav').hidden = true;
    announce(getUser() ? '阅读后自动同步进度' : '进度保存在此浏览器');
    updateReaderNavigation(); renderReaderDirectory(); viewport.scrollTop = 0;
    try {
      const response = await request('/api/reading/entries/' + encodeURIComponent(current.entry.id) + '/chapters/' + encodeURIComponent(chapterKey(chapter)), {signal:controller.signal});
      if (!reader || reader !== current || version !== readerVersion || controller.signal.aborted) return;
      current.chapter = {...chapter, ...response.chapter};
      current.type = response.content?.type;
      document.getElementById('reader-chapter-title').textContent = current.chapter.title;
      contentBox.className = 'reader-content reader-content-' + (current.type === 'images' ? 'images' : 'text');
      if (current.type === 'text') {
        const paragraphs = response.content.paragraphs || [];
        if (!paragraphs.length) throw new Error('这一章暂时没有正文，可重试或切换来源。');
        /* 正文按章分段装进连续阅读容器：滚到底自动接下一章，和漫画详情的连续阅读一致。 */
        current.streamChapter = current.chapter;
        contentBox.innerHTML = `<div class="reader-stream">${readerChapterHTML(current.chapter, response.content)}</div>`;
      } else if (current.type === 'images') {
        const pages = response.content.pages || [];
        if (!pages.length) throw new Error('这一章暂时没有图片，可重试或切换来源。');
        current.pageCount = pages.length;
        contentBox.innerHTML = pages.map((page,index) => {
          const url = safeImage(typeof page === 'string' ? page : page.url);
          const fallback = typeof page === 'string' ? '' : safeImage(page.fallback);
          return `<figure class="reader-page" data-page="${index}"><img ${url ? `src="${esc(url)}"` : ''}${fallback ? ` data-fallback="${esc(fallback)}"` : ''} alt="${esc(current.chapter.title)}，第 ${index + 1} 页" loading="${index < 2 ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"><figcaption>第 ${index + 1} 页</figcaption><button type="button" class="reader-image-retry" hidden>图片加载失败，点击重试</button></figure>`;
        }).join('');
        if(response.content.attribution){
          const attribution=document.createElement('p');attribution.className='reader-attribution';attribution.textContent=response.content.attribution;
          if(response.content.licenseUrl==='https://www.peppercarrot.com/en/about/index.html'){const link=document.createElement('a');link.href=response.content.licenseUrl;link.target='_blank';link.rel='noopener noreferrer';link.textContent='查看作者与授权';attribution.append(' · ',link);}
          contentBox.append(attribution);
        }
      } else throw new Error('这个来源返回了不支持的阅读内容。');
      current.loaded = true; current.restoring = true;
      document.getElementById('reader-bottom-nav').hidden = false;
      updateReaderNavigation();
      /* 下一章静默预取：正文 / 内容清单 + 前 2 张图，翻章和自动接章都不用干等 */
      {
        const nextIndex = current.chapters.findIndex(item => chapterKey(item) === chapterKey(current.chapter)) + 1;
        const next = current.chapters[nextIndex];
        if (next) readerFetchContent(next).then(response => preloadChapterImages(response?.content?.pages, 2)).catch(() => {});
      }
      requestAnimationFrame(() => {
        if (reader !== current || version !== readerVersion) return;
        if (resume && current.type === 'images') {
          current.restoreAnchor = {page:Math.max(0,Math.min(current.pageCount - 1,Number(resume.page) || 0)),position:Math.max(0,Math.min(1,Number(resume.position) || 0))};
          restoreImageAnchor();
          document.getElementById('reader-position').textContent = `第 ${current.restoreAnchor.page + 1} / ${current.pageCount} 页`;
          /* 续读落点前后 2 页立即加载，别等滚动 */
          contentBox.querySelectorAll('.reader-page img').forEach((img, i) => {
            if (Math.abs(i - current.restoreAnchor.page) <= 2) { img.loading = 'eager'; if (i === current.restoreAnchor.page) img.fetchPriority = 'high'; }
          });
        } else if (resume) viewport.scrollTop = Math.max(0,Math.min(1,Number(resume.position) || 0)) * (viewport.scrollHeight - viewport.clientHeight);
        if (!current.restoreAnchor) { current.restoring = false; scheduleSave(); }
        syncToolbarProgress();
        /* 章很短、一屏就到底时也直接接上下一章，读者不用先滚一下。 */
        if (current.type === 'text') { maybeAppendReaderNext(); markReaderStreamEnd(); }
      });
    } catch (error) {
      if (error.name === 'AbortError' || !reader || reader !== current || version !== readerVersion) return;
      contentBox.innerHTML = `<div class="reader-message reader-error"><span>${icon('cloud_off')}</span><h3>这一章加载失败</h3><p>${esc(error.message)}</p><button type="button" class="btn btn-play" id="reader-retry">重试这一章</button><button type="button" class="btn btn-info" id="reader-error-source">选择其他来源</button></div>`;
      document.getElementById('reader-retry').onclick = () => loadChapter(chapter, resume, false);
      document.getElementById('reader-error-source').onclick = () => openSourcePicker('reader');
    }
  }
  function closeReader() {
    flushProgress(); contentController?.abort(); readerVersion++;
    reader = null; if (dialog.open) dialog.close(); contentBox.replaceChildren();
    setToolbar(false);
    document.body.style.overflow = document.getElementById('detail-dialog').open ? 'hidden' : '';
    updateDetailState(); renderChapters();
    saveQueue.then(() => { if (detail && selectedEntry && chapters.length) loadPreview(); }).catch(() => {});
  }
  /* ---- 换源浮窗：点按钮立刻弹出，自动拿当前书名向所有来源搜一遍 ---- */
  let sourcePickerMode = 'detail';
  function pickerEntries() { return sourcePickerMode === 'reader' ? (reader?.sources || []) : sourceEntries; }
  function pickerCurrentId() { return String(sourcePickerMode === 'reader' ? reader?.entry?.id || '' : selectedEntry?.id || ''); }
  function renderSourcePicker(entries, message) {
    const list = document.getElementById('source-picker-list');
    if (!list) return;
    if (message !== undefined) document.getElementById('source-picker-hint').textContent = message;
    const current = pickerCurrentId();
    if (!entries.length) { list.innerHTML = '<p class="source-picker-empty">这次没有搜到有这个作品的来源，可能是源站暂时不可用。</p><button type="button" class="source-picker-retry" data-picker-retry>重新搜索</button>'; return; }
    list.innerHTML = entries.map(entry => {
      const isCurrent = String(entry.id) === current;
      const note = [entry.title, entry.author].filter(Boolean).join(' · ') || '同作品';
      return `<button type="button" class="source-picker-option${isCurrent ? ' is-current' : ''}" data-picker-entry="${esc(entry.id)}"><span class="material-icons-round" aria-hidden="true">auto_stories</span><span class="copy"><strong>${esc(entry.sourceName || '阅读来源')}</strong><small>${isCurrent ? '当前来源 · ' : ''}${esc(note)}</small></span><span class="material-icons-round" aria-hidden="true">chevron_right</span></button>`;
    }).join('');
  }
  function closeSourcePicker() {
    const box = document.getElementById('source-picker');
    if (!box || !box.open) return;
    box.close();
    const behind = document.getElementById('detail-dialog').open || document.getElementById('reader-dialog').open;
    document.body.style.overflow = behind ? 'hidden' : '';
  }
  async function openSourcePicker(mode = 'detail') {
    const work = (mode === 'reader' ? reader?.work : detail?.work) || null;
    if (!work) return;
    sourcePickerMode = mode;
    const box = document.getElementById('source-picker');
    const list = document.getElementById('source-picker-list');
    document.getElementById('source-picker-work').textContent = work.title;
    document.getElementById('source-picker-hint').textContent = '正在按书名搜索有这个作品的来源…';
    list.innerHTML = '';
    if (!box.open) box.showModal();
    document.body.style.overflow = 'hidden';
    /* 已有列表先秒开，再自动向所有来源搜索一遍补全。 */
    const cached = pickerEntries();
    if (cached.length) renderSourcePicker(cached, `已列出 ${cached.length} 个来源，正在继续搜索…`);
    try {
      const data = await request(endpoint(work.id) + '/sources/search', { method: 'POST', body: { q: work.title } });
      if (!box.open) return;
      const items = data.items || [];
      if (mode === 'reader' && reader) reader.sources = items;
      else sourceEntries = items;
      const missing = (data.errors || []).length;
      renderSourcePicker(items, items.length
        ? `共 ${items.length} 个来源有这个作品${missing ? `，${missing} 个来源暂时不可用` : ''}`
        : '这次没搜到别的来源，可以换个书名再试');
    } catch (error) {
      if (!box.open) return;
      document.getElementById('source-picker-hint').textContent = '搜索来源失败：' + (error.message || '网络错误');
    }
  }
  function pickSource(entryId) {
    const mode = sourcePickerMode;
    closeSourcePicker();
    if (mode === 'reader') switchReaderSource(entryId);
    else selectSource(entryId);
  }
  function returnToSources() {
    closeReader(); revealSourceSection();
    document.querySelector('[data-reading-search]')?.focus({preventScroll:true});
  }
  function scrollReaderTo(chapter) {
    const section = readerSectionOf(chapter);
    if (!section) return false;
    viewport.scrollTop = Math.max(0, section.offsetTop - 10);
    return true;
  }
  function moveChapter(direction) {
    if (!reader?.loaded) return;
    const index = reader.chapters.findIndex(item => chapterKey(item) === chapterKey(readerStreamChapter()));
    const target = reader.chapters[index + direction];
    if (!target) return;
    /* 已经接进页面的章直接滚过去；还没接就先追加再滚，保持连续阅读。 */
    if (reader.type === 'text') {
      if (scrollReaderTo(target)) return;
      if (direction > 0) { appendReaderNextChapter().then(() => { if (reader) scrollReaderTo(target); }); return; }
    }
    loadChapter(target);
  }

  document.getElementById('source-picker').addEventListener('click', event => {
    if (event.target === event.currentTarget) { closeSourcePicker(); return; }
    if (event.target.closest('[data-source-close]')) { closeSourcePicker(); return; }
    if (event.target.closest('[data-picker-retry]')) { openSourcePicker(sourcePickerMode); return; }
    const row = event.target.closest('[data-picker-entry]');
    if (row) pickSource(row.dataset.pickerEntry);
  });
  document.getElementById('reader-close').onclick = closeReader;
  document.getElementById('reader-change-source').onclick = () => openSourcePicker('reader');
  document.getElementById('reader-tool-source').onclick = () => openSourcePicker('reader');
  document.getElementById('reader-bookshelf').onclick = toggleReaderFavorite;
  document.getElementById('reader-previous').onclick = () => moveChapter(-1);
  document.getElementById('reader-next').onclick = () => moveChapter(1);
  document.getElementById('reader-bottom-previous').onclick = () => moveChapter(-1);
  document.getElementById('reader-bottom-next').onclick = () => moveChapter(1);
  document.getElementById('reader-directory-toggle').onclick = () => toggleDirectory();
  document.getElementById('reader-directory-close').onclick = () => {
    reader.directoryPinned = !reader.directoryPinned;
    syncPinButtons();
    if (!reader.directoryPinned) { document.getElementById('reader-directory').hidden = true; document.getElementById('reader-directory-toggle').focus(); }
  };
  document.getElementById('reader-directory-search').oninput = () => { if(reader)reader.directoryVisible=160;renderReaderDirectory(); };
  document.getElementById('reader-settings-toggle').onclick = () => toggleSettings();
  /* 工具栏按钮：上一话 / 下一话 / 目录 / 日间 / 设置，与顶栏共用同一套状态。 */
  document.getElementById('reader-tool-previous').onclick = () => moveChapter(-1);
  document.getElementById('reader-tool-next').onclick = () => moveChapter(1);
  document.getElementById('reader-tool-directory').onclick = () => toggleDirectory(true);
  document.getElementById('reader-tool-settings').onclick = () => toggleSettings(true);
  document.getElementById('reader-tool-theme').onclick = () => { themeControl.value = themeControl.value === 'dark' ? 'paper' : 'dark'; applyPreferences(); };
  progressInput?.addEventListener('input', () => {
    progressDragging = true;
    const range = readerProgressRange();
    viewport.scrollTop = range.start + (Number(progressInput.value) / 1000) * range.max;
  });
  progressInput?.addEventListener('change', () => { progressDragging = false; flushProgress(); syncToolbarProgress(); });
  /* 单击内容显隐工具栏：拖动滚动、点按钮、选中文字都不触发。 */
  let tapStart = null;
  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) { tapStart = null; return; }
    tapStart = { x: event.clientX, y: event.clientY, at: Date.now() };
  }, { passive: true });
  viewport.addEventListener('pointerup', event => {
    const start = tapStart; tapStart = null;
    if (!start || !reader) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12 || Date.now() - start.at > 800) return;
    if (event.target.closest('button, a, input, label, select, textarea')) return;
    if (String(window.getSelection?.() || '')) return;
    toggleToolbar();
  });
  window.addEventListener('resize', () => { if (dialog.dataset.toolbar === 'visible') dialog.style.setProperty('--reader-toolbar-h', (toolbar?.scrollHeight || 0) + 'px'); });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!document.getElementById('reader-directory').hidden) { document.getElementById('reader-directory').hidden = true; return; }
    if (!document.getElementById('reader-settings').hidden) { document.getElementById('reader-settings').hidden = true; return; }
    closeReader();
  });
  dialog.addEventListener('close', () => { if (reader) closeReader(); });
  let readerScrollFrame = 0;
  viewport.addEventListener('scroll', () => {
    scheduleSave();
    if (readerScrollFrame) return;
    readerScrollFrame = requestAnimationFrame(() => {
      readerScrollFrame = 0;
      if (!reader || reader.type !== 'text') return;
      syncReaderStreamChapter();
      maybeAppendReaderNext();
    });
  }, {passive:true});
  for (const type of ['wheel','touchstart','pointerdown','keydown']) viewport.addEventListener(type, releaseRestore, {passive:true});
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushProgress(); });
  window.addEventListener('pagehide', flushProgress);
  dialog.addEventListener('keydown', event => {
    if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName) || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); moveChapter(-1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); moveChapter(1); }
  });
  contentBox.addEventListener('error', event => {
    if (event.target.tagName !== 'IMG') return;
    const figure = event.target.closest('.reader-page'); if (!figure) return;
    /* 代理偶发失败先重试代理，再退回直连，最后才提示重试。 */
    if (retryProxiedImage(event.target)) return;
    const fallback = event.target.dataset.fallback;
    if (fallback) { event.target.removeAttribute('data-fallback'); event.target.src = fallback; return; }
    figure.classList.add('has-error'); figure.querySelector('button').hidden = false;
  }, true);
  contentBox.addEventListener('load', event => {
    if (event.target.tagName !== 'IMG') return;
    const figure = event.target.closest('.reader-page'); if (!figure) return;
    figure.classList.remove('has-error'); figure.querySelector('button').hidden = true;
    if (reader?.restoreAnchor) { restoreImageAnchor(); return; }
    if (!reader?.restoring) scheduleSave();
  }, true);
  contentBox.addEventListener('click', event => {
    const retry = event.target.closest('.reader-image-retry'); if (!retry) return;
    const image = retry.closest('.reader-page').querySelector('img'), src = image.getAttribute('src');
    if (!src) return; retry.textContent = '正在重新加载…'; image.removeAttribute('src'); image.src = src;
  });
  /* 预览图片直连失败先换服务端代理，再失败才亮出重试按钮，行为与阅读器一致。 */
  document.addEventListener('error', event => {
    if (event.target.tagName !== 'IMG' || !event.target.closest('#reading-preview')) return;
    const figure = event.target.closest('.reader-page'); if (!figure) return;
    if (retryProxiedImage(event.target)) return;
    const fallback = event.target.dataset.fallback;
    if (fallback) { event.target.removeAttribute('data-fallback'); event.target.src = fallback; return; }
    figure.classList.add('has-error'); figure.querySelector('button').hidden = false;
  }, true);
  const fontControl = document.getElementById('reader-font-size');
  const themeControl = document.getElementById('reader-theme');
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem('yingji.reader.preferences') || '{}'); } catch {}
  fontControl.value = Math.max(16, Math.min(30, Number(preferences.fontSize) || 20));
  themeControl.value = ['dark','paper','sepia'].includes(preferences.theme) ? preferences.theme : 'dark';
  function applyPreferences() {
    dialog.style.setProperty('--reader-font-size', fontControl.value + 'px'); dialog.dataset.theme = themeControl.value;
    updateThemeButton();
    try { localStorage.setItem('yingji.reader.preferences', JSON.stringify({fontSize:Number(fontControl.value),theme:themeControl.value})); } catch {}
  }
  fontControl.oninput = applyPreferences; themeControl.onchange = applyPreferences; applyPreferences();
  return {isReading, card, mountDetail, unmountDetail, getLibrary, getState, rememberWork, getWork, prefetchWork, closeReader, clearHistory};
}
