const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3000); }
function showErr(id, msg) { const el = $(id); el.textContent = msg; el.hidden = false; }

const TOKEN_KEY = 'yingji.token';
try{localStorage.removeItem(TOKEN_KEY);}catch{}
function authHeaders(extra={}){return {...extra};}
async function api(url, body) {
  const r = await apiFetch(url, { method: body === undefined ? 'GET' : 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}
async function apiDelete(url) {
  const r = await apiFetch(url, { method: 'DELETE', headers: authHeaders() });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}
async function uploadImage(file) {
  const buf = await file.arrayBuffer();
  const r = await apiFetch('/api/admin/upload', { method: 'POST', headers: authHeaders({ 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': file.name }), body: buf });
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
  await Promise.all([loadMovies(), loadUsers(), loadComicSourcesAdmin(), loadNovelSourcesAdmin()]);
  document.querySelector(`#admin-tabs button[data-tab="${['movies','comic-sources','novel-sources','users'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'movies'}"]`)?.click();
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
/* 作品管理只维护影视（电影/剧集/动漫）；漫画、小说不在后台作品管理中列出。 */
const ADMIN_CHANNELS = 'movie,tv,anime';
let movies = [], moviesPage = 1, moviesPages = 1, movieLoadVersion = 0;
let usersPage = 1, usersPages = 1, userLoadVersion = 0;
let comicSourceList = [];
let comicSourceSelected = new Set(), comicSourceMutating = false;
const comicSourceTests = new Set();

/* ---------- 源驱动漫画源（本地 JSON，不写数据库） ---------- */

async function loadComicSourcesAdmin() {
  const { ok, data } = await api('/api/admin/comic/sources');
  if (!ok) { $('comic-sources-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`; return; }
  comicSourceList = data.items || [];
  comicSourceSelected = new Set([...comicSourceSelected].filter(id => comicSourceList.some(source => source.id === id)));
  renderComicSources();
}

function updateComicSourceSelection() {
  const ids = comicSourceList.map(source => source.id), count = ids.filter(id => comicSourceSelected.has(id)).length;
  const locked = comicSourceMutating || comicCheckApplying;
  $('comic-sources-all').checked = !!ids.length && count === ids.length;
  $('comic-sources-all').indeterminate = count > 0 && count < ids.length;
  $('comic-sources-all').disabled = locked || !ids.length;
  $('btn-comic-sources-invert').disabled = locked || !ids.length;
  $('comic-sources-selected').textContent = `已选 ${count} / ${ids.length}`;
  $('btn-comic-sources-enable').disabled = locked || !comicSourceList.some(source => comicSourceSelected.has(source.id) && source.enabled === false);
  $('btn-comic-sources-disable').disabled = locked || !comicSourceList.some(source => comicSourceSelected.has(source.id) && source.enabled !== false);
  document.querySelectorAll('[data-comic-source-select]').forEach(input => { input.checked = comicSourceSelected.has(input.dataset.id); input.disabled = locked; });
}

function invalidateComicCheckReport() {
  comicCheckRevision++;
  clearTimeout(comicCheckTimer);
  comicCheckTimer = null;
  comicCheckReport = null;
  comicCheckSelected.clear();
  comicCheckBusy = false;
  $('btn-comic-check-results').hidden = true;
  $('btn-check-comic-sources').disabled = false;
  $('btn-check-comic-sources').textContent = '一键测试全部源';
  $('comic-check-progress').textContent = '源配置已更新，请重新测试获取最新结果。';
  if ($('comic-check-dialog').open) $('comic-check-dialog').close();
}

async function setSelectedComicSourcesEnabled(enabled, ids = [...comicSourceSelected]) {
  if (comicSourceMutating || comicCheckApplying || !ids.length) return;
  comicSourceMutating = true;
  $('comic-source-bulk-error').hidden = true;
  renderComicSources();
  try {
    const { ok, data } = await api('/api/admin/comic/sources/enabled', { ids, enabled });
    if (!ok) throw new Error(data.error || '批量操作失败');
    comicSourceList = data.items || [];
    invalidateComicCheckReport();
    toast(enabled ? '所选漫画源已启用' : '所选漫画源已关闭');
  } catch (error) { showErr('comic-source-bulk-error', error.message || '网络错误，请重试'); }
  finally { comicSourceMutating = false; renderComicSources(); }
}

$('comic-sources-all').addEventListener('change', event => {
  if (comicSourceMutating || comicCheckApplying) return;
  comicSourceSelected = new Set(event.target.checked ? comicSourceList.map(source => source.id) : []);
  updateComicSourceSelection();
});
$('btn-comic-sources-invert').addEventListener('click', () => {
  if (comicSourceMutating || comicCheckApplying) return;
  comicSourceSelected = new Set(comicSourceList.filter(source => !comicSourceSelected.has(source.id)).map(source => source.id));
  updateComicSourceSelection();
});
$('comic-sources-wrap').addEventListener('change', event => {
  const input = event.target.closest('[data-comic-source-select]');
  if (!input || comicSourceMutating || comicCheckApplying) return;
  if (input.checked) comicSourceSelected.add(input.dataset.id); else comicSourceSelected.delete(input.dataset.id);
  updateComicSourceSelection();
});
$('btn-comic-sources-enable').addEventListener('click', () => setSelectedComicSourcesEnabled(true));
$('btn-comic-sources-disable').addEventListener('click', () => setSelectedComicSourcesEnabled(false));

function renderComicSources() {
  updateComicSourceSelection();
  if (!comicSourceList.length) {
    $('comic-sources-wrap').innerHTML = '<p class="users-empty">还没有导入漫画源。点右上角「+ 导入漫画源」，粘贴 VeneraNext 兼容的 .js 脚本或地址。</p>';
    return;
  }
  const locked = comicSourceMutating || comicCheckApplying;
  $('comic-sources-wrap').innerHTML = `<table class="users-table"><thead><tr><th class="comic-source-check-cell">选择</th><th>名称</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>${
    comicSourceList.map(source => `<tr>
      <td class="comic-source-check-cell"><input type="checkbox" data-comic-source-select data-id="${escapeHTML(source.id)}" aria-label="选择 ${escapeHTML(source.name)}" ${comicSourceSelected.has(source.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}></td>
      <td><strong>${escapeHTML(source.name)}</strong><small>${escapeHTML(source.key || '')}</small></td>
      <td>${escapeHTML(source.version || '—')}</td>
      <td><span class="role-badge ${source.enabled ? 'admin' : ''}">${source.enabled ? '启用' : '停用'}</span></td>
      <td><div class="row-actions">
        <button type="button" data-act="cs-test" data-id="${escapeHTML(source.id)}" ${locked || comicSourceTests.has(source.id) ? 'disabled' : ''}>${comicSourceTests.has(source.id) ? '测试中…' : '测试'}</button>
        <button type="button" data-act="cs-toggle" data-id="${escapeHTML(source.id)}" ${locked ? 'disabled' : ''}>${source.enabled ? '停用' : '启用'}</button>
        <button type="button" class="danger" data-act="cs-delete" data-id="${escapeHTML(source.id)}" data-name="${escapeHTML(source.name)}" ${locked ? 'disabled' : ''}>删除</button>
      </div></td></tr>`).join('')
  }</tbody></table>`;
}

/* ---------- 小说源（Legado JSON，写入数据库） ---------- */

let novelSourceList = [], novelSourceMutating = false, novelSourceFileLoading = false, novelSourceFileVersion = 0;
const novelSourceTesting = new Set();
const novelSourceFileLimit = 2 * 1024 * 1024;
const novelSourceImportError = source => source.config?.importError || source.importError || '';

async function loadNovelSourcesAdmin() {
  const { ok, data } = await api('/api/admin/reading/sources');
  if (!ok) {
    $('novel-sources-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`;
    return;
  }
  novelSourceList = (data.items || []).filter(item => item.kind === 'novel');
  renderNovelSources();
}

function renderNovelSources() {
  const wrap = $('novel-sources-wrap');
  if (!wrap) return;
  if (!novelSourceList.length) {
    wrap.innerHTML = '<p class="users-empty">还没有导入小说源。点右上角「+ 导入小说源」，粘贴阅读 3.0 / Legado 书源 JSON。</p>';
    return;
  }
  wrap.innerHTML = `<table class="users-table"><thead><tr><th>名称</th><th>引擎</th><th>状态</th><th>操作</th></tr></thead><tbody>${
    novelSourceList.map(source => `<tr>
      <td><strong>${escapeHTML(source.name)}</strong><small>${escapeHTML(source.config?.rule?.bookSourceUrl || '')}</small>${novelSourceImportError(source) ? `<p class="form-error">未通过导入校验：${escapeHTML(novelSourceImportError(source))}。需修正规则后重新导入，不能直接启用。</p>` : source.config?.lastProbe ? `<small>${source.config.lastProbe.ok ? '已验证搜索、目录和正文' : '联网验证未通过：' + escapeHTML(source.config.lastProbe.error || '来源暂不可用')}</small>` : ''}${(source.config?.warnings || []).map(warning => `<small>${escapeHTML(warning)}</small>`).join('')}</td>
      <td>${escapeHTML(source.engine)}</td>
      <td><span class="role-badge ${source.enabled && !novelSourceImportError(source) ? 'admin' : ''}">${novelSourceImportError(source) ? '停用（规则不受支持）' : source.enabled ? '启用' : '停用'}</span></td>
      <td><div class="row-actions">
        <button type="button" data-act="ns-test" data-id="${escapeHTML(source.id)}" ${novelSourceMutating || novelSourceTesting.has(source.id) ? 'disabled' : ''}>${novelSourceTesting.has(source.id) ? '校验中…' : '校验规则'}</button>
        <button type="button" data-act="ns-toggle" data-id="${escapeHTML(source.id)}" ${novelSourceMutating || novelSourceImportError(source) ? 'disabled' : ''}>${novelSourceImportError(source) ? '需重新导入' : source.enabled ? '停用' : '启用'}</button>
        <button type="button" class="danger" data-act="ns-delete" data-id="${escapeHTML(source.id)}" data-name="${escapeHTML(source.name)}" ${novelSourceMutating ? 'disabled' : ''}>删除</button>
      </div></td></tr>`).join('')
  }</tbody></table>`;
}

function openNovelSourceDialog() {
  $('novel-source-form').reset();
  novelSourceFileVersion++;
  novelSourceFileLoading = false;
  $('novel-source-save').disabled = false;
  $('novel-source-form-error').hidden = true;
  $('novel-source-import-summary').hidden = true;
  $('novel-source-import-summary').innerHTML = '';
  $('novel-source-dialog').showModal();
}

function renderNovelSourceImportSummary(data, sources, errors) {
  const disabledSources = sources.filter(source => source.enabled === false || novelSourceImportError(source));
  const disabled = data.disabled ?? disabledSources.length;
  const imported = data.imported ?? sources.length;
  const total = data.total ?? sources.length + errors.length;
  const failed = errors.filter(item => !item.disabled && !item.skipped).length;
  const details = [
    ...errors.filter(item => !item.disabled).map(item => `<li>第 ${escapeHTML(Number.isInteger(item.index) ? item.index + 1 : '?')} 项「${escapeHTML(item.name || '未命名书源')}」${item.skipped ? '保留原配置' : '导入失败'}：${escapeHTML(item.error || '未知错误')}</li>`),
    ...disabledSources.map(source => `<li>「${escapeHTML(source.name || '未命名书源')}」已保存但停用：${escapeHTML(novelSourceImportError(source) || '接口返回停用状态，尚未验证可读；请检查规则与来源状态。')}</li>`),
  ];
  const summary = $('novel-source-import-summary');
  summary.innerHTML = `<p>共 ${escapeHTML(total)} 项，已导入 ${escapeHTML(imported)} 项，停用 ${escapeHTML(disabled)} 项，失败 ${escapeHTML(failed)} 项。导入与规则校验不代表已联网验证可读。</p>${details.length ? `<ul>${details.join('')}</ul>` : ''}`;
  summary.hidden = false;
  return errors.length > 0 || disabled > 0 || disabledSources.length > 0;
}

async function testNovelSource(source) {
  if (novelSourceTesting.has(source.id)) return;
  novelSourceTesting.add(source.id);
  renderNovelSources();
  try {
    const { ok, data } = await api(`/api/admin/reading/sources/${encodeURIComponent(source.id)}/test`, {});
    if (!ok) toast(data.error || '校验失败');
    else if (data.validationOnly) toast(`「${source.name}」规则校验通过（未联网测试）`);
    else {
      const count = Number(data.searchCount) || 0;
      const seconds = Number.isFinite(data.elapsedMs) ? (data.elapsedMs / 1000).toFixed(1) + ' 秒' : '';
      const sample = Array.isArray(data.sampleTitles) && data.sampleTitles.length ? `（如 ${data.sampleTitles.slice(0, 2).join('、')}）` : '';
      toast(`「${source.name}」可用：搜索到 ${count} 部${sample}${seconds ? ' · ' + seconds : ''}`);
    }
  } catch (error) {
    toast(error.message || '校验失败');
  } finally {
    novelSourceTesting.delete(source.id);
    renderNovelSources();
  }
}

async function toggleNovelSource(source) {
  if (novelSourceMutating) return;
  if (novelSourceImportError(source)) { toast('该书源未通过导入校验，请修正规则后重新导入'); return; }
  novelSourceMutating = true;
  renderNovelSources();
  try {
    const { ok, data } = await api(`/api/admin/reading/sources/${encodeURIComponent(source.id)}/enabled`, { enabled: !source.enabled });
    if (!ok) toast(data.error || '操作失败');
    else { toast(source.enabled ? '已停用' : '已启用'); await loadNovelSourcesAdmin(); }
  } finally {
    novelSourceMutating = false;
    renderNovelSources();
  }
}

async function deleteNovelSource(source) {
  if (novelSourceMutating) return;
  if (!confirm(`确认删除小说源「${source.name}」？已保存的该来源阅读记录会一并移除。`)) return;
  novelSourceMutating = true;
  renderNovelSources();
  try {
    const { ok, data } = await apiDelete(`/api/admin/reading/sources/${encodeURIComponent(source.id)}`);
    if (!ok) toast(data.error || '删除失败');
    else { toast('小说源已删除'); await loadNovelSourcesAdmin(); }
  } finally {
    novelSourceMutating = false;
    renderNovelSources();
  }
}

$('btn-new-novel-source').addEventListener('click', openNovelSourceDialog);
$('btn-novel-sources-refresh').addEventListener('click', () => loadNovelSourcesAdmin().catch(error => toast(error.message)));
$('novel-source-dialog').addEventListener('click', event => {
  if (event.target.closest('[data-novel-source-close]')) { $('novel-source-dialog').close(); return; }
  if (event.target === $('novel-source-dialog')) $('novel-source-dialog').close();
});
$('ns-file').addEventListener('change', async event => {
  const version = ++novelSourceFileVersion;
  novelSourceFileLoading = false;
  const file = event.target.files?.[0];
  if (!file) return;
  $('ns-json').value = '';
  if (file.size > novelSourceFileLimit) {
    event.target.value = '';
    showErr('novel-source-form-error', '文件超过 2 MiB，请拆分书源合集后重试');
    return;
  }
  novelSourceFileLoading = true;
  try {
    const text = await file.text();
    if (version !== novelSourceFileVersion) return;
    $('ns-json').value = text;
    $('novel-source-form-error').hidden = true;
  } catch {
    if (version === novelSourceFileVersion) showErr('novel-source-form-error', '读取文件失败，请直接粘贴书源 JSON');
  } finally {
    if (version === novelSourceFileVersion) novelSourceFileLoading = false;
  }
});
$('novel-source-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('novel-source-save');
  if (button.disabled) return;
  $('novel-source-form-error').hidden = true;
  if (novelSourceFileLoading) { showErr('novel-source-form-error', '文件读取中，请稍候再导入'); return; }
  const text = $('ns-json').value.trim(), url = $('ns-url').value.trim();
  if (!text && !url) { showErr('novel-source-form-error', '请粘贴书源 JSON、选择文件或填写 JSON 地址'); return; }
  if (text && url) { showErr('novel-source-form-error', 'JSON 地址与粘贴 / 文件内容请二选一，清空另一项后再导入'); return; }
  if (url) {
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    } catch { showErr('novel-source-form-error', '请输入有效的 HTTP / HTTPS 书源 JSON 地址'); return; }
  }
  button.disabled = true;
  $('novel-source-import-summary').hidden = true;
  try {
    const { ok, data } = await api('/api/admin/reading/sources', url ? { legadoUrl: url } : { legado: text });
    const sources = Array.isArray(data.sources) ? data.sources : data.source ? [data.source] : [];
    const errors = Array.isArray(data.errors) ? data.errors : [];
    if (!ok && !sources.length && !errors.length) { showErr('novel-source-form-error', data.error || '导入失败'); return; }
    const needsReview = renderNovelSourceImportSummary(data, sources, errors);
    if (!ok) showErr('novel-source-form-error', data.error || '部分书源导入失败，请查看逐项结果');
    await loadNovelSourcesAdmin();
    if (ok && !needsReview) {
      toast(data.source && !Array.isArray(data.sources) ? `已导入「${data.source.name}」（1 个书源，未验证可读）` : `已导入 ${data.imported ?? sources.length} 个书源（未验证可读）`);
      $('novel-source-dialog').close();
    }
  } catch (error) {
    showErr('novel-source-form-error', error.message || '导入失败');
  } finally { button.disabled = false; }
});

/* 批量检测只读；所有配置操作必须由用户明确点击触发。 */
let comicCheckReport = null, comicCheckTimer = null, comicCheckBusy = false, comicCheckApplying = false;
let comicCheckSelected = new Set(), comicCheckRevision = 0;

function comicCheckCurrentResults() {
  return (comicCheckReport?.results || []).filter(source => comicSourceList.some(item => item.id === source.id));
}

function updateComicCheckSelection() {
  const results = comicCheckCurrentResults(), count = results.filter(source => comicCheckSelected.has(source.id)).length;
  const locked = comicCheckApplying || comicSourceMutating || !!comicCheckReport?.pending;
  $('comic-check-all').checked = !!results.length && count === results.length;
  $('comic-check-all').indeterminate = count > 0 && count < results.length;
  $('comic-check-all').disabled = locked || !results.length;
  $('btn-comic-check-invert').disabled = locked || !results.length;
  $('comic-check-selected').textContent = `已选 ${count} / ${results.length}`;
  for (const [id, enabled] of [['btn-comic-check-enable-selected', true], ['btn-comic-check-disable-selected', false]]) {
    $(id).disabled = locked || !results.some(source => comicCheckSelected.has(source.id) && comicSourceList.some(item => item.id === source.id && (item.enabled !== false) !== enabled));
  }
  $('btn-comic-check-enable').disabled = locked || !results.some(source => source.ok && comicSourceList.some(item => item.id === source.id && item.enabled === false));
  document.querySelectorAll('[data-comic-check-select]').forEach(input => { input.checked = comicCheckSelected.has(input.dataset.id); input.disabled = locked; });
}

function renderComicCheckResults() {
  const results = comicCheckCurrentResults();
  comicCheckSelected = new Set([...comicCheckSelected].filter(id => results.some(source => source.id === id)));
  $('comic-check-results').innerHTML = results.length ? `<ul class="comic-check-list comic-check-result-list">${results.map(source => {
    const enabled = comicSourceList.find(item => item.id === source.id)?.enabled !== false;
    return `<li><div class="comic-check-result-head"><label class="comic-source-select"><input type="checkbox" data-comic-check-select data-id="${escapeHTML(source.id)}" aria-label="选择 ${escapeHTML(source.name)}" ${comicCheckSelected.has(source.id) ? 'checked' : ''} ${comicCheckApplying ? 'disabled' : ''}><strong>${escapeHTML(source.name)}</strong></label><span class="role-badge">${source.ok ? source.partial ? '部分可用' : '可用' : '不可用'} · ${enabled ? '已启用' : '已关闭'}</span><div class="row-actions"><button type="button" data-comic-check-toggle data-id="${escapeHTML(source.id)}" data-enabled="${!enabled}" ${comicCheckApplying ? 'disabled' : ''}>${enabled ? '关闭' : '启用'}</button></div></div><small>源 key：${escapeHTML(source.key || '—')}${Number.isFinite(source.elapsedMs) ? ` · ${(source.elapsedMs / 1000).toFixed(1)} 秒` : ''}</small><p>${escapeHTML(source.reason || '检测完成')}</p></li>`;
  }).join('')}</ul>` : '<p class="comic-check-empty">暂无测试结果。</p>';
  updateComicCheckSelection();
}

function comicCheckDisableCandidates() {
  return (comicCheckReport?.unavailable || []).filter(source => comicSourceList.some(item => item.id === source.id && item.enabled !== false));
}

function renderComicCheckReport() {
  const report = comicCheckReport;
  if (!report) return;
  renderComicCheckResults();
  const unavailable = report.unavailable || [], duplicates = report.duplicates || [];
  $('comic-check-summary').textContent = report.total === 0 ? '暂无漫画源可检测，请先导入漫画源。' : `已完成 ${report.completed} / ${report.total}：${unavailable.length} 个不可用，${duplicates.length} 组重复。`;
  $('comic-check-unavailable').innerHTML = unavailable.length ? `<ul class="comic-check-list">${unavailable.map(source => `<li><strong>${escapeHTML(source.name)}</strong><small>源 key：${escapeHTML(source.key || '—')}</small><p>${escapeHTML(source.reason || '检测失败')}</p></li>`).join('')}</ul>` : '<p class="comic-check-empty">没有检测到不可用的源。</p>';
  const sourceLabel = source => `<strong>${escapeHTML(source.name)}</strong><small>源 key：${escapeHTML(source.key || '—')}</small>`;
  $('comic-check-duplicates').innerHTML = duplicates.length ? `<ul class="comic-check-list">${duplicates.map(group => `<li><p class="comic-check-keep">保留：${sourceLabel(group.keep)}</p><p>将去掉：</p><ul>${group.remove.map(source => `<li>${sourceLabel(source)}</li>`).join('')}</ul><p>${escapeHTML(group.reason || '相同的源配置')}</p></li>`).join('')}</ul>` : '<p class="comic-check-empty">没有检测到重复的源。</p>';
  const disabled = !!report.applied?.disabled, deduplicated = !!report.applied?.deduplicated;
  $('btn-comic-check-disable').disabled = comicCheckApplying || report.pending || disabled || !comicCheckDisableCandidates().length;
  $('btn-comic-check-remove').disabled = comicCheckApplying || report.pending || deduplicated || !duplicates.some(group => group.remove.length);
  $('comic-check-disable-status').textContent = disabled ? '已不启用不可用的源。' : unavailable.length && !comicCheckDisableCandidates().length ? '不可用的源均已停用或移除。' : '只停用失败且当前启用的源。';
  $('comic-check-remove-status').textContent = deduplicated ? '已去掉重复源，保留项不变。' : '只移除重复配置，不删除作品或阅读记录。';
}

function openComicCheckResults() {
  if (!comicCheckReport || comicCheckReport.pending) return;
  renderComicCheckReport();
  if (!$('comic-check-dialog').open) $('comic-check-dialog').showModal();
}

function updateComicCheckProgress() {
  const report = comicCheckReport;
  $('comic-check-progress').textContent = report.pending ? `正在测试全部源（包含已停用）：${report.completed} / ${report.total}${report.concurrency ? ` · ${report.concurrency} 路工作线程并行` : ''}，配置尚未改变。` : report.total === 0 ? '暂无漫画源可检测，请先导入漫画源。' : `检测完成：${report.completed} / ${report.total}。请在结果弹窗中选择是否处理。`;
  if (!report.pending) {
    comicCheckBusy = false;
    $('btn-check-comic-sources').disabled = false;
    $('btn-check-comic-sources').textContent = '一键测试全部源';
    $('btn-comic-check-results').hidden = false;
    openComicCheckResults();
  }
}

function comicCheckFailed(error) {
  clearTimeout(comicCheckTimer);
  comicCheckTimer = null;
  comicCheckBusy = false;
  $('btn-check-comic-sources').disabled = false;
  $('btn-check-comic-sources').textContent = '重试检测';
  $('comic-check-progress').textContent = `检测中断：${error.message || '网络错误'}。点击“重试检测”可继续；没有修改源配置。`;
}

async function pollComicSourceCheck() {
  comicCheckTimer = null;
  try {
    const id = comicCheckReport.id;
    const { ok, data } = await api(`/api/admin/comic/sources/check/${encodeURIComponent(id)}`);
    if (comicCheckReport?.id !== id) return;
    if (!ok) throw new Error(data.error || '获取检测进度失败');
    comicCheckReport = data;
    updateComicCheckProgress();
    if (data.pending) comicCheckTimer = setTimeout(pollComicSourceCheck, 800);
  } catch (error) { if (comicCheckReport?.pending) comicCheckFailed(error); }
}

async function startComicSourceCheck() {
  if (comicCheckBusy || comicCheckApplying || comicSourceMutating) return;
  comicCheckBusy = true;
  clearTimeout(comicCheckTimer);
  $('btn-check-comic-sources').disabled = true;
  $('btn-check-comic-sources').textContent = '检测中…';
  $('comic-check-error').hidden = true;
  if (comicCheckReport?.pending) { await pollComicSourceCheck(); return; }
  $('btn-comic-check-results').hidden = true;
  $('comic-check-progress').textContent = '正在启动全部源检测（包含已停用），不会自动修改配置…';
  const revision = comicCheckRevision;
  try {
    const { ok, data } = await api('/api/admin/comic/sources/check', {});
    if (revision !== comicCheckRevision) return;
    if (!ok) throw new Error(data.error || '启动检测失败');
    comicCheckReport = data;
    comicCheckSelected.clear();
    updateComicCheckProgress();
    if (data.pending) comicCheckTimer = setTimeout(pollComicSourceCheck, 800);
  } catch (error) { if (revision === comicCheckRevision) comicCheckFailed(error); }
}

async function applyComicSourceCheck(action, ids) {
  const report = comicCheckReport;
  if (!report || report.pending || comicCheckApplying || comicCheckBusy || comicSourceMutating) return;
  if (action === 'disable-unavailable') {
    if (report.applied?.disabled || !comicCheckDisableCandidates().length) return;
  } else if (action === 'remove-duplicates') {
    if (report.applied?.deduplicated || !(report.duplicates || []).some(group => group.remove.length)) return;
    if (!confirm('确认去掉结果中列出的重复源配置？每组保留标注的源，不删除作品或阅读记录。')) return;
  } else if (action === 'enable-available') {
    if (!comicCheckCurrentResults().some(source => source.ok && comicSourceList.some(item => item.id === source.id && item.enabled === false))) return;
  } else if (action === 'enable-selected' || action === 'disable-selected') {
    ids = ids || [...comicCheckSelected];
    const allowed = new Set(comicCheckCurrentResults().map(source => source.id));
    if (!ids.length || ids.some(id => !allowed.has(id))) return;
    const enabled = action === 'enable-selected';
    if (!comicSourceList.some(source => ids.includes(source.id) && (source.enabled !== false) !== enabled)) return;
  } else return;
  comicCheckApplying = true;
  renderComicSources();
  $('btn-check-comic-sources').disabled = true;
  $('comic-check-error').hidden = true;
  renderComicCheckReport();
  try {
    const { ok, data } = await api(`/api/admin/comic/sources/check/${encodeURIComponent(report.id)}/apply`, { action, ...(ids ? { ids } : {}) });
    if (!ok) throw new Error(data.error || '操作失败，请重试');
    comicSourceList = data.items;
    comicSourceSelected = new Set([...comicSourceSelected].filter(id => comicSourceList.some(source => source.id === id)));
    comicCheckReport = data.report;
    renderComicSources();
    toast(({ 'disable-unavailable': '已关闭不可用源', 'remove-duplicates': '已去掉重复源', 'enable-available': '已启用可用源', 'enable-selected': '已启用所选源', 'disable-selected': '已关闭所选源' })[action]);
  } catch (error) { showErr('comic-check-error', error.message || '网络错误，请重试'); }
  finally {
    comicCheckApplying = false;
    $('btn-check-comic-sources').disabled = false;
    renderComicSources();
    renderComicCheckReport();
  }
}

$('btn-check-comic-sources').addEventListener('click', startComicSourceCheck);
$('btn-comic-check-results').addEventListener('click', openComicCheckResults);
$('btn-comic-check-disable').addEventListener('click', () => applyComicSourceCheck('disable-unavailable'));
$('btn-comic-check-remove').addEventListener('click', () => applyComicSourceCheck('remove-duplicates'));
$('btn-comic-check-enable').addEventListener('click', () => applyComicSourceCheck('enable-available'));
$('btn-comic-check-enable-selected').addEventListener('click', () => applyComicSourceCheck('enable-selected'));
$('btn-comic-check-disable-selected').addEventListener('click', () => applyComicSourceCheck('disable-selected'));
$('comic-check-all').addEventListener('change', event => {
  if (comicCheckApplying) return;
  comicCheckSelected = new Set(event.target.checked ? comicCheckCurrentResults().map(source => source.id) : []);
  updateComicCheckSelection();
});
$('btn-comic-check-invert').addEventListener('click', () => {
  if (comicCheckApplying) return;
  comicCheckSelected = new Set(comicCheckCurrentResults().filter(source => !comicCheckSelected.has(source.id)).map(source => source.id));
  updateComicCheckSelection();
});
$('comic-check-results').addEventListener('change', event => {
  const input = event.target.closest('[data-comic-check-select]');
  if (!input || comicCheckApplying) return;
  if (input.checked) comicCheckSelected.add(input.dataset.id); else comicCheckSelected.delete(input.dataset.id);
  updateComicCheckSelection();
});
$('comic-check-results').addEventListener('click', event => {
  const button = event.target.closest('[data-comic-check-toggle]');
  if (!button || button.disabled) return;
  return applyComicSourceCheck(button.dataset.enabled === 'true' ? 'enable-selected' : 'disable-selected', [button.dataset.id]);
});
$('comic-check-dialog').addEventListener('click', event => {
  if (event.target === $('comic-check-dialog') || event.target.closest('[data-comic-check-close]')) $('comic-check-dialog').close();
});
window.addEventListener('pagehide', () => { clearTimeout(comicCheckTimer); comicCheckTimer = null; });

function openComicSourceDialog() {
  $('comic-source-form').reset();
  $('comic-source-error').hidden = true;
  $('comic-source-dialog').showModal();
}

$('btn-new-comic-source').addEventListener('click', openComicSourceDialog);
$('btn-import-comic-repo').addEventListener('click', () => { $('comic-repo-form').reset(); $('comic-repo-error').hidden = true; $('comic-repo-dialog').showModal(); });
$('comic-repo-dialog').addEventListener('click', event => {
  if (event.target.closest('[data-comic-repo-close]')) { $('comic-repo-dialog').close(); return; }
  if (event.target === $('comic-repo-dialog')) $('comic-repo-dialog').close();
});
$('comic-repo-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('comic-repo-error').hidden = true;
  if (!$('cr-trusted').checked) { showErr('comic-repo-error', '请先确认该仓库来源可信'); return; }
  const url = $('cr-url').value.trim();
  if (!url) { showErr('comic-repo-error', '请填写仓库地址'); return; }
  const btn = $('comic-repo-save');
  btn.disabled = true; btn.textContent = '正在导入…';
  try {
    const { ok, data } = await api('/api/admin/comic/repo', { url, trusted: true });
    if (ok) {
      const count = data.sources?.length || 0, failed = data.errors?.length || 0, skipped = data.skipped?.length || 0;
      toast(`已导入 ${count} 个源${skipped ? `，跳过 ${skipped} 个成人源` : ''}${failed ? `，${failed} 个失败` : ''}`);
      $('comic-repo-dialog').close();
      loadComicSourcesAdmin();
    } else showErr('comic-repo-error', data.error || '仓库导入失败');
  } catch { showErr('comic-repo-error', '网络错误，请重试'); }
  finally { btn.disabled = false; btn.textContent = '导入全部'; }
});
$('comic-source-dialog').addEventListener('click', event => {
  if (event.target.closest('[data-comic-source-close]')) { $('comic-source-dialog').close(); return; }
  if (event.target === $('comic-source-dialog')) $('comic-source-dialog').close();
});

$('comic-source-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('comic-source-error').hidden = true;
  if (!$('cs-trusted').checked) { showErr('comic-source-error', '请先确认该脚本来自可信来源'); return; }
  const script = $('cs-script').value.trim();
  const scriptUrl = $('cs-url').value.trim();
  if (!script && !scriptUrl) { showErr('comic-source-error', '请粘贴源脚本或填写脚本地址'); return; }
  const btn = $('comic-source-save');
  btn.disabled = true; btn.textContent = scriptUrl && !script ? '正在下载…' : '正在导入…';
  try {
    const { ok, data } = await api('/api/admin/comic/sources', { source: { name: $('cs-name').value.trim(), script, scriptUrl, trusted: true, enabled: true } });
    if (ok) { toast(`已导入「${data.source.name}」`); $('comic-source-dialog').close(); loadComicSourcesAdmin(); }
    else showErr('comic-source-error', data.error || '导入失败');
  } catch { showErr('comic-source-error', '网络错误，请重试'); }
  finally { btn.disabled = false; btn.textContent = '导入'; }
});

async function testComicSource(source) {
  if (comicSourceTests.has(source.id) || comicSourceMutating || comicCheckApplying) return;
  comicSourceTests.add(source.id);
  renderComicSources();
  toast(`正在测试「${source.name}」…`);
  try {
    const { ok, data } = await api(`/api/admin/comic/sources/${encodeURIComponent(source.id)}/test`, {});
    toast(ok && data.ok !== false ? `「${source.name}」${data.partial ? '部分可用' : '可用'}${data.partial && data.reason ? ' · ' + data.reason : data.version ? ' · ' + data.version : ''}` : (data.reason || data.error || '测试失败'));
  } catch { toast('测试失败，请检查脚本与网络'); }
  finally { comicSourceTests.delete(source.id); renderComicSources(); }
}

async function toggleComicSource(source) {
  await setSelectedComicSourcesEnabled(!source.enabled, [source.id]);
}

async function deleteComicSource(source) {
  if (!confirm(`确认删除漫画源「${source.name}」？来源配置会从本地文件移除，不影响已有阅读记录。`)) return;
  const response = await apiFetch('/api/admin/comic/sources/' + encodeURIComponent(source.id), { method: 'DELETE' });
  const data = await response.json().catch(() => ({}));
  if (response.ok) { toast('漫画源已删除'); loadComicSourcesAdmin(); } else toast(data.error || '删除失败');
}


async function loadMovies() {
  const version=++movieLoadVersion;
  const q=$('movies-query').value.trim();
  const params=new URLSearchParams({page:String(moviesPage),pageSize:'50',q});
  /* 作品管理只列影视频道：电影 / 剧集 / 动漫。 */
  params.set('channels',ADMIN_CHANNELS);
  const { ok, data } = await api('/api/admin/movies?'+params);
  if(version!==movieLoadVersion)return;
  if (!ok) { $('movies-table-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`; return; }
  movies = data.movies || [];
  moviesPages=data.pages;
  if(moviesPage>moviesPages){moviesPage=moviesPages;return loadMovies();}
  $('movies-count').textContent = `共 ${data.total} 部`;
  $('movies-page-label').textContent=`第 ${moviesPage} / ${moviesPages} 页`;
  $('movies-prev').disabled=moviesPage<=1;$('movies-next').disabled=moviesPage>=moviesPages;
  renderMovies();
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
  $('mv-channel').value = ['movie','tv','anime'].includes(m?.channel) ? m.channel : 'movie';
  $('mv-genres').value = (m?.genres || []).join('、');
  $('mv-countries').value = (m?.countries || []).join('、');
  $('mv-language').value = m?.language || '';
  $('mv-director').value = m?.director || '';
  $('mv-runtime').value = m?.runtime || '';
  $('mv-summary').value = m?.summary || '';
  $('mv-source').value = m?.source || '';
  $('mv-sourceurl').value = m?.sourceUrl || '';
  for (const key of ['poster', 'backdrop']) {
    $(`mv-${key}`).value = m?.[key] || '';
    const img = $(`mv-${key}-preview`);
    if (m?.[key]) { img.src = m[key]; img.hidden = false; } else img.hidden = true;
    $(`mv-${key}-file`).value = '';
  }
}

function openEditor(m) {
  const kindLabel = channelNames[m?.channel] || '影片';
  $('movie-editor-title').textContent = m ? `编辑${kindLabel} · ${m.title}` : '新增影视';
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
      toast(field === 'poster' ? '海报已更新' : '背景图已更新');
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
  $('mf-results').innerHTML = '<div class="motion-loading motion-loading-admin" role="status"><span class="motion-mark motion-mark-small" aria-hidden="true"></span><span>正在搜索…</span></div>';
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
    backdrop: $('mv-backdrop').value.trim()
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
  } else if (act === 'cs-test') {
    const source = comicSourceList.find(item => item.id === id);
    if (source) testComicSource(source);
  } else if (act === 'cs-toggle') {
    const source = comicSourceList.find(item => item.id === id);
    if (source) toggleComicSource(source);
  } else if (act === 'cs-delete') {
    const source = comicSourceList.find(item => item.id === id);
    if (source) deleteComicSource(source);
  } else if (act === 'ns-test') {
    const source = novelSourceList.find(item => item.id === id);
    if (source) await testNovelSource(source);
  } else if (act === 'ns-toggle') {
    const source = novelSourceList.find(item => item.id === id);
    if (source) await toggleNovelSource(source);
  } else if (act === 'ns-delete') {
    const source = novelSourceList.find(item => item.id === id);
    if (source) await deleteNovelSource(source);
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
