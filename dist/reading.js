/* 漫画与小说共用作品详情、收藏、选源和阅读进度。内容按章节请求。 */
import {detailURL,readPageRoute,localAsset} from './page-router.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isReading = work => ['comic', 'novel'].includes(work?.channel);
const descriptionOf = work => work?.summarySource === 'builtin-collection' ? '' : work?.summary || '';
const safeImage = value => /^(?:https?:\/\/|\/(?!\/)|assets\/)/i.test(String(value || '')) ? String(localAsset(value)) : '';
const normalizeTitle = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const icon = name => `<span class="material-icons-round" aria-hidden="true">${name}</span>`;
const chapterKey = chapter => String(chapter?.id ?? '');
const timeLabel = value => value ? new Intl.DateTimeFormat('zh-CN', {month:'short', day:'numeric'}).format(new Date(value)) : '';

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
  let sourceController, chapterController, contentController, saveTimer, saveQueue = Promise.resolve();
  let knownWorks = new Map(), sourceEntries = [], chapters = [], selectedEntry = null;
  const dialog = document.getElementById('reader-dialog');
  const viewport = document.getElementById('reader-viewport');
  const contentBox = document.getElementById('reader-content');
  const owner = () => getUser()?.id || 'guest';
  const storageKey = () => 'yingji.reading.v1.' + owner();
  const endpoint = id => '/api/reading/works/' + encodeURIComponent(id);
  let records = readRecords();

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
  function getState(id) { return states.get(id) || records[id]?.state || null; }
  function rememberWork(work) { if (work?.id) knownWorks.set(work.id, work); }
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
        const next = {...previous, ...patch, updatedAt: Date.now()};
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
    const image = safeImage(work.poster);
    const author = work.author || work.director || '作者待补充';
    const type = work.channel === 'comic' ? '漫画' : '小说';
    return `<article class="movie-card reading-card" style="--delay:${Math.min(index,11)*22}ms;--reading-accent:${work.channel === 'comic' ? '#ac83d8' : '#d9ad70'}"><a class="poster-link cardImageContainer reading-cover" href="${esc(detailURL(work,readPageRoute(location.href).state))}" data-movie="${esc(work.id)}" aria-label="查看${esc(work.title)}详情"><span class="reading-cover-fallback">${icon(work.channel === 'comic' ? 'auto_stories' : 'menu_book')}<span>${esc(work.title)}</span></span>${image ? `<img src="${esc(image)}" alt="${esc(work.title)}封面" loading="lazy" width="400" height="600">` : ''}${state?.favorite ? `<span class="reading-favorite-badge" title="已收藏">${icon('bookmark')}</span>` : ''}${work.sourceCount ? `<span class="reading-source-badge">${Number(work.sourceCount)} 个来源</span>` : ''}<span class="poster-overlay"><span>${icon('auto_stories')}查看作品详情</span></span></a><a class="movie-title" href="${esc(detailURL(work,readPageRoute(location.href).state))}" data-movie="${esc(work.id)}" title="${esc(work.title)}">${esc(work.title)}</a><p class="movie-meta"><span>${esc(author)}</span><i></i><span>${type}</span></p>${showHistory && state?.chapterTitle ? `<p class="movie-time reading-card-progress">${esc(state.chapterTitle)}${state.updatedAt ? ' · ' + esc(timeLabel(state.updatedAt)) : ''}</p>` : ''}</article>`;
  }

  async function getLibrary(kind, {favorite = false} = {}) {
    if (getUser()) {
      const response = await request('/api/reading/library?' + new URLSearchParams({kind, ...(favorite ? {favorite:'true'} : {})}));
      for (const work of response.items || []) { rememberWork(work); if (work.readingState) remember(work, work.readingState); }
      return response;
    }
    let items = Object.values(records).filter(record => record?.work?.channel === kind && (favorite ? record.state?.favorite : record.state?.chapterId)).sort((a,b) => Number(b.state?.updatedAt || 0) - Number(a.state?.updatedAt || 0)).map(record => ({...record.work, readingState:record.state}));
    // Image tickets expire and the server can restart. Refresh metadata in one
    // bounded request while retaining each visitor's local reading state.
    if(items.length){try{const latest=await request('/api/movies/lookup',{method:'POST',body:{ids:items.map(item=>item.id)}}),byId=new Map((latest.items||[]).map(item=>[item.id,item]));items=items.map(item=>({...item,...byId.get(item.id),readingState:item.readingState}));}catch{}}
    return {items};
  }

  function unmountDetail() {
    detailVersion++; sourceController?.abort(); chapterController?.abort();
    detail = null; selectedEntry = null; sourceEntries = []; chapters = [];
    if (dialog.open) closeReader();
  }

  function renderDetailShell(work) {
    const state = getState(work.id), image = safeImage(work.poster);
    const author = work.author || work.director || '作者资料暂未收录';
    const type = work.channel === 'comic' ? '漫画' : '小说';
    const container = document.getElementById('detail-body');
    container.innerHTML = `<div class="reading-detail" data-reading-kind="${work.channel}"><div class="reading-detail-summary"><div class="reading-detail-cover reading-cover"><span class="reading-cover-fallback">${icon(work.channel === 'comic' ? 'auto_stories' : 'menu_book')}</span>${image ? `<img src="${esc(image)}" alt="${esc(work.title)}封面" width="400" height="600">` : ''}</div><div class="reading-detail-copy"><p class="reading-eyebrow">映集 · ${type}</p><h2 id="detail-title">${esc(work.title)}</h2>${work.originalTitle && work.originalTitle !== work.title ? `<p class="reading-original-title">${esc(work.originalTitle)}</p>` : ''}<p class="reading-author">${esc(author)}</p><div class="reading-tags">${[work.year, ...(work.genres || []).slice(0,5)].filter(Boolean).map(tag => `<span>${esc(tag)}</span>`).join('')}</div><p class="reading-description">${esc(descriptionOf(work) || '暂无作品简介，选择来源后可查看该来源的资料。')}</p><div class="reading-detail-actions"><button type="button" class="btn btn-play" data-reading-start>${icon('menu_book')}${state?.chapterTitle ? '继续阅读' : '选择来源阅读'}</button><button type="button" class="btn btn-info" data-reading-favorite aria-pressed="${!!state?.favorite}">${icon(state?.favorite ? 'bookmark' : 'bookmark_border')}<span>${state?.favorite ? '已收藏' : '收藏作品'}</span></button></div><p class="reading-resume-note" id="reading-resume-note">${state?.chapterTitle ? '上次读到：' + esc(state.chapterTitle) : getUser() ? '收藏与进度会随账号保存。' : '当前为访客，收藏与进度保存在此浏览器。'}</p></div></div><section class="reading-source-section" aria-labelledby="reading-source-title"><div class="reading-section-heading"><div><p class="reading-eyebrow">选择适合你的阅读来源</p><h3 id="reading-source-title">阅读来源</h3></div><button type="button" class="reading-small-button" data-reading-search>${icon('refresh')}查找来源</button></div><form id="reading-source-search" class="reading-source-search"><label for="reading-source-query" class="sr-only">使用书名或别名查找来源</label><input id="reading-source-query" maxlength="100" value="${esc(work.title)}" placeholder="换个书名或别名查找"><button type="submit">查找</button></form><div id="reading-sources" aria-live="polite"><p class="reading-muted">正在读取来源…</p></div></section><section class="reading-chapter-section" id="reading-chapter-section" hidden aria-labelledby="reading-chapter-title"><div class="reading-section-heading"><div><p class="reading-eyebrow" id="reading-selected-source"></p><h3 id="reading-chapter-title">章节目录</h3></div><button type="button" class="reading-small-button" data-reading-reverse>${icon('swap_vert')}倒序</button></div><p id="reading-alignment" class="reading-alignment" hidden></p><label class="reading-chapter-filter"><span class="sr-only">搜索章节</span><input id="reading-chapter-query" type="search" placeholder="搜索章节名称" autocomplete="off"></label><div id="reading-chapters" class="reading-chapter-list"></div></section></div>`;
    container.querySelector('[data-reading-favorite]').addEventListener('click', toggleFavorite);
    container.querySelector('[data-reading-start]').addEventListener('click', continueReading);
    container.querySelector('[data-reading-search]').addEventListener('click', () => loadSources(true));
    container.querySelector('#reading-source-search').addEventListener('submit', event => { event.preventDefault(); loadSources(true); });
    container.querySelector('#reading-chapter-query').addEventListener('input', () => { detail.chapterVisible=160; renderChapters(); });
    container.querySelector('[data-reading-reverse]').addEventListener('click', event => { detail.reversed = !detail.reversed; event.currentTarget.innerHTML = icon('swap_vert') + (detail.reversed ? '正序' : '倒序'); renderChapters(); });
  }

  async function mountDetail(work) {
    unmountDetail();
    const version = detailVersion;
    rememberWork(work); detail = {work, version, reversed:false};
    renderDetailShell(work);
    const dataPromise = saveQueue.then(() => request(endpoint(work.id))).then(data => {
      if (!detail || version !== detailVersion) return;
      if (data.state) remember(data.work || work, data.state);
      else if (getUser()) { states.delete(work.id); delete records[work.id]; }
      progressConflicts.delete(work.id);
      if (data.work) { detail.work = {...work, ...data.work}; rememberWork(detail.work); updateDetailMetadata(detail.work); }
      updateDetailState();
    }).catch(error => { if (detail && version === detailVersion) document.getElementById('reading-resume-note').textContent = getUser() ? '阅读记录暂时无法加载：' + error.message : '访客记录保存在此浏览器。'; });
    detail.stateReady = dataPromise;
    await loadSources(false);
    await dataPromise;
  }

  function updateDetailMetadata(work) {
    const title = document.getElementById('detail-title'); if (title) title.textContent = work.title;
    const tags = document.querySelector('.reading-tags'); if (tags) tags.innerHTML = [work.year, ...(work.genres || []).slice(0,5)].filter(Boolean).map(tag => `<span>${esc(tag)}</span>`).join('');
    const author = document.querySelector('.reading-author'); if (author) author.textContent = work.author || work.director || '作者资料暂未收录';
    const description = document.querySelector('.reading-description'); if (description) description.textContent = descriptionOf(work) || '暂无作品简介，选择来源后可查看该来源的资料。';
    const image = document.querySelector('.reading-detail-cover img'), url = safeImage(work.poster);
    if (url && image && image.getAttribute('src') !== url) { image.hidden = false; image.src = url; image.alt = work.title + '封面'; }
    else if (url && !image) { const element = document.createElement('img'); element.src = url; element.alt = work.title + '封面'; element.width = 400; element.height = 600; document.querySelector('.reading-detail-cover')?.append(element); }
  }

  function updateDetailState() {
    if (!detail) return;
    const state = getState(detail.work.id), favorite = document.querySelector('[data-reading-favorite]');
    if (favorite) { favorite.setAttribute('aria-pressed', String(!!state?.favorite)); favorite.innerHTML = icon(state?.favorite ? 'bookmark' : 'bookmark_border') + `<span>${state?.favorite ? '已收藏' : '收藏作品'}</span>`; }
    const start = document.querySelector('[data-reading-start]');
    if (start) start.innerHTML = icon('menu_book') + (state?.chapterTitle ? '继续阅读' : '选择来源阅读');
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
    selectedEntry = null; chapters = [];
    const chapterSection = document.getElementById('reading-chapter-section'); if (chapterSection) chapterSection.hidden = true;
    const box = document.getElementById('reading-sources');
    box.innerHTML = `<div class="reading-loading">${icon('travel_explore')}<span>${search ? '正在查找可用来源…' : '正在读取来源…'}</span></div>`;
    try {
      const query = document.getElementById('reading-source-query')?.value.trim() || work.title;
      const data = await request(endpoint(work.id) + '/sources' + (search ? '/search' : ''), {method:search ? 'POST' : 'GET', ...(search ? {body:{q:query}} : {}), signal:controller.signal});
      if (!detail || version !== detailVersion || controller.signal.aborted) return;
      sourceEntries = data.items || [];
      renderSources(data.errors || data.warnings || []);
      const state = getState(work.id);
      if (state?.entryId && sourceEntries.some(entry => String(entry.id) === String(state.entryId))) selectSource(state.entryId, false);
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
    const section = document.getElementById('reading-chapter-section'); section.hidden = false;
    document.getElementById('reading-selected-source').textContent = entry.sourceName || '已选来源';
    document.getElementById('reading-chapters').innerHTML = '<p class="reading-muted">正在加载章节目录…</p>';
    document.getElementById('reading-alignment').hidden = true;
    if (scroll) section.scrollIntoView({behavior:'smooth', block:'start'});
    try {
      const data = await request('/api/reading/entries/' + encodeURIComponent(entry.id) + '/chapters', {signal:controller.signal});
      if (!detail || version !== detailVersion || controller.signal.aborted || selectedEntry?.id !== entry.id) return;
      chapters = data.items || [];
      detail.sourceAlignment = {entryId:entry.id, resume:data.resume};
      const state = getState(detail.work.id), matched = alignedChapter(state);
      const note = document.getElementById('reading-alignment');
      if (state?.chapterTitle) { note.hidden = false; note.textContent = matched ? `已找到上次章节：${matched.title}` : `上次读到“${state.chapterTitle}”，请在这个来源确认对应章节。`; }
      renderChapters();
    } catch (error) {
      if (error.name === 'AbortError' || !detail || version !== detailVersion) return;
      document.getElementById('reading-chapters').innerHTML = `<div class="reading-empty"><p>${esc(error.message)}</p><button class="btn btn-info" type="button" data-chapter-retry>重试目录</button></div>`;
      document.querySelector('[data-chapter-retry]').onclick = () => selectSource(entry.id);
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
    const state = getState(detail.work.id);
    if (state?.entryId) {
      if (!selectedEntry || String(selectedEntry.id) !== String(state.entryId)) await selectSource(state.entryId);
      if (!detail) return;
      const chapter = alignedChapter(state);
      if (chapter && selectedEntry) { openReader(detail.work, selectedEntry, chapter, state); return; }
    }
    document.querySelector('.reading-source-section')?.scrollIntoView({behavior:'smooth', block:'start'});
    if (!sourceEntries.length) await loadSources(true);
    else if (sourceEntries.length === 1 && !selectedEntry) await selectSource(sourceEntries[0].id, true);
  }

  function captureProgress() {
    if (!reader?.loaded || !reader.chapter) return null;
    let position = viewport.scrollHeight > viewport.clientHeight ? viewport.scrollTop / (viewport.scrollHeight - viewport.clientHeight) : 0;
    let page = 0;
    if (reader.type === 'images') {
      const pages = Array.from(contentBox.querySelectorAll('.reader-page'));
      const top = viewport.getBoundingClientRect().top;
      let nearest = pages.findIndex(node => node.getBoundingClientRect().bottom > top + 40);
      if (nearest < 0) nearest = Math.max(0,pages.length - 1);
      const node = pages[nearest]; page = nearest;
      position = node ? Math.max(0,Math.min(1,(top - node.getBoundingClientRect().top) / Math.max(1,node.getBoundingClientRect().height))) : 0;
    }
    return {work:reader.work, patch:{entryId:reader.entry.id, chapterId:chapterKey(reader.chapter), chapterTitle:reader.chapter.title, chapterIndex:Number(reader.chapter.index) || 0, position:Math.max(0,Math.min(1,position)), page}};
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
    document.getElementById('reader-previous').disabled = !reader?.loaded || index <= 0;
    document.getElementById('reader-next').disabled = !reader?.loaded || index < 0 || index >= reader.chapters.length - 1;
    document.getElementById('reader-bottom-previous').disabled = document.getElementById('reader-previous').disabled;
    document.getElementById('reader-bottom-next').disabled = document.getElementById('reader-next').disabled;
  }
  async function openReader(work, entry, chapter, resume = null) {
    if (!chapter) return;
    const version = detailVersion;
    await detail?.stateReady;
    if (!detail || detailVersion !== version || detail.work.id !== work.id) return;
    if (dialog.open) await flushProgress();
    reader = {work, entry, chapter:null, chapters:chapters.slice(), loaded:false, type:work.channel === 'comic' ? 'images' : 'text'};
    dialog.dataset.kind = work.channel;
    document.getElementById('reader-work-title').textContent = work.title;
    document.getElementById('reader-source-label').textContent = entry.sourceName || '阅读来源';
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
        contentBox.innerHTML = `<h2>${esc(current.chapter.title)}</h2>${paragraphs.map(paragraph => `<p>${esc(paragraph)}</p>`).join('')}`;
        if (response.content.accessNote) {
          const note = document.createElement('p');
          note.className = 'reader-attribution';
          note.textContent = response.content.accessNote;
          if (/^https:\/\/book\.sfacg\.com\/Novel\/\d+\/$/.test(response.content.sourceUrl || '')) {
            const link = document.createElement('a');
            link.href = response.content.sourceUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = '前往原站';
            note.append(' · ', link);
          }
          contentBox.append(note);
        }
      } else if (current.type === 'images') {
        const pages = response.content.pages || [];
        if (!pages.length) throw new Error('这一章暂时没有图片，可重试或切换来源。');
        current.pageCount = pages.length;
        contentBox.innerHTML = pages.map((page,index) => {
          const url = safeImage(typeof page === 'string' ? page : page.url);
          return `<figure class="reader-page" data-page="${index}"><img ${url ? `src="${esc(url)}"` : ''} alt="${esc(current.chapter.title)}，第 ${index + 1} 页" loading="${index < 2 ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"><figcaption>第 ${index + 1} 页</figcaption><button type="button" class="reader-image-retry" hidden>图片加载失败，点击重试</button></figure>`;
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
      requestAnimationFrame(() => {
        if (reader !== current || version !== readerVersion) return;
        if (resume && current.type === 'images') {
          current.restoreAnchor = {page:Math.max(0,Math.min(current.pageCount - 1,Number(resume.page) || 0)),position:Math.max(0,Math.min(1,Number(resume.position) || 0))};
          restoreImageAnchor();
          document.getElementById('reader-position').textContent = `第 ${current.restoreAnchor.page + 1} / ${current.pageCount} 页`;
        } else if (resume) viewport.scrollTop = Math.max(0,Math.min(1,Number(resume.position) || 0)) * (viewport.scrollHeight - viewport.clientHeight);
        if (!current.restoreAnchor) { current.restoring = false; scheduleSave(); }
      });
    } catch (error) {
      if (error.name === 'AbortError' || !reader || reader !== current || version !== readerVersion) return;
      contentBox.innerHTML = `<div class="reader-message reader-error"><span>${icon('cloud_off')}</span><h3>这一章加载失败</h3><p>${esc(error.message)}</p><button type="button" class="btn btn-play" id="reader-retry">重试这一章</button><button type="button" class="btn btn-info" id="reader-error-source">选择其他来源</button></div>`;
      document.getElementById('reader-retry').onclick = () => loadChapter(chapter, resume, false);
      document.getElementById('reader-error-source').onclick = returnToSources;
    }
  }
  function closeReader() {
    flushProgress(); contentController?.abort(); readerVersion++;
    reader = null; if (dialog.open) dialog.close(); contentBox.replaceChildren();
    document.body.style.overflow = document.getElementById('detail-dialog').open ? 'hidden' : '';
    updateDetailState(); renderChapters();
  }
  function returnToSources() {
    closeReader(); document.querySelector('.reading-source-section')?.scrollIntoView({behavior:'smooth',block:'start'});
    document.querySelector('[data-reading-search]')?.focus({preventScroll:true});
  }
  function moveChapter(direction) {
    if (!reader?.loaded) return;
    const index = reader.chapters.findIndex(item => chapterKey(item) === chapterKey(reader.chapter));
    if (reader.chapters[index + direction]) loadChapter(reader.chapters[index + direction]);
  }

  document.getElementById('reader-close').onclick = closeReader;
  document.getElementById('reader-change-source').onclick = returnToSources;
  document.getElementById('reader-previous').onclick = () => moveChapter(-1);
  document.getElementById('reader-next').onclick = () => moveChapter(1);
  document.getElementById('reader-bottom-previous').onclick = () => moveChapter(-1);
  document.getElementById('reader-bottom-next').onclick = () => moveChapter(1);
  document.getElementById('reader-directory-toggle').onclick = () => { const box = document.getElementById('reader-directory'); box.hidden = !box.hidden; if (!box.hidden) { renderReaderDirectory(); document.getElementById('reader-directory-search').focus(); } };
  document.getElementById('reader-directory-close').onclick = () => { document.getElementById('reader-directory').hidden = true; document.getElementById('reader-directory-toggle').focus(); };
  document.getElementById('reader-directory-search').oninput = () => { if(reader)reader.directoryVisible=160;renderReaderDirectory(); };
  document.getElementById('reader-settings-toggle').onclick = () => { const box = document.getElementById('reader-settings'); box.hidden = !box.hidden; };
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeReader(); });
  dialog.addEventListener('close', () => { if (reader) closeReader(); });
  viewport.addEventListener('scroll', scheduleSave, {passive:true});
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
  document.addEventListener('error', event => { if (event.target.tagName === 'IMG' && event.target.closest('.reading-cover')) event.target.hidden = true; }, true);
  const fontControl = document.getElementById('reader-font-size');
  const themeControl = document.getElementById('reader-theme');
  let preferences = {};
  try { preferences = JSON.parse(localStorage.getItem('yingji.reader.preferences') || '{}'); } catch {}
  fontControl.value = Math.max(16, Math.min(30, Number(preferences.fontSize) || 20));
  themeControl.value = ['dark','paper','sepia'].includes(preferences.theme) ? preferences.theme : 'dark';
  function applyPreferences() {
    dialog.style.setProperty('--reader-font-size', fontControl.value + 'px'); dialog.dataset.theme = themeControl.value;
    try { localStorage.setItem('yingji.reader.preferences', JSON.stringify({fontSize:Number(fontControl.value),theme:themeControl.value})); } catch {}
  }
  fontControl.oninput = applyPreferences; themeControl.onchange = applyPreferences; applyPreferences();
  return {isReading, card, mountDetail, unmountDetail, getLibrary, getState, rememberWork, closeReader};
}
