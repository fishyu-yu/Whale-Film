import { initQuarkTab } from './quark-admin.js';
const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3000); }
function showErr(id, msg) { const el = $(id); el.textContent = msg; el.hidden = false; }

const TOKEN_KEY = 'yingji.token';
try{localStorage.removeItem(TOKEN_KEY);}catch{}
function authHeaders(extra={}){return {...extra};}
async function api(url, body) {
  const r = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}
async function uploadImage(file) {
  const buf = await file.arrayBuffer();
  const r = await fetch('/api/admin/upload', { method: 'POST', headers: authHeaders({ 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': file.name }), body: buf });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

/* ---------- 守卫 ---------- */

let me = null;
(async () => {
  const res = await api('/api/auth/me');
  if (!res.ok || res.data.user?.role !== 'admin') {
    document.body.innerHTML = `<main class="library" style="min-height:70vh"><div class="empty-state" style="margin-top:60px"><span class="material-icons-round">lock_outline</span><h3>无权访问</h3><p>本页仅管理员可访问，请使用管理员账号登录后重试。</p><a class="btn btn-play" href="index.html">返回映集</a></div></main>`;
    return;
  }
  me = res.data.user;
  $('admin-chip').hidden = false;
  $('admin-chip-name').textContent = me.username;
  $('admin-logout').hidden = false;
  $('admin-tabs').hidden = false;
  await Promise.all([loadMovies(), loadUsers(), initShelvesTab(), initHeroTab(), initQuarkTab({ api, toast })]);
  document.querySelector(`#admin-tabs button[data-tab="${['movies','shelves','hero','users','quark'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'movies'}"]`)?.click();
})();

$('admin-logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', {}); } catch {}
  try { localStorage.removeItem(TOKEN_KEY); } catch {}
  location.href = 'index.html';
});

/* ---------- 标签切换 ---------- */

$('admin-tabs').addEventListener('click', e => {
  const btn = e.target.closest('[data-tab]');
  if (!btn) return;
  document.querySelectorAll('#admin-tabs button').forEach(b => { const on = b === btn; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
  for (const sec of document.querySelectorAll('[id^="tab-"]')) sec.hidden = sec.id !== 'tab-' + btn.dataset.tab;
  history.replaceState(null, '', '#' + btn.dataset.tab);
});

/* ---------- 影片管理 ---------- */

const channelNames = { movie: '电影', tv: '电视剧', anime: '动漫' };
let movies = [], moviesPage = 1, moviesPages = 1, movieLoadVersion = 0;
let usersPage = 1, usersPages = 1, userLoadVersion = 0;
const heroMovies = new Map();

async function loadMovies() {
  const version=++movieLoadVersion;
  const q=$('movies-query').value.trim();
  const { ok, data } = await api('/api/admin/movies?'+new URLSearchParams({page:String(moviesPage),pageSize:'50',q}));
  if(version!==movieLoadVersion)return;
  if (!ok) { $('movies-table-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`; return; }
  movies = data.movies || [];
  moviesPages=data.pages;
  if(moviesPage>moviesPages){moviesPage=moviesPages;return loadMovies();}
  $('movies-count').textContent = `共 ${data.total} 部`;
  $('movies-page-label').textContent=`第 ${moviesPage} / ${moviesPages} 页`;
  $('movies-prev').disabled=moviesPage<=1;$('movies-next').disabled=moviesPage>=moviesPages;
  renderMovies();
  if (heroConf.length) renderHeroConf();
}

function renderMovies() {
  $('movies-table-wrap').innerHTML = `<table class="users-table movies-table"><thead><tr><th></th><th>标题</th><th>频道</th><th>年份</th><th class="th-order">排序</th><th>操作</th></tr></thead><tbody>${
    movies.map((m, i) => `<tr>
      <td>${m.poster ? `<img class="thumb" src="${escapeHTML(m.poster)}" alt="" loading="lazy">` : '<span class="thumb thumb-empty">无图</span>'}</td>
      <td><strong>${escapeHTML(m.title)}</strong><small>${escapeHTML(m.originalTitle || '')}</small></td>
      <td>${escapeHTML(channelNames[m.channel] || m.channel)}</td>
      <td>${m.year}</td>
      <td class="th-order">${(moviesPage-1)*50+i+1}</td>
      <td><div class="row-actions">
        <button type="button" data-act="mv-up" data-id="${escapeHTML(m.id)}" ${moviesPage===1 && i===0 ? 'disabled' : ''}>↑</button>
        <button type="button" data-act="mv-down" data-id="${escapeHTML(m.id)}" ${moviesPage===moviesPages && i===movies.length-1 ? 'disabled' : ''}>↓</button>
        <button type="button" data-act="mv-edit" data-id="${escapeHTML(m.id)}">编辑</button>
        <button type="button" class="danger" data-act="mv-delete" data-id="${escapeHTML(m.id)}" data-name="${escapeHTML(m.title)}">删除</button>
      </div></td></tr>`).join('')
  }</tbody></table>`;
}

function fillForm(m) {
  $('mv-id').value = m?.id || '';
  $('mv-title').value = m?.title || '';
  $('mv-original').value = m?.originalTitle || '';
  $('mv-year').value = m?.year || '';
  $('mv-channel').value = m?.channel || 'movie';
  $('mv-genres').value = (m?.genres || []).join('、');
  $('mv-countries').value = (m?.countries || []).join('、');
  $('mv-language').value = m?.language || '';
  $('mv-director').value = m?.director || '';
  $('mv-runtime').value = m?.runtime || '';
  $('mv-summary').value = m?.summary || '';
  $('mv-source').value = m?.source || '';
  $('mv-sourceurl').value = m?.sourceUrl || '';
  for (const key of ['poster', 'backdrop', 'logo']) {
    $(`mv-${key}`).value = m?.[key] || '';
    const img = $(`mv-${key}-preview`);
    if (m?.[key]) { img.src = m[key]; img.hidden = false; } else img.hidden = true;
    $(`mv-${key}-file`).value = '';
  }
}

function openEditor(m) {
  $('movie-editor-title').textContent = m ? `编辑影片 · ${m.title}` : '新增影片';
  fillForm(m);
  $('movie-error').hidden = true;
  $('mf-results').innerHTML = '';
  $('mf-query').value = '';
  $('movie-dialog').showModal();
}

$('btn-new-movie').addEventListener('click', () => openEditor(null));

// 点 × 或「取消」关闭；点遮罩关闭；点内容不关闭
$('movie-dialog').addEventListener('click', e => {
  if (e.target.closest('[data-movie-close]')) { $('movie-dialog').close(); return; }
  if (e.target === $('movie-dialog')) $('movie-dialog').close();
});

/* ---------- 快捷编辑图片（海报 / 背景图 / 片名图） ---------- */

let imageMovie = null;
function openImageDialog(m) {
  imageMovie = m;
  $('image-dialog-title').textContent = `编辑图片 · ${m.title}`;
  for (const slot of document.querySelectorAll('#image-dialog .img-slot')) {
    const field = slot.dataset.field;
    const img = slot.querySelector('img');
    img.src = m[field] || '';
    img.parentElement.classList.toggle('empty', !m[field]);
    slot.querySelector('.ok-mark').hidden = true;
    slot.querySelector('input').value = '';
  }
  $('image-error').hidden = true;
  $('image-dialog').showModal();
}

$('image-dialog').addEventListener('click', e => {
  if (e.target.closest('[data-image-close]')) { $('image-dialog').close(); return; }
  if (e.target === $('image-dialog')) $('image-dialog').close();
});

document.querySelectorAll('#image-dialog .img-slot').forEach(slot => {
  slot.addEventListener('click', () => slot.querySelector('input').click());
  slot.querySelector('input').addEventListener('change', async () => {
    const input = slot.querySelector('input');
    const file = input.files?.[0];
    const field = slot.dataset.field;
    if (!file || !imageMovie) return;
    slot.classList.add('busy');
    $('image-error').hidden = true;
    try {
      const up = await uploadImage(file);
      if (!up.ok) { showErr('image-error', up.data.error || '上传失败'); return; }
      const { ok, data } = await api('/api/admin/movies/set-image', { id: imageMovie.id, field, path: up.data.path });
      if (!ok) { showErr('image-error', data.error || '保存失败'); return; }
      imageMovie[field] = data.path;
      const img = slot.querySelector('img');
      img.src = data.path;
      img.parentElement.classList.remove('empty');
      slot.querySelector('.ok-mark').hidden = false;
      toast(field === 'poster' ? '海报已更新' : field === 'backdrop' ? '背景图已更新' : '片名图已更新');
      loadMovies();
    } catch { showErr('image-error', '上传失败，请重试'); }
    finally { slot.classList.remove('busy'); input.value = ''; }
  });
});

/* ---------- 联网获取影片资料（Cinemeta） ---------- */

$('mf-search').addEventListener('click', async () => {
  const q = $('mf-query').value.trim();
  if (!q) { toast('请输入片名关键词'); return; }
  const btn = $('mf-search');
  btn.disabled = true; btn.textContent = '搜索中…';
  $('mf-results').innerHTML = '<p class="users-empty">正在搜索…</p>';
  try {
    const { ok, data } = await api(`/api/admin/meta/search?q=${encodeURIComponent(q)}&type=${$('mf-type').value}`);
    if (!ok) { $('mf-results').innerHTML = ''; toast(data.error || '搜索失败'); return; }
    if (!data.results?.length) { $('mf-results').innerHTML = '<p class="users-empty">没有找到匹配的影片</p>'; return; }
    $('mf-results').innerHTML = data.results.map(r => `<button type="button" class="meta-item" data-imdb="${escapeHTML(r.imdbId)}" data-type="${$('mf-type').value}"><img src="${escapeHTML(r.poster)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span><span class="mi-name">${escapeHTML(r.name)}</span><span class="mi-sub">${escapeHTML(r.year || '年份未知')}${r.genres?.length ? ' · ' + escapeHTML(r.genres.join(' / ')) : ''}${r.rating ? ' · IMDb ' + escapeHTML(r.rating) : ''}</span></span><span class="mi-action">填入 →</span></button>`).join('');
  } catch { $('mf-results').innerHTML = ''; toast('网络错误，请重试'); }
  finally { btn.disabled = false; btn.textContent = '搜索'; }
});

$('mf-results').addEventListener('click', async e => {
  const item = e.target.closest('.meta-item');
  if (!item) return;
  item.disabled = true;
  try {
    const { ok, data } = await api('/api/admin/meta/apply', { type: item.dataset.type, imdbId: item.dataset.imdb });
    if (!ok) { toast(data.error || '获取失败'); item.disabled = false; return; }
    const m = data.movie;
    $('mv-id').value = m.id || '';
    $('mv-title').value = m.title || '';
    $('mv-original').value = '';
    $('mv-year').value = m.year || '';
    if (m.channel) $('mv-channel').value = m.channel;
    $('mv-genres').value = m.genres || '';
    $('mv-countries').value = '';
    $('mv-language').value = '';
    $('mv-director').value = m.director || '';
    $('mv-runtime').value = m.runtime || '';
    $('mv-summary').value = m.summary || '';
    $('mv-source').value = m.source || '';
    $('mv-sourceurl').value = m.sourceUrl || '';
    $('mv-poster').value = m.poster || '';
    const img = $('mv-poster-preview');
    if (m.poster) { img.src = m.poster; img.hidden = false; } else { img.hidden = true; toast('该片未获取到海报，请手动上传'); }
    $('movie-error').hidden = true;
    toast('资料已填入，检查后点「保存影片」');
  } catch { toast('网络错误，请重试'); item.disabled = false; }
});

// 图片上传
document.querySelectorAll('.upload-file').forEach(input => {
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const target = input.dataset.target;
    const btnLabel = input;
    btnLabel.disabled = true;
    try {
      const { ok, data } = await uploadImage(file);
      if (ok) {
        $(target).value = data.path;
        const img = $(`${target}-preview`);
        img.src = data.path; img.hidden = false;
        toast('图片已上传');
      } else toast(data.error || '上传失败');
    } catch { toast('上传失败，请重试'); }
    finally { btnLabel.disabled = false; }
  });
});

$('movie-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('movie-error').hidden = true;
  const movie = {
    id: $('mv-id').value.trim() || undefined,
    title: $('mv-title').value.trim(),
    originalTitle: $('mv-original').value.trim(),
    year: $('mv-year').value ? Number($('mv-year').value) : undefined,
    channel: $('mv-channel').value,
    genres: $('mv-genres').value,
    countries: $('mv-countries').value,
    language: $('mv-language').value.trim(),
    director: $('mv-director').value.trim(),
    runtime: $('mv-runtime').value ? Number($('mv-runtime').value) : undefined,
    summary: $('mv-summary').value.trim(),
    source: $('mv-source').value.trim(),
    sourceUrl: $('mv-sourceurl').value.trim(),
    poster: $('mv-poster').value.trim(),
    backdrop: $('mv-backdrop').value.trim(),
    logo: $('mv-logo').value.trim()
  };
  const btn = $('movie-save');
  btn.disabled = true;
  try {
    const { ok, data } = await api('/api/admin/movies/save', { movie });
    if (ok) { toast(data.created ? `已新增《${data.movie.title}》` : `已保存《${data.movie.title}》`); $('movie-dialog').close(); loadMovies(); }
    else showErr('movie-error', data.error || '保存失败');
  } catch { showErr('movie-error', '网络错误，请重试'); }
  finally { btn.disabled = false; }
});

/* ---------- 首页货架配置 ---------- */

const SORT_LABELS = { curated: '精选排序', newest: '最新优先', rating: '评分最高', title: '片名排序' };
const CH_LABELS = { movie: '电影', tv: '电视剧', anime: '动漫' };
let shelfConf = [], editingShelf = -1;

async function initShelvesTab() {
  // 下拉选项取自片库
  try {
    const c = await (await fetch('/api/filters')).json();
    const regions = c.regions;
    const genres = c.genres;
    $('sh-region').innerHTML = '<option value="">全部地区</option>' + regions.map(r => `<option>${escapeHTML(r)}</option>`).join('');
    $('sh-genre').innerHTML = '<option value="">全部类型</option>' + genres.map(g => `<option>${escapeHTML(g)}</option>`).join('');
  } catch {}
  const { ok, data } = await api('/api/admin/shelves');
  shelfConf = ok && Array.isArray(data.shelves) ? data.shelves : [];
  renderShelfConf();
}

function shelfCondText(s) {
  const parts = [];
  if (s.channel) parts.push(CH_LABELS[s.channel] || s.channel);
  if (s.region) parts.push(s.region);
  if (s.genre) parts.push(s.genre);
  if (s.year) parts.push(s.year + ' 年之前');
  return parts.length ? parts.join(' · ') : '全部影片';
}

function renderShelfConf() {
  $('sh-count').textContent = `共 ${shelfConf.length} 个`;
  if (!shelfConf.length) { $('shelves-table-wrap').innerHTML = '<p class="users-empty">还没有配置货架，首页将展示自动频道货架。点上方「+ 新建货架」开始添加。</p>'; return; }
  $('shelves-table-wrap').innerHTML = `<table class="users-table shelves-table"><thead><tr><th></th><th>顺序</th><th>名称</th><th>筛选条件</th><th>排序</th><th>数量</th><th>状态</th><th>操作</th></tr></thead><tbody>${
    shelfConf.map((s, i) => `<tr data-shelf-index="${i}">
      <td class="drag-handle" title="按住拖拽调整顺序">≡</td>
      <td>${i + 1}</td>
      <td><strong>${escapeHTML(s.name)}</strong></td>
      <td>${escapeHTML(shelfCondText(s))}</td>
      <td>${SORT_LABELS[s.sort] || s.sort}</td>
      <td>${s.limit}</td>
      <td><span class="role-badge ${s.enabled !== false ? 'admin' : ''}">${s.enabled !== false ? '启用' : '停用'}</span></td>
      <td><div class="row-actions">
        <button type="button" data-act="sh-edit" data-i="${i}">编辑</button>
        <button type="button" data-act="sh-toggle" data-i="${i}">${s.enabled !== false ? '停用' : '启用'}</button>
        <button type="button" class="danger" data-act="sh-delete" data-i="${i}">删除</button>
      </div></td></tr>`).join('')
  }</tbody></table>`;
}

function fillShelfForm(s) {
  $('sh-name').value = s?.name || '';
  $('sh-channel').value = s?.channel || '';
  $('sh-region').value = s?.region || '';
  $('sh-genre').value = s?.genre || '';
  $('sh-year').value = s?.year || '';
  $('sh-sort').value = s?.sort || 'curated';
  $('sh-limit').value = s?.limit ?? 20;
}

/* 货架编辑浮窗 */
function openShelfDialog(index) {
  editingShelf = index;
  fillShelfForm(index >= 0 ? shelfConf[index] : null);
  $('shelf-dialog-title').textContent = index >= 0 ? `编辑货架「${shelfConf[index].name}」` : '新建货架';
  $('shelf-add').textContent = index >= 0 ? '更新该货架' : '保存到列表';
  $('shelf-error').hidden = true;
  $('shelf-dialog').showModal();
  setTimeout(() => $('sh-name').focus(), 50);
}

$('sh-new').addEventListener('click', () => openShelfDialog(-1));

// 点 × 或「取消」关闭；点遮罩关闭；点内容不关闭
$('shelf-dialog').addEventListener('click', e => {
  if (e.target.closest('[data-shelf-close]')) { $('shelf-dialog').close(); return; }
  if (e.target === $('shelf-dialog')) $('shelf-dialog').close();
});

$('shelf-form').addEventListener('submit', e => {
  e.preventDefault();
  $('shelf-error').hidden = true;
  const name = $('sh-name').value.trim();
  if (!name) return showErr('shelf-error', '请输入货架名称');
  const shelf = {
    id: editingShelf >= 0 ? shelfConf[editingShelf].id : undefined,
    name,
    channel: $('sh-channel').value,
    region: $('sh-region').value,
    genre: $('sh-genre').value,
    year: $('sh-year').value,
    sort: $('sh-sort').value,
    limit: Number($('sh-limit').value) || 20,
    enabled: editingShelf >= 0 ? shelfConf[editingShelf].enabled : true
  };
  if (editingShelf >= 0) shelfConf[editingShelf] = shelf; else shelfConf.push(shelf);
  editingShelf = -1;
  renderShelfConf();
  $('shelf-dialog').close();
  toast('已加入列表，点「保存并生效」后首页更新');
});

$('sh-save').addEventListener('click', async () => {
  const btn = $('sh-save');
  btn.disabled = true;
  try {
    const { ok, data } = await api('/api/admin/shelves/save', { shelves: shelfConf });
    if (ok) { shelfConf = data.shelves; editingShelf = -1; renderShelfConf(); toast('货架配置已保存，刷新首页即可看到'); }
    else toast(data.error || '保存失败');
  } catch { toast('网络错误，请重试'); }
  finally { btn.disabled = false; }
});

/* 货架拖拽排序（指针实时拖动，行随手指/鼠标即时换位） */
{
  const wrap = $('shelves-table-wrap');
  let dragTr = null, dragHandle = null;

  wrap.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.drag-handle');
    if (!handle) return;
    const tr = handle.closest('tr[data-shelf-index]');
    if (!tr) return;
    e.preventDefault(); // 防止选中文字
    dragTr = tr;
    dragHandle = handle;
    tr.classList.add('dragging');
    document.body.classList.add('shelf-dragging');
    try { handle.setPointerCapture(e.pointerId); } catch {}
  });

  wrap.addEventListener('pointermove', e => {
    if (!dragTr) return;
    const tbody = wrap.querySelector('tbody');
    if (!tbody) return;
    const rows = [...tbody.querySelectorAll('tr[data-shelf-index]')].filter(r => r !== dragTr);
    let placed = false;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) {
        if (row !== dragTr.nextSibling) tbody.insertBefore(dragTr, row);
        placed = true;
        break;
      }
    }
    if (!placed && tbody.lastElementChild !== dragTr) tbody.appendChild(dragTr);
  });

  const endDrag = e => {
    if (!dragTr) return;
    dragTr.classList.remove('dragging');
    document.body.classList.remove('shelf-dragging');
    try { dragHandle.releasePointerCapture(e.pointerId); } catch {}
    // 按 DOM 当前顺序重建数组
    const order = [...wrap.querySelectorAll('tr[data-shelf-index]')].map(r => Number(r.dataset.shelfIndex));
    const changed = order.some((v, i) => v !== i);
    shelfConf = order.map(i => shelfConf[i]);
    dragTr = null; dragHandle = null;
    if (changed) { renderShelfConf(); toast('顺序已调整，点「保存并生效」后首页更新'); }
  };
  wrap.addEventListener('pointerup', endDrag);
  wrap.addEventListener('pointercancel', endDrag);
}

/* ---------- 首页轮播配置 ---------- */

let heroConf = [];

async function initHeroTab() {
  const { ok, data } = await api('/api/hero');
  heroConf = ok && Array.isArray(data.ids) ? data.ids.slice() : [];
  await Promise.all(heroConf.map(async id=>{try{const r=await api('/api/movies/'+encodeURIComponent(id));if(r.ok)heroMovies.set(id,r.data.movie);}catch{}}));
  renderHeroConf();
}

function renderHeroConf() {
  $('hero-count').textContent = `共 ${heroConf.length} 部`;
  if (!heroConf.length) { $('hero-table-wrap').innerHTML = '<p class="users-empty">还没有配置轮播，首页将使用内置的精选片单。用上方搜索添加影片。</p>'; return; }
  $('hero-table-wrap').innerHTML = `<table class="users-table"><thead><tr><th></th><th>顺序</th><th>影片</th><th>操作</th></tr></thead><tbody>${
    heroConf.map((id, i) => {
      const m = heroMovies.get(id);
      if (!m) return '';
      return `<tr data-hero-index="${i}">
      <td class="drag-handle" title="按住拖拽调整顺序">≡</td>
      <td>${i + 1}</td>
      <td><strong>${escapeHTML(m.title)}</strong></td>
      <td><div class="row-actions">
        <button type="button" class="danger" data-act="hero-del" data-i="${i}">移除</button>
      </div></td></tr>`;
    }).join('')
  }</tbody></table>`;
}

/* 搜索添加影片：服务端索引搜索，取消旧请求，轮播缓存不依赖当前管理页。 */
const heroSearchWrap = document.querySelector('.hero-search');
let heroSearchTimer,heroSearchController;
$('hero-search').addEventListener('input', () => {
 clearTimeout(heroSearchTimer);heroSearchController?.abort();
 const q=$('hero-search').value.trim();const box=$('hero-search-results');box.hidden=true;
 if(!q){box.innerHTML='';return;}
 heroSearchTimer=setTimeout(async()=>{
  heroSearchController=new AbortController();
  try{
   const r=await fetch('/api/movies?'+new URLSearchParams({q,pagination:'cursor',pageSize:'24'}),{headers:authHeaders(),signal:heroSearchController.signal});
   const data=await r.json();if(!r.ok)throw new Error(data.error||'搜索失败');
   if(q!==$('hero-search').value.trim())return;
   const hits=data.items.filter(m=>!heroConf.includes(m.id)).slice(0,8);
   for(const m of hits)heroMovies.set(m.id,m);
   for(const id of heroMovies.keys())if(heroMovies.size>200&&!heroConf.includes(id))heroMovies.delete(id);
   box.innerHTML=hits.length?hits.map(m=>`<button type="button" class="hero-search-item" data-id="${escapeHTML(m.id)}"><strong>${escapeHTML(m.title)}</strong><small>${m.year||''} · ${escapeHTML(channelNames[m.channel]||'')}</small></button>`).join(''):'<p class="users-empty">没有匹配的影片</p>';
   box.hidden=false;
  }catch(error){if(error.name!=='AbortError'){box.innerHTML='<p class="users-empty">搜索失败，请重试</p>';box.hidden=false;}}
 },220);
});
$('hero-search-results').addEventListener('click', e => {
  const item = e.target.closest('.hero-search-item');
  if (!item) return;
  if (heroConf.length >= 12) { toast('轮播最多 12 部'); return; }
  heroConf.push(item.dataset.id);
  $('hero-search').value = '';
  $('hero-search-results').hidden = true;
  $('hero-search-results').innerHTML = '';
  renderHeroConf();
  toast('已加入列表，点「保存并生效」后首页更新');
  $('hero-search').focus();
});
document.addEventListener('click', e => {
  if (!e.composedPath().includes(heroSearchWrap)) { $('hero-search-results').hidden = true; }
});

/* 轮播拖拽排序（指针实时拖动） */
{
  const wrap = $('hero-table-wrap');
  let dragTr = null, dragHandle = null;
  wrap.addEventListener('pointerdown', e => {
    const handle = e.target.closest('.drag-handle');
    if (!handle) return;
    const tr = handle.closest('tr[data-hero-index]');
    if (!tr) return;
    e.preventDefault();
    dragTr = tr; dragHandle = handle;
    tr.classList.add('dragging');
    document.body.classList.add('shelf-dragging');
    try { handle.setPointerCapture(e.pointerId); } catch {}
  });
  wrap.addEventListener('pointermove', e => {
    if (!dragTr) return;
    const tbody = wrap.querySelector('tbody');
    if (!tbody) return;
    const rows = [...tbody.querySelectorAll('tr[data-hero-index]')].filter(r => r !== dragTr);
    let placed = false;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) {
        if (row !== dragTr.nextSibling) tbody.insertBefore(dragTr, row);
        placed = true; break;
      }
    }
    if (!placed && tbody.lastElementChild !== dragTr) tbody.appendChild(dragTr);
  });
  const endDrag = e => {
    if (!dragTr) return;
    dragTr.classList.remove('dragging');
    document.body.classList.remove('shelf-dragging');
    try { dragHandle.releasePointerCapture(e.pointerId); } catch {}
    const order = [...wrap.querySelectorAll('tr[data-hero-index]')].map(r => Number(r.dataset.heroIndex));
    const changed = order.some((v, i) => v !== i);
    heroConf = order.map(i => heroConf[i]);
    dragTr = null; dragHandle = null;
    if (changed) { renderHeroConf(); toast('顺序已调整，点「保存并生效」后首页更新'); }
  };
  wrap.addEventListener('pointerup', endDrag);
  wrap.addEventListener('pointercancel', endDrag);
}

$('hero-save').addEventListener('click', async () => {
  const btn = $('hero-save');
  btn.disabled = true;
  try {
    const { ok, data } = await api('/api/admin/hero/save', { ids: heroConf });
    if (ok) { heroConf = data.ids; renderHeroConf(); toast('轮播配置已保存，刷新首页即可看到'); }
    else toast(data.error || '保存失败');
  } catch { toast('网络错误，请重试'); }
  finally { btn.disabled = false; }
});

/* ---------- 用户管理 ---------- */

const fmtDate = ts => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);

async function loadUsers() {
  const version=++userLoadVersion;
  const { ok, data } = await api('/api/admin/users?'+new URLSearchParams({page:String(usersPage),pageSize:'50',q:$('users-query').value.trim()}));
  if(version!==userLoadVersion)return;
  if (!ok) { $('users-table-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`; return; }
  usersPages=data.pages;
  if(usersPage>usersPages){usersPage=usersPages;return loadUsers();}
  $('users-page-label').textContent=`第 ${usersPage} / ${usersPages} 页 · 共 ${data.total} 人`;
  $('users-prev').disabled=usersPage<=1;$('users-next').disabled=usersPage>=usersPages;
  const users = data.users || [];
  $('users-table-wrap').innerHTML = `<table class="users-table"><thead><tr><th>用户名</th><th>角色</th><th>注册时间</th><th>操作</th></tr></thead><tbody>${
    users.map(u => `<tr><td>${escapeHTML(u.username)}${u.builtin ? ' <span class="role-badge">内置</span>' : ''}${u.id === data.me.id ? ' <span class="role-badge">我</span>' : ''}</td><td><span class="role-badge ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '管理员' : '普通用户'}</span></td><td>${fmtDate(u.createdAt)}</td><td><div class="row-actions">
      <button type="button" data-act="u-reset" data-id="${u.id}" data-name="${escapeHTML(u.username)}">重置密码</button>
      ${u.builtin ? '' : `<button type="button" data-act="u-role" data-id="${u.id}" data-role="${u.role === 'admin' ? 'user' : 'admin'}" ${u.id === data.me.id ? 'disabled title="不能更改自己的角色"' : ''}>${u.role === 'admin' ? '设为普通用户' : '设为管理员'}</button>`}
      <button type="button" class="danger" data-act="u-delete" data-id="${u.id}" data-name="${escapeHTML(u.username)}" ${u.builtin || u.id === data.me.id ? 'disabled' : ''}>删除</button>
    </div></td></tr>`).join('')
  }</tbody></table>`;
}

$('btn-new-user').addEventListener('click', () => {
  $('create-form').reset();
  $('create-error').hidden = true;
  $('user-dialog').showModal();
  setTimeout(() => $('new-username').focus(), 50);
});

$('user-dialog').addEventListener('click', e => {
  if (e.target.closest('[data-user-close]')) { $('user-dialog').close(); return; }
  if (e.target === $('user-dialog')) $('user-dialog').close();
});

$('create-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('create-error').hidden = true;
  const username = $('new-username').value.trim();
  const { ok, data } = await api('/api/admin/users', { username, password: $('new-password').value, role: $('new-role').value });
  if (ok) { toast(`已创建用户「${username}」`); $('user-dialog').close(); loadUsers(); }
  else showErr('create-error', data.error || '创建失败');
});

/* ---------- 统一操作分发 ---------- */

document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]');
  if (!btn || btn.disabled) return;
  const { act, id, name } = btn.dataset;

  if (act === 'mv-edit') {
    const m = movies.find(m => m.id === id);
    if (m) openEditor(m);
  } else if (act === 'mv-up' || act === 'mv-down') {
    const { ok, data } = await api('/api/admin/movies/move', { id, direction: act === 'mv-up' ? 'up' : 'down' });
    if (ok) loadMovies(); else toast(data.error || '操作失败');
  } else if (act === 'mv-delete') {
    if (!confirm(`确认删除影片《${name}》？此操作不可恢复。`)) return;
    const { ok, data } = await api('/api/admin/movies/delete', { id });
    if (ok) { toast('影片已删除'); loadMovies(); } else toast(data.error || '操作失败');
  } else   if (act === 'sh-edit') {
    openShelfDialog(Number(btn.dataset.i));
  } else if (act === 'hero-del') {
    heroConf.splice(Number(btn.dataset.i), 1);
    renderHeroConf();
  } else if (act === 'sh-toggle') {
    const i = Number(btn.dataset.i);
    shelfConf[i].enabled = shelfConf[i].enabled === false;
    renderShelfConf();
  } else if (act === 'sh-delete') {
    shelfConf.splice(Number(btn.dataset.i), 1);
    renderShelfConf();
  } else if (act === 'u-reset') {
    const newPassword = prompt(`为「${name}」设置新密码（至少 12 位）：`);
    if (newPassword === null) return;
    if (newPassword.length < 12) { toast('密码至少 12 位'); return; }
    const { ok, data } = await api('/api/admin/users/reset-password', { id, newPassword });
    toast(ok ? `已重置「${name}」的密码` : data.error || '操作失败');
  } else if (act === 'u-role') {
    const to = btn.dataset.role;
    if (!confirm(`确认将该用户角色改为「${to === 'admin' ? '管理员' : '普通用户'}」？`)) return;
    const { ok, data } = await api('/api/admin/users/set-role', { id, role: to });
    if (ok) loadUsers(); else toast(data.error || '操作失败');
  } else if (act === 'u-delete') {
    if (!confirm(`确认删除用户「${name}」？此操作不可恢复。`)) return;
    const { ok, data } = await api('/api/admin/users/delete', { id });
    if (ok) { toast('已删除'); loadUsers(); } else toast(data.error || '操作失败');
  }
});

/* 管理列表固定50条，翻页不在浏览器累积记录。 */
$('movies-prev').addEventListener('click',()=>{if(moviesPage>1){moviesPage--;loadMovies().catch(e=>toast(e.message))}});
$('movies-next').addEventListener('click',()=>{if(moviesPage<moviesPages){moviesPage++;loadMovies().catch(e=>toast(e.message))}});
$('users-prev').addEventListener('click',()=>{if(usersPage>1){usersPage--;loadUsers().catch(e=>toast(e.message))}});
$('users-next').addEventListener('click',()=>{if(usersPage<usersPages){usersPage++;loadUsers().catch(e=>toast(e.message))}});
let movieQueryTimer,userQueryTimer;
$('movies-query').addEventListener('input',()=>{clearTimeout(movieQueryTimer);movieQueryTimer=setTimeout(()=>{moviesPage=1;loadMovies().catch(e=>toast(e.message))},220)});
$('users-query').addEventListener('input',()=>{clearTimeout(userQueryTimer);userQueryTimer=setTimeout(()=>{usersPage=1;loadUsers().catch(e=>toast(e.message))},220)});
