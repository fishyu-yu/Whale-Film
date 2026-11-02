/** Login / register / forced password change / user menu. Mirrors auth-ui.js. */

import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PublicUser } from '@yingji/shared';
import { request, ApiError } from './api.js';
import { store, useActions } from './store.js';
import { Icon } from './components.js';

function useDismiss(open: boolean, onClose: () => void, ref: { current: HTMLDialogElement | null }): void {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open, ref]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const cancel = (event: Event): void => { event.preventDefault(); onClose(); };
    const click = (event: MouseEvent): void => { if (event.target === dialog) onClose(); };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('click', click);
    return () => { dialog.removeEventListener('cancel', cancel); dialog.removeEventListener('click', click); };
  }, [onClose, ref]);
}

export function AuthDialog({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [forced, setForced] = useState<{ password: string } | null>(null);
  useDismiss(open, onClose, dialogRef);

  useEffect(() => {
    if (!open) { setError(''); setForced(null); setTab('login'); }
  }, [open]);

  const login = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const username = (form.querySelector('#li-username') as HTMLInputElement).value.trim();
    const password = (form.querySelector('#li-password') as HTMLInputElement).value;
    if (!username || !password) { setError('请输入用户名和密码'); return; }
    setBusy(true); setError('');
    try {
      const data = await request<{ user: PublicUser }>('/api/auth/login', { method: 'POST', body: { username, password } });
      if (data.user.mustChangePassword) { setForced({ password }); return; }
      store.set({ user: data.user });
      await store.loadWatched(true);
      onClose();
      store.showToast('已登录');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败');
    } finally { setBusy(false); }
  };

  const register = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const username = (form.querySelector('#re-username') as HTMLInputElement).value.trim();
    const password = (form.querySelector('#re-password') as HTMLInputElement).value;
    const confirm = (form.querySelector('#re-password2') as HTMLInputElement).value;
    if (password !== confirm) { setError('两次输入的密码不一致'); return; }
    setBusy(true); setError('');
    try {
      const data = await request<{ user: PublicUser }>('/api/auth/register', { method: 'POST', body: { username, password } });
      store.set({ user: data.user });
      await store.loadWatched(true);
      onClose();
      store.showToast('注册成功，已自动登录');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '注册失败');
    } finally { setBusy(false); }
  };

  return (
    <dialog id="auth-dialog" ref={dialogRef} aria-label="登录或注册">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <p class="auth-brand">映集<span>YINGJI</span></p>
        {forced ? (
          <ForcedChange password={forced.password} onDone={() => { setForced(null); onClose(); }} />
        ) : (
          <>
            <div class="auth-tabs" role="tablist">
              <button type="button" data-tab="login" class={tab === 'login' ? 'active' : ''} aria-pressed={tab === 'login'} onClick={() => setTab('login')}>登录</button>
              <button type="button" data-tab="register" class={tab === 'register' ? 'active' : ''} aria-pressed={tab === 'register'} onClick={() => setTab('register')}>注册</button>
            </div>
            {error && <p class="form-error" role="alert">{error}</p>}
            {tab === 'login' ? (
              <form onSubmit={login} novalidate>
                <label>用户名<input type="text" id="li-username" maxLength={24} autocomplete="username" required /></label>
                <label>密码<input type="password" id="li-password" autocomplete="current-password" required /></label>
                <button type="submit" class="auth-submit" disabled={busy}>登录</button>
              </form>
            ) : (
              <form onSubmit={register} novalidate>
                <label>用户名（2-24 位中文、字母、数字或下划线）<input type="text" id="re-username" maxLength={24} autocomplete="username" required /></label>
                <label>密码（至少 12 位）<input type="password" id="re-password" minLength={12} autocomplete="new-password" required /></label>
                <label>确认密码<input type="password" id="re-password2" minLength={12} autocomplete="new-password" required /></label>
                <button type="submit" class="auth-submit" disabled={busy}>注册并登录</button>
              </form>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

function ForcedChange({ password, onDone }: { password: string; onDone: () => void }): JSX.Element {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const next = (form.querySelector('#fc-new') as HTMLInputElement).value;
    if (next !== (form.querySelector('#fc-new2') as HTMLInputElement).value) { setError('两次输入的新密码不一致'); return; }
    setBusy(true); setError('');
    try {
      await request('/api/auth/change-password', { method: 'POST', body: { oldPassword: password, newPassword: next } });
      const me = await request<{ user: PublicUser }>('/api/auth/me');
      store.set({ user: me.user });
      store.showToast('密码已修改');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '修改失败');
    } finally { setBusy(false); }
  };
  return (
    <>
      <h2 class="auth-forced-title">首次登录，请修改初始密码<small>也可先跳过，稍后在菜单里修改</small></h2>
      {error && <p class="form-error" role="alert">{error}</p>}
      <form onSubmit={submit} novalidate>
        <label>新密码（至少 12 位）<input type="password" id="fc-new" minLength={12} autocomplete="new-password" required /></label>
        <label>确认新密码<input type="password" id="fc-new2" minLength={12} autocomplete="new-password" required /></label>
        <button type="submit" class="auth-submit" disabled={busy}>确认修改</button>
        <button type="button" class="auth-skip" onClick={onDone}>暂不修改，先逛逛</button>
      </form>
    </>
  );
}

/** User chip that expands into a menu (same wheel interaction as the channel picker). */
export function UserMenu({ user }: { user: PublicUser }): JSX.Element {
  const { navigate, toast } = useActions();
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(-1);
  const [pwOpen, setPwOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppress = useRef(false);
  const lastY = useRef(0);

  const items: { icon: string; label: string; run: () => void; danger?: boolean }[] = [];
  if (user.role === 'admin') items.push({ icon: 'admin_panel_settings', label: '后台管理', run: () => { location.href = '/admin'; } });
  items.push(
    { icon: 'history', label: '历史记录', run: () => navigate({ view: 'history', q: '', channel: '', genre: '', region: '', year: '', language: '' }) },
    { icon: 'lock_reset', label: '修改密码', run: () => setPwOpen(true) },
    { icon: 'logout', label: '退出登录', danger: true, run: async () => { await request('/api/auth/logout', { method: 'POST' }).catch(() => {}); location.reload(); } },
  );

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent): void => { if (!wrapRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [open]);

  const indexFromY = (clientY: number): number => {
    const nodes = btnRef.current?.querySelectorAll('.media-wheel-item');
    const first = nodes?.[0]?.getBoundingClientRect();
    if (!first) return -1;
    const index = Math.floor((clientY - first.top) / 42);
    if (index < 0) return -1;
    if (index >= nodes!.length) return clientY <= first.top + nodes!.length * 42 + 21 ? nodes!.length - 1 : -1;
    return index;
  };

  return (
    <span class="media-picker-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        class={'login-btn user-chip media-picker-btn' + (open ? ' wheel-active' : '')}
        aria-haspopup="true"
        aria-expanded={open}
        onPointerDown={event => {
          if (event.button !== 0 && event.pointerType === 'mouse') return;
          event.preventDefault();
          lastY.current = event.clientY;
          try { btnRef.current?.setPointerCapture(event.pointerId); } catch { /* ignore */ }
          if (holdTimer.current) clearTimeout(holdTimer.current);
          holdTimer.current = setTimeout(() => { suppress.current = true; setOpen(true); setHover(indexFromY(lastY.current)); }, 180);
        }}
        onPointerMove={event => { lastY.current = event.clientY; if (open) setHover(indexFromY(event.clientY)); }}
        onPointerUp={() => {
          if (holdTimer.current) clearTimeout(holdTimer.current);
          if (!open) return;
          const index = hover;
          setOpen(false); setHover(-1);
          if (index >= 0) items[index]?.run();
        }}
        onPointerCancel={() => { if (holdTimer.current) clearTimeout(holdTimer.current); if (open) { setOpen(false); setHover(-1); } }}
        onClick={() => {
          if (suppress.current) { suppress.current = false; return; }
          if (!open) setOpen(true);
        }}
      >
        <span class="mp-label">{user.username}</span>
        {items.map((item, index) => (
          <div class={'media-wheel-item' + (item.danger ? ' danger' : '') + (hover === index ? ' hover' : '')} role="option" key={item.label} aria-selected={hover === index}>
            <Icon name={item.icon} />{item.label}
          </div>
        ))}
      </button>
      <ChangePasswordDialog open={pwOpen} onClose={() => { setPwOpen(false); toast(''); }} />
    </span>
  );
}

export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  useDismiss(open, onClose, dialogRef);
  useEffect(() => { if (!open) setError(''); }, [open]);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const oldPassword = (form.querySelector('#pw-old') as HTMLInputElement).value;
    const newPassword = (form.querySelector('#pw-new') as HTMLInputElement).value;
    if (newPassword !== (form.querySelector('#pw-new2') as HTMLInputElement).value) { setError('两次输入的新密码不一致'); return; }
    try {
      await request('/api/auth/change-password', { method: 'POST', body: { oldPassword, newPassword } });
      onClose();
      store.showToast('密码已修改');
    } catch (err) { setError(err instanceof ApiError ? err.message : '修改失败'); }
  };
  return (
    <dialog id="pw-dialog" ref={dialogRef} aria-label="修改密码">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <h2 style="margin:0 0 18px;font-size:17px">修改密码</h2>
        {error && <p class="form-error" role="alert">{error}</p>}
        <form onSubmit={submit}>
          <label>旧密码<input type="password" id="pw-old" required autocomplete="current-password" /></label>
          <label>新密码<input type="password" id="pw-new" required minLength={12} autocomplete="new-password" /></label>
          <label>确认新密码<input type="password" id="pw-new2" required minLength={12} autocomplete="new-password" /></label>
          <div class="confirm-actions">
            <button type="button" class="btn btn-info" onClick={onClose}>取消</button>
            <button type="submit" class="btn btn-play">确认修改</button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
