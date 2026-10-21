const escapeHTML = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let currentUser = null, toastTimer;

/* Same-origin HttpOnly cookies keep sessions out of browser storage. */
const clearToken=()=>{try{localStorage.removeItem('yingji.token');}catch{}};
const setToken=()=>clearToken();
clearToken();
export function authHeaders(extra={}){return {...extra};}

function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('visible'), 3000);
}

try {
  const r = await fetch('/api/auth/me', { headers: authHeaders({ 'Accept': 'application/json' }) });
  if (r.ok) { const d = await r.json(); currentUser = d.user || null; }
  else clearToken();
} catch {}

export function getUser() { return currentUser; }

/* 关闭行为：弹窗本体 padding 为 0、内容都在 .auth-body 内衬里，
   因此 target 为弹窗元素本身 ⇔ 点击落在遮罩上，才关闭；内部点击一律不关。 */
function attachDismiss(dlg) {
  dlg.addEventListener('click', e => {
    e.stopPropagation(); // 避免误触页面背后的全局点击逻辑
    if (e.target === dlg) dlg.close();
  });
  const closeBtn = dlg.querySelector('[data-close]');
  if (closeBtn) closeBtn.addEventListener('click', () => dlg.close());
}

function buildPwDialog() {
  const dlg = document.createElement('dialog');
  dlg.id = 'pw-dialog';
  dlg.innerHTML = `<div class="auth-body"><button type="button" class="auth-close" aria-label="关闭" data-close>×</button><h2>修改密码</h2><form id="pw-form"><label>旧密码<input type="password" id="pw-old" required autocomplete="current-password"></label><label>新密码<input type="password" id="pw-new" required minlength="12" autocomplete="new-password"></label><label>确认新密码<input type="password" id="pw-new2" required minlength="12" autocomplete="new-password"></label><p class="form-error" id="pw-error" hidden></p><div class="confirm-actions"><button type="button" class="btn btn-info" id="pw-cancel">取消</button><button type="submit" class="btn btn-play">确认修改</button></div></form></div>`;
  document.body.appendChild(dlg);
  attachDismiss(dlg);
  dlg.querySelector('#pw-cancel').addEventListener('click', () => dlg.close());
  dlg.querySelector('#pw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const err = dlg.querySelector('#pw-error');
    err.hidden = true;
    const oldPassword = dlg.querySelector('#pw-old').value;
    const newPassword = dlg.querySelector('#pw-new').value;
    if (newPassword !== dlg.querySelector('#pw-new2').value) { err.textContent = '两次输入的新密码不一致'; err.hidden = false; return; }
    try {
      const r = await fetch('/api/auth/change-password', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ oldPassword, newPassword }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { if (d.token) setToken(d.token); dlg.close(); dlg.querySelector('#pw-form').reset(); toast('密码已修改'); }
      else { err.textContent = d.error || '修改失败'; err.hidden = false; }
    } catch { err.textContent = '网络错误，请重试'; err.hidden = false; }
  });
  return dlg;
}

function buildUserMenu(btn) {
  btn.textContent = currentUser.username;
  btn.classList.add('user-chip');
  btn.setAttribute('aria-haspopup', 'true');
  btn.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'user-menu';
  menu.hidden = true;
  const items = [`<p class="user-menu-name">${escapeHTML(currentUser.username)}${currentUser.role === 'admin' ? ' · 管理员' : ''}</p>`];
  if (currentUser.role === 'admin') items.push('<a href="admin.html">后台管理</a>');
  items.push('<button type="button" id="open-change-pw">修改密码</button>', '<button type="button" id="logout-btn">退出登录</button>');
  menu.innerHTML = items.join('');
  btn.after(menu);

  const dlg = buildPwDialog();
  const setExpanded = v => btn.setAttribute('aria-expanded', String(v));
  btn.addEventListener('click', () => { menu.hidden = !menu.hidden; setExpanded(!menu.hidden); });
  document.addEventListener('click', e => {
    if (!menu.hidden && !e.composedPath().includes(menu) && !e.composedPath().includes(btn)) { menu.hidden = true; setExpanded(false); }
  });
  menu.querySelector('#open-change-pw').addEventListener('click', () => { menu.hidden = true; setExpanded(false); dlg.showModal(); });
  menu.querySelector('#logout-btn').addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    clearToken();
    location.reload();
  });
}

/* ---- 登录 / 注册弹窗（未登录时） ---- */

const AUTH_DIALOG_BODY = `
<button type="button" class="auth-close" aria-label="关闭" data-close>×</button>
<p class="auth-brand">映集<span>YINGJI</span></p>
<div class="auth-tabs" role="tablist"><button type="button" data-tab="login" class="active" aria-pressed="true">登录</button><button type="button" data-tab="register" aria-pressed="false">注册</button></div>
<div class="auth-forms">
<form id="login-form" novalidate>
 <label>用户名<input type="text" id="li-username" maxlength="24" autocomplete="username" required></label>
 <label>密码<input type="password" id="li-password" autocomplete="current-password" required></label>
 <p class="form-error" id="auth-error" hidden></p>
 <button type="submit" class="auth-submit">登录</button>
</form>
<form id="register-form" hidden novalidate>
 <label>用户名（2-24 位中文、字母、数字或下划线）<input type="text" id="re-username" maxlength="24" autocomplete="username" required></label>
 <label>密码（至少 12 位）<input type="password" id="re-password" minlength="12" autocomplete="new-password" required></label>
 <label>确认密码<input type="password" id="re-password2" minlength="12" autocomplete="new-password" required></label>
 <p class="form-error" id="reg-error" hidden></p>
 <button type="submit" class="auth-submit">注册并登录</button>
</form>
</div>`;

function buildAuthDialog(btn) {
  const dlg = document.createElement('dialog');
  dlg.id = 'auth-dialog';
  dlg.innerHTML = `<div class="auth-body">${AUTH_DIALOG_BODY}</div>`;
  document.body.appendChild(dlg);
  attachDismiss(dlg);

  const tabs = dlg.querySelectorAll('.auth-tabs button');
  const loginForm = dlg.querySelector('#login-form');
  const registerForm = dlg.querySelector('#register-form');
  const errLogin = dlg.querySelector('#auth-error');
  const errReg = dlg.querySelector('#reg-error');
  const showErr = (el, msg) => { el.textContent = msg; el.hidden = false; };

  function switchTab(name) {
    tabs.forEach(t => { const on = t.dataset.tab === name; t.classList.toggle('active', on); t.setAttribute('aria-pressed', String(on)); });
    loginForm.hidden = name !== 'login';
    registerForm.hidden = name !== 'register';
    errLogin.hidden = true;
    errReg.hidden = true;
  }
  tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, data: d };
  }

  // 登录成功后的收尾：需要改密则进入强制改密视图，否则刷新进入已登录状态
  function afterLogin(user, loginPassword) {
    if (user.mustChangePassword) {
      showForcedChange(dlg, loginPassword);
      return;
    }
    location.reload();
  }

  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    errLogin.hidden = true;
    const username = dlg.querySelector('#li-username').value.trim();
    const password = dlg.querySelector('#li-password').value;
    if (!username || !password) return showErr(errLogin, '请输入用户名和密码');
    const btnSubmit = loginForm.querySelector('.auth-submit');
    btnSubmit.disabled = true;
    try {
      const { ok, data } = await post('/api/auth/login', { username, password });
      if (ok) { setToken(data.token); afterLogin(data.user, password); }
      else showErr(errLogin, data.error || '登录失败');
    } catch { showErr(errLogin, '网络错误，请重试'); }
    finally { btnSubmit.disabled = false; }
  });

  registerForm.addEventListener('submit', async e => {
    e.preventDefault();
    errReg.hidden = true;
    const username = dlg.querySelector('#re-username').value.trim();
    const password = dlg.querySelector('#re-password').value;
    if (password !== dlg.querySelector('#re-password2').value) return showErr(errReg, '两次输入的密码不一致');
    const btnSubmit = registerForm.querySelector('.auth-submit');
    btnSubmit.disabled = true;
    try {
      const { ok, data } = await post('/api/auth/register', { username, password });
      if (ok) { setToken(data.token); toast('注册成功，已自动登录'); location.reload(); }
      else showErr(errReg, data.error || '注册失败');
    } catch { showErr(errReg, '网络错误，请重试'); }
    finally { btnSubmit.disabled = false; }
  });

  btn.addEventListener('click', () => dlg.showModal());
  return dlg;
}

/* 内置管理员首次登录：强制修改初始密码（用登录时的密码作为旧密码） */
function showForcedChange(dlg, loginPassword) {
  dlg.innerHTML = `<div class="auth-body">
<button type="button" class="auth-close" aria-label="关闭" data-close>×</button>
<p class="auth-brand">映集<span>YINGJI</span></p>
<h2 class="auth-forced-title">首次登录，请修改初始密码<br><small>也可先跳过，稍后在菜单里修改</small></h2>
<form id="forced-form" novalidate>
 <label>新密码（至少 12 位）<input type="password" id="fc-new" minlength="12" autocomplete="new-password" required></label>
 <label>确认新密码<input type="password" id="fc-new2" minlength="12" autocomplete="new-password" required></label>
 <p class="form-error" id="fc-error" hidden></p>
 <button type="submit" class="auth-submit">确认修改</button>
 <button type="button" class="auth-skip" id="fc-skip">暂不修改，先逛逛</button>
</form></div>`;
  attachDismiss(dlg);
  const err = dlg.querySelector('#fc-error');
  dlg.querySelector('#fc-skip').addEventListener('click', () => dlg.close());
  dlg.querySelector('#forced-form').addEventListener('submit', async e => {
    e.preventDefault();
    err.hidden = true;
    const newPassword = dlg.querySelector('#fc-new').value;
    if (newPassword !== dlg.querySelector('#fc-new2').value) { err.textContent = '两次输入的新密码不一致'; err.hidden = false; return; }
    try {
      const r = await fetch('/api/auth/change-password', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ oldPassword: loginPassword, newPassword }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { if (d.token) setToken(d.token); toast('密码已修改'); location.reload(); }
      else { err.textContent = d.error || '修改失败'; err.hidden = false; }
    } catch { err.textContent = '网络错误，请重试'; err.hidden = false; }
  });
}

export function initAuthUI() {
  const btn = document.getElementById('login-btn');
  if (!btn) return;
  if (currentUser) buildUserMenu(btn);
  else buildAuthDialog(btn);
}
