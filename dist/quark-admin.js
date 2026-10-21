const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const labels = { DISCONNECTED: '未登录', UNVERIFIED: '待验证', CONNECTED: '已连接', EXPIRED: '登录已失效', ERROR: '连接异常' };
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '尚未验证';
const badge = source => `<span class="quark-badge" data-state="${esc(source.status)}">${esc(labels[source.status] || source.status)}</span>`;
const size = bytes => bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GB' : bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MB' : bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KB' : bytes + ' B';

export async function initQuarkTab({ api, toast }) {
  let sources = [], selectedId = '', editId = '', busy = false;
  let folder = '', page = 0, hasMore = false, fileVersion = 0, loadingFiles = false;
  let login = null, loginVersion = 0, pollTimer, countdownTimer;
  const selected = () => sources.find(s => s.id === selectedId);
  const endpoint = (id, action) => `/api/admin/quark/sources/${id}/${action}`;
  const error = (id, text = '') => { $(id).textContent = text; $(id).hidden = !text; };
  async function request(url, body) {
    const result = await api(url, body);
    if (!result.ok) throw Object.assign(new Error(result.data.error || '请求失败，请稍后重试'), { code: result.data.code });
    return result.data;
  }
  function replaceSource(source) {
    const index = sources.findIndex(s => s.id === source.id);
    if (index < 0) sources.push(source); else sources[index] = source;
    render();
  }
  function render() {
    $('quark-count').textContent = `共 ${sources.length} 个`;
    $('quark-sources').innerHTML = sources.length ? `<table class="users-table"><thead><tr><th>来源名称</th><th>根目录</th><th>连接状态</th><th>最近验证</th><th>操作</th></tr></thead><tbody>${sources.map(s => `<tr class="${s.id === selectedId ? 'selected' : ''}"><td><strong>${esc(s.name)}</strong></td><td>${esc(s.rootPath || '/')}</td><td>${badge(s)}</td><td>${esc(time(s.checkedAt))}</td><td><button type="button" class="ghost-btn" data-quark-select="${esc(s.id)}">管理</button></td></tr>`).join('')}</tbody></table>` : '<p class="users-empty">还没有绑定网盘。点击“添加网盘”创建第一个来源。</p>';
    const source = selected();
    $('quark-detail').hidden = !source;
    if (!source) { $('quark-browser').hidden = true; return; }
    $('quark-source-title').textContent = source.name;
    $('quark-source-path').textContent = `根目录：${source.rootPath || '整个网盘'}`;
    $('quark-status').textContent = labels[source.status] || source.status;
    $('quark-status').dataset.state = source.status;
    $('quark-message').textContent = source.message || (source.hasCredentials ? '已保存授权，可验证连接或浏览网盘。' : '尚未绑定账号，请扫码登录。');
    $('quark-last-check').textContent = `最近验证：${time(source.checkedAt)}`;
    $('quark-login').textContent = source.hasCredentials ? '重新扫码 / 更换账号' : '扫码登录';
    for (const action of ['login', 'edit', 'delete']) $('quark-' + action).disabled = busy;
    for (const action of ['validate', 'browse', 'disconnect']) $('quark-' + action).disabled = busy || !source.hasCredentials;
  }
  async function reload() {
    error('quark-error'); $('quark-reload').hidden = true;
    try {
      const data = await request('/api/admin/quark/sources');
      sources = data.sources;
      if (!selected()) selectedId = sources[0]?.id || '';
      $('quark-notice').textContent = `非官方扫码接入。授权服务：${data.relay.host}${data.relay.secure ? '（HTTPS）' : '（明文 HTTP）'}，该服务会接收授权码和刷新令牌。请仅绑定你信任的账号。`;
      render();
    } catch (e) { error('quark-error', e.message); $('quark-reload').hidden = false; $('quark-sources').innerHTML = ''; }
  }
  function openSettings(source) {
    editId = source?.id || '';
    $('quark-source-dialog-title').textContent = source ? '编辑网盘来源' : '添加夸克网盘';
    $('quark-name').value = source?.name || '我的夸克网盘';
    $('quark-root').value = source?.rootPath || '';
    error('quark-save-error'); $('quark-source-dialog').showModal();
  }
  $('quark-new').addEventListener('click', () => openSettings(null));
  $('quark-edit').addEventListener('click', () => openSettings(selected()));
  $('quark-reload').addEventListener('click', reload);
  $('quark-source-dialog').addEventListener('click', e => {
    if (e.target.closest('[data-quark-source-close]') || e.target === $('quark-source-dialog')) $('quark-source-dialog').close();
  });
  $('quark-source-form').addEventListener('submit', async e => {
    e.preventDefault(); $('quark-save').disabled = true; error('quark-save-error');
    try {
      const data = await request('/api/admin/quark/sources/save', { id: editId, name: $('quark-name').value, rootPath: $('quark-root').value });
      selectedId = data.source.id; replaceSource(data.source);
      fileVersion++; $('quark-browser').hidden = true;
      $('quark-source-dialog').close(); toast('网盘来源已保存');
    } catch (e) { error('quark-save-error', e.message); }
    finally { $('quark-save').disabled = false; }
  });
  $('quark-sources').addEventListener('click', e => {
    const button = e.target.closest('[data-quark-select]');
    if (!button || busy) return;
    selectedId = button.dataset.quarkSelect; fileVersion++;
    $('quark-browser').hidden = true; error('quark-error'); render();
  });
  async function runAction(action) {
    const source = selected(); if (!source || busy) return;
    if (action === 'disconnect' && !confirm(`解除“${source.name}”的网盘绑定？本地保存的登录凭证将被清除。`)) return;
    if (action === 'delete' && !confirm(`删除网盘来源“${source.name}”？网盘中的文件不受影响。`)) return;
    busy = true; render(); error('quark-error');
    try {
      const data = await request(endpoint(source.id, action), {});
      if (action === 'delete') { sources = sources.filter(s => s.id !== source.id); selectedId = sources[0]?.id || ''; }
      else replaceSource(data.source);
      if (action !== 'validate') { fileVersion++; $('quark-browser').hidden = true; }
      toast(action === 'validate' ? data.source.message : action === 'delete' ? '网盘来源已删除' : '已解除绑定');
    } catch (e) { error('quark-error', e.message); }
    finally { busy = false; render(); }
  }
  for (const action of ['validate', 'disconnect', 'delete']) $('quark-' + action).addEventListener('click', () => runAction(action));

  function stopLogin(cancel = true) {
    loginVersion++; clearTimeout(pollTimer); clearInterval(countdownTimer);
    const previous = login; login = null;
    $('quark-qr').hidden = true; $('quark-qr').removeAttribute('src');
    if (cancel && previous) api(endpoint(previous.sourceId, 'cancel'), { loginId: previous.loginId }).catch(() => {});
  }
  function expireLogin(message) {
    stopLogin(); $('quark-qr-placeholder').textContent = '请重新获取二维码'; $('quark-qr-placeholder').hidden = false;
    $('quark-login-message').textContent = message; $('quark-countdown').textContent = '';
  }
  async function beginLogin() {
    const source = selected(); if (!source) return;
    stopLogin(); const version = loginVersion;
    $('quark-qr-refresh').disabled = true;
    $('quark-qr-placeholder').textContent = '正在获取二维码…'; $('quark-qr-placeholder').hidden = false;
    $('quark-login-message').textContent = ''; $('quark-countdown').textContent = '';
    try {
      const data = await request(endpoint(source.id, 'login'), {});
      if (version !== loginVersion || !$('quark-login-dialog').open) {
        api(endpoint(source.id, 'cancel'), { loginId: data.loginId }).catch(() => {}); return;
      }
      login = { sourceId: source.id, ...data };
      $('quark-qr').src = 'data:image/jpeg;base64,' + data.qrData; $('quark-qr').hidden = false;
      $('quark-qr-placeholder').hidden = true;
      $('quark-login-message').textContent = source.hasCredentials ? '等待扫码确认，成功后将替换当前账号。' : '等待扫码确认…';
      const countdown = () => {
        if (version !== loginVersion || !login) return;
        const seconds = Math.ceil((login.expiresAt - Date.now()) / 1000);
        if (seconds <= 0) { expireLogin('二维码已过期，请重新获取'); return; }
        $('quark-countdown').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} 后过期`;
      };
      countdown(); countdownTimer = setInterval(countdown, 1000);
      const tick = async () => {
        if (version !== loginVersion || !login) return;
        if (document.hidden) { pollTimer = setTimeout(tick, 2500); return; }
        try {
          const result = await request(endpoint(source.id, 'poll'), { loginId: data.loginId });
          if (version !== loginVersion) return;
          if (result.state === 'done') {
            stopLogin(false); replaceSource(result.source); $('quark-login-dialog').close();
            fileVersion++; $('quark-browser').hidden = true;
            if (result.source.status === 'CONNECTED') toast('夸克网盘登录成功');
            else { error('quark-error', '授权已保存，但连接验证未通过：' + result.source.message); toast('授权已保存，请检查连接状态'); }
            return;
          }
          pollTimer = setTimeout(tick, 2500);
        } catch (e) {
          if (version !== loginVersion) return;
          if (e.code === 'BUSY') { pollTimer = setTimeout(tick, 2500); return; }
          expireLogin(e.message);
        }
      };
      pollTimer = setTimeout(tick, 2500);
    } catch (e) { if (version === loginVersion) expireLogin(e.message); }
    finally { $('quark-qr-refresh').disabled = false; }
  }
  $('quark-login').addEventListener('click', () => {
    $('quark-login-title').textContent = `登录 · ${selected().name}`;
    $('quark-login-dialog').showModal(); beginLogin();
  });
  $('quark-qr-refresh').addEventListener('click', beginLogin);
  $('quark-login-dialog').addEventListener('click', e => {
    if (e.target.closest('[data-quark-login-close]') || e.target === $('quark-login-dialog')) $('quark-login-dialog').close();
  });
  $('quark-login-dialog').addEventListener('close', () => stopLogin());
  window.addEventListener('pagehide', () => stopLogin());

  async function browse(path = '', nextPage = 0) {
    const source = selected(); if (!source || busy) return;
    const version = ++fileVersion;
    folder = path; page = nextPage; hasMore = false;
    loadingFiles = true; $('quark-browser').hidden = false; $('quark-refresh-files').disabled = true;
    $('quark-prev').disabled = true; $('quark-next').disabled = true;
    $('quark-files').innerHTML = '<p class="users-empty">正在读取网盘目录…</p>'; error('quark-files-error');
    try {
      const data = await request(endpoint(source.id, 'files') + '?' + new URLSearchParams({ path, page: String(nextPage) }));
      if (version !== fileVersion) return;
      folder = data.path; page = data.page; hasMore = data.hasMore; replaceSource(data.source);
      const parts = folder.split('/').filter(Boolean);
      $('quark-breadcrumb').innerHTML = `<button type="button" data-quark-path="">${esc(source.rootPath || '网盘根目录')}</button>` + parts.map((part, i) => `<span>/</span><button type="button" data-quark-path="${esc(parts.slice(0, i + 1).join('/'))}">${esc(part)}</button>`).join('');
      $('quark-files').innerHTML = data.entries.length ? `<table class="users-table"><thead><tr><th>名称</th><th>类型</th><th>大小</th></tr></thead><tbody>${data.entries.map(entry => `<tr><td class="quark-file-name">${entry.isDir ? `<button type="button" class="quark-folder" data-quark-path="${esc([folder, entry.name].filter(Boolean).join('/'))}">▸ ${esc(entry.name)}</button>` : esc(entry.name)}</td><td class="quark-file-type">${entry.isDir ? '文件夹' : entry.isVideo ? '视频' : '文件'}</td><td>${entry.isDir ? '—' : esc(size(entry.size))}</td></tr>`).join('')}</tbody></table>` : '<p class="users-empty">这个目录是空的。</p>';
      $('quark-page').textContent = `第 ${page + 1} 页 · 本页 ${data.entries.length} 项`;
    } catch (e) {
      if (version !== fileVersion) return;
      $('quark-files').innerHTML = ''; $('quark-page').textContent = '';
      error('quark-files-error', e.message); hasMore = false;
      await reload();
    } finally {
      if (version === fileVersion) {
        loadingFiles = false; $('quark-refresh-files').disabled = false;
        $('quark-prev').disabled = page <= 0; $('quark-next').disabled = !hasMore;
      }
    }
  }
  $('quark-browse').addEventListener('click', () => browse());
  $('quark-refresh-files').addEventListener('click', () => browse(folder, page));
  $('quark-prev').addEventListener('click', () => { if (!loadingFiles && page > 0) browse(folder, page - 1); });
  $('quark-next').addEventListener('click', () => { if (!loadingFiles && hasMore) browse(folder, page + 1); });
  for (const id of ['quark-breadcrumb', 'quark-files']) $(id).addEventListener('click', e => {
    const button = e.target.closest('[data-quark-path]'); if (button) browse(button.dataset.quarkPath);
  });
  await reload();
}
