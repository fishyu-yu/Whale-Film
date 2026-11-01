const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
let toastTimer;
function toast(msg) { $('toast').textContent = msg; $('toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3000); }
function showErr(msg) { const el = $('create-error'); el.textContent = msg; el.hidden = false; }

const fmtDate = ts => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);

async function api(url, body) {
  const r = await apiFetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, data };
}

function rowActions(u, me) {
  const builtin = u.builtin, self = u.id === me.id;
  const buttons = [];
  buttons.push(`<button type="button" data-act="reset" data-id="${u.id}" data-name="${escapeHTML(u.username)}">重置密码</button>`);
  if (!builtin) buttons.push(`<button type="button" data-act="role" data-id="${u.id}" data-role="${u.role === 'admin' ? 'user' : 'admin'}" ${self ? 'disabled title="不能更改自己的角色"' : ''}>${u.role === 'admin' ? '设为普通用户' : '设为管理员'}</button>`);
  buttons.push(`<button type="button" class="danger" data-act="delete" data-id="${u.id}" data-name="${escapeHTML(u.username)}" ${builtin || self ? 'disabled' : ''}>删除</button>`);
  return buttons.join('');
}

function render(users, me) {
  $('users-table-wrap').innerHTML = `<table class="users-table"><thead><tr><th>用户名</th><th>角色</th><th>注册时间</th><th>操作</th></tr></thead><tbody>${
    users.map(u => `<tr><td>${escapeHTML(u.username)}${u.builtin ? ' <span class="role-badge">内置</span>' : ''}${u.id === me.id ? ' <span class="role-badge">我</span>' : ''}</td><td><span class="role-badge ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '管理员' : '普通用户'}</span></td><td>${fmtDate(u.createdAt)}</td><td><div class="row-actions">${rowActions(u, me)}</div></td></tr>`).join('')
  }</tbody></table>`;
}

async function load() {
  const { ok, data } = await api('/api/admin/users');
  if (!ok) { $('users-table-wrap').innerHTML = `<p class="users-empty">${escapeHTML(data.error || '加载失败')}</p>`; return; }
  render(data.users, data.me);
}

document.addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]');
  if (!btn || btn.disabled) return;
  const { act, id, name } = btn.dataset;
  if (act === 'reset') {
    const newPassword = prompt(`为「${name}」设置新密码（至少 12 位）：`);
    if (newPassword === null) return;
    if (newPassword.length < 12) { toast('密码至少 12 位'); return; }
    const { ok, data } = await api('/api/admin/users/reset-password', { id, newPassword });
    toast(ok ? `已重置「${name}」的密码` : data.error || '操作失败');
  } else if (act === 'role') {
    const to = btn.dataset.role;
    if (!confirm(`确认将该用户角色改为「${to === 'admin' ? '管理员' : '普通用户'}」？`)) return;
    const { ok, data } = await api('/api/admin/users/set-role', { id, role: to });
    if (ok) load(); else toast(data.error || '操作失败');
  } else if (act === 'delete') {
    if (!confirm(`确认删除用户「${name}」？此操作不可恢复。`)) return;
    const { ok, data } = await api('/api/admin/users/delete', { id });
    if (ok) { toast('已删除'); load(); } else toast(data.error || '操作失败');
  }
});

$('create-form').addEventListener('submit', async e => {
  e.preventDefault();
  $('create-error').hidden = true;
  const username = $('new-username').value.trim();
  const password = $('new-password').value;
  const role = $('new-role').value;
  const { ok, data } = await api('/api/admin/users', { username, password, role });
  if (ok) { toast(`已创建用户「${username}」`); $('create-form').reset(); load(); }
  else showErr(data.error || '创建失败');
});

// 非管理员访问守卫：加载失败即提示
(async () => {
  const me = await api('/api/auth/me');
  if (!me.ok || me.data.user?.role !== 'admin') { $('users-sub').textContent = '本页仅管理员可访问。'; document.body.innerHTML = '<main class="users-page"><h1>无权访问</h1><p class="users-sub">本页仅管理员可访问。<a href="index.html" style="color:#9db4ff">返回首页</a></p></main>'; return; }
  $('users-sub').textContent = `当前登录：${me.data.user.username} · 管理员`;
  await load();
})();
