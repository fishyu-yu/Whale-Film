/** Admin console: movies, comic sources, novel sources, users. Mirrors admin.html/admin.js. */

import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Card, PublicUser } from '@yingji/shared';
import { request, ApiError } from '../api.js';
import { store } from '../store.js';
import { assetURL, Icon } from '../components.js';

type Tab = 'movies' | 'comic-sources' | 'novel-sources' | 'users';
const TABS: { key: Tab; label: string }[] = [
  { key: 'movies', label: '作品管理' },
  { key: 'comic-sources', label: '漫画源' },
  { key: 'novel-sources', label: '小说源' },
  { key: 'users', label: '用户管理' },
];

export function AdminPage(): JSX.Element {
  const [me, setMe] = useState<PublicUser | null | 'loading'>('loading');
  const [tab, setTab] = useState<Tab>(() => {
    const hash = location.hash.slice(1) as Tab;
    return TABS.some(t => t.key === hash) ? hash : 'movies';
  });

  useEffect(() => {
    document.title = '管理后台 · 映集';
    request<{ user: PublicUser }>('/api/auth/me')
      .then(data => setMe(data.user.role === 'admin' ? data.user : null))
      .catch(() => setMe(null));
  }, []);

  useEffect(() => {
    const onHash = (): void => {
      const hash = location.hash.slice(1) as Tab;
      if (TABS.some(t => t.key === hash)) setTab(hash);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const switchTab = (next: Tab): void => {
    setTab(next);
    history.replaceState(null, '', '#' + next);
  };

  if (me === 'loading') {
    return <main class="library admin-library"><div class="motion-loading"><span class="motion-mark" aria-hidden="true" /><span>正在加载…</span></div></main>;
  }
  if (!me) {
    return (
      <main class="library">
        <div class="empty-state" style="margin-top:60px">
          <Icon name="lock_outline" />
          <h3>无权访问</h3>
          <p>本页仅管理员可访问，请使用管理员账号登录后重试。</p>
          <a class="btn btn-play" href="/movie">返回映集</a>
        </div>
      </main>
    );
  }

  return (
    <div class="admin-page">
      <header class="site-header" style="position:relative;height:64px;pointer-events:auto">
        <div class="header-center">
          <nav class="top-nav" aria-label="管理后台导航">
            <a href="/movie" class="emby-tab-button">← 返回映集</a>
          </nav>
          <span class="login-btn user-chip admin-chip" style="margin-left:auto">
            <span>{me.username}</span><span class="role-badge admin" style="margin-left:2px">管理员</span>
          </span>
          <button
            type="button" class="text-button"
            onClick={async () => { await request('/api/auth/logout', { method: 'POST' }).catch(() => {}); location.href = '/movie'; }}
          >退出 ↩</button>
        </div>
      </header>
      <main class="library admin-library">
        <nav class="admin-tabs" aria-label="后台分区">
          {TABS.map(item => (
            <button key={item.key} type="button" class={tab === item.key ? 'active' : ''} aria-pressed={tab === item.key} onClick={() => switchTab(item.key)}>{item.label}</button>
          ))}
        </nav>
        {tab === 'movies' ? <MoviesTab /> : null}
        {tab === 'comic-sources' ? <ComicSourcesTab /> : null}
        {tab === 'novel-sources' ? <NovelSourcesTab /> : null}
        {tab === 'users' ? <UsersTab me={me} /> : null}
      </main>
      <div class={'toast' + (store.get().toast ? ' visible' : '')} role="status" aria-live="polite">{store.get().toast}</div>
    </div>
  );
}

/* ---------------- movies ---------------- */

function MoviesTab(): JSX.Element {
  const [movies, setMovies] = useState<Card[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const pageSize = 50;

  const load = async (target = page): Promise<void> => {
    try {
      const params = new URLSearchParams({ page: String(target), pageSize: String(pageSize), sort: 'curated' });
      if (query.trim()) params.set('q', query.trim());
      const data = await request<{ movies: Card[]; total: number; page: number; pages: number }>('/api/admin/movies?' + params);
      setMovies(data.movies); setTotal(data.total); setPage(data.page); setPages(data.pages);
    } catch (err) { setError((err as Error).message || '加载失败'); }
  };

  useEffect(() => { void load(1); }, []);

  const move = async (id: string, direction: 'up' | 'down'): Promise<void> => {
    await request('/api/admin/movies/move', { method: 'POST', body: { id, direction } }).catch(() => {});
    await load();
  };
  const remove = async (id: string, title: string): Promise<void> => {
    if (!confirm(`确认删除「${title}」？此操作不可恢复。`)) return;
    try { await request('/api/admin/movies/delete', { method: 'POST', body: { id } }); store.showToast('已删除'); await load(); }
    catch (err) { store.showToast((err as Error).message || '删除失败'); }
  };

  return (
    <section>
      <div class="users-card">
        <div class="movies-toolbar">
          <div>
            <h2>影视列表 <span>{total ? `· ${total}` : ''}</span></h2>
            <p class="users-sub" style={{ margin: '4px 0 0' }}>↑↓ 调整排序，编辑 / 新增在浮窗表单中完成。</p>
          </div>
          <button type="button" class="primary-btn" onClick={() => setEditing({ channel: 'movie' })}>+ 新增影视</button>
        </div>
        <div class="admin-query">
          <label for="movies-query">搜索</label>
          <input
            id="movies-query" type="search" placeholder="按片名、导演或拼音搜索" maxLength={100} autocomplete="off"
            value={query}
            onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
            onKeyDown={(event) => { if (event.key === 'Enter') void load(1); }}
          />
        </div>
        {error ? <p class="users-empty">{error}</p> : movies === null ? (
          <div class="motion-loading" role="status"><span class="motion-mark" aria-hidden="true" /><span>正在加载…</span></div>
        ) : !movies.length ? <p class="users-empty">还没有影片。</p> : (
          <table class="users-table movies-table">
            <thead><tr><th>海报</th><th>标题</th><th>频道</th><th>年份</th><th class="th-order">排序</th><th>操作</th></tr></thead>
            <tbody>
              {movies.map(movie => (
                <tr key={movie.id}>
                  <td>{movie.poster ? <img class="thumb" src={assetURL(movie.poster)} alt="" loading="lazy" /> : <span class="thumb-empty">无</span>}</td>
                  <td><strong>{movie.title}</strong><small>{movie.originalTitle}</small></td>
                  <td>{movie.channel === 'tv' ? '电视剧' : movie.channel === 'anime' ? '动漫' : '电影'}</td>
                  <td>{movie.year}</td>
                  <td class="th-order">
                    <div class="row-actions">
                      <button type="button" onClick={() => void move(movie.id, 'up')} aria-label={`上移 ${movie.title}`}>↑</button>
                      <button type="button" onClick={() => void move(movie.id, 'down')} aria-label={`下移 ${movie.title}`}>↓</button>
                    </div>
                  </td>
                  <td>
                    <div class="row-actions">
                      <button type="button" onClick={() => void request<{ movie: Record<string, unknown> }>('/api/movies/' + encodeURIComponent(movie.id)).then(data => setEditing(data.movie))}>编辑</button>
                      <button type="button" class="danger" onClick={() => void remove(movie.id, movie.title)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <nav class="catalog-pager" aria-label="影片管理分页">
          <button type="button" class="ghost-btn" disabled={page <= 1} onClick={() => void load(page - 1)}>上一页</button>
          <span aria-live="polite">{page} / {pages}</span>
          <button type="button" class="ghost-btn" disabled={page >= pages} onClick={() => void load(page + 1)}>下一页</button>
        </nav>
      </div>
      {editing ? <MovieEditor movie={editing} busy={busy} setBusy={setBusy} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} /> : null}
    </section>
  );
}

function MovieEditor({ movie, busy, setBusy, onClose, onSaved }: {
  movie: Record<string, unknown>; busy: boolean; setBusy: (value: boolean) => void;
  onClose: () => void; onSaved: () => Promise<void>;
}): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [metaQuery, setMetaQuery] = useState('');
  const [metaType, setMetaType] = useState<'movie' | 'series'>('movie');
  const [results, setResults] = useState<{ imdbId: string; name: string; year: string; poster: string; genres: string[]; rating: string }[] | null>(null);
  const [form, setForm] = useState<Record<string, string>>(() => ({
    id: String(movie.id ?? ''),
    title: String(movie.title ?? ''),
    originalTitle: String(movie.originalTitle ?? ''),
    year: String(movie.year ?? ''),
    channel: String(movie.channel ?? 'movie'),
    genres: (movie.genres as string[] | undefined)?.join('、') ?? '',
    countries: (movie.countries as string[] | undefined)?.join('、') ?? '',
    language: String(movie.language ?? ''),
    director: String(movie.director ?? ''),
    runtime: movie.runtime ? String(movie.runtime) : '',
    summary: String(movie.summary ?? ''),
    source: String(movie.source ?? ''),
    sourceUrl: String(movie.sourceUrl ?? ''),
    poster: String(movie.poster ?? ''),
    backdrop: String(movie.backdrop ?? ''),
  }));

  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const set = (key: string, value: string): void => setForm(current => ({ ...current, [key]: value }));

  const upload = async (field: 'poster' | 'backdrop', file: File | undefined): Promise<void> => {
    if (!file) return;
    const buffer = await file.arrayBuffer();
    const res = await fetch('/api/admin/upload', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: buffer });
    const data = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
    if (!res.ok || !data.path) { setError(data.error || '上传失败'); return; }
    set(field, data.path);
  };

  const searchMeta = async (): Promise<void> => {
    setResults(null);
    try {
      const data = await request<{ results: typeof results }>('/api/admin/meta/search?q=' + encodeURIComponent(metaQuery) + '&type=' + metaType);
      setResults(data.results ?? []);
    } catch (err) { setError((err as Error).message || '搜索失败'); }
  };
  const applyMeta = async (imdbId: string): Promise<void> => {
    try {
      const data = await request<{ movie: Record<string, unknown> }>('/api/admin/meta/apply', { method: 'POST', body: { imdbId, type: metaType } });
      const found = data.movie;
      setForm(current => ({
        ...current,
        title: String(found.title ?? current.title),
        year: String(found.year ?? current.year),
        channel: String(found.channel ?? current.channel),
        genres: String(found.genres ?? current.genres),
        summary: String(found.summary ?? current.summary),
        director: String(found.director ?? current.director),
        runtime: found.runtime ? String(found.runtime) : current.runtime ?? '',
        poster: String(found.poster ?? current.poster),
        source: String(found.source ?? current.source),
        sourceUrl: String(found.sourceUrl ?? current.sourceUrl),
      }));
    } catch (err) { setError((err as Error).message || '获取资料失败'); }
  };

  const save = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError(''); setBusy(true);
    try {
      await request('/api/admin/movies/save', {
        method: 'POST',
        body: {
          movie: {
            id: form.id || undefined,
            title: form.title,
            originalTitle: form.originalTitle,
            year: Number(form.year),
            channel: form.channel,
            genres: form.genres,
            countries: form.countries,
            language: form.language,
            director: form.director,
            runtime: form.runtime === '' ? undefined : Number(form.runtime),
            summary: form.summary,
            source: form.source,
            sourceUrl: form.sourceUrl,
            poster: form.poster,
            backdrop: form.backdrop,
          },
        },
      });
      store.showToast('已保存');
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally { setBusy(false); }
  };

  return (
    <dialog id="movie-dialog" ref={dialogRef} aria-label="编辑影片">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <h2 style="margin:0 0 6px;font-size:17px">{form.id ? '编辑影片' : '新增影视'}</h2>
        <p class="users-sub" style="margin:0 0 18px">可先联网获取资料自动填表，再手动修改补充。</p>
        <div class="meta-fetch">
          <label>联网获取资料（输入中文或英文片名，自动填表 + 下载海报）
            <span class="mf-row">
              <input type="text" maxLength={80} placeholder="如：星际穿越 / Interstellar" value={metaQuery} onInput={event => setMetaQuery((event.target as HTMLInputElement).value)} />
              <select value={metaType} onChange={event => setMetaType((event.target as HTMLSelectElement).value as 'movie' | 'series')}>
                <option value="movie">电影</option><option value="series">电视剧</option>
              </select>
              <button type="button" class="ghost-btn" onClick={() => void searchMeta()}>搜索</button>
            </span>
          </label>
          <div class="meta-results">
            {(results ?? []).map(item => (
              <button type="button" class="meta-item" key={item.imdbId} onClick={() => void applyMeta(item.imdbId)}>
                {item.poster ? <img src={item.poster} alt="" /> : null}
                <span>
                  <span class="mi-name">{item.name}</span>
                  <span class="mi-sub">{[item.year, ...item.genres].filter(Boolean).join(' · ')}</span>
                </span>
                <span class="mi-action">填入</span>
              </button>
            ))}
          </div>
        </div>
        <form class="movie-form" onSubmit={save} novalidate>
          <label>影片 ID（留空自动生成）<input type="text" value={form.id} onInput={e => set('id', (e.target as HTMLInputElement).value)} placeholder="如 movie:123456" /></label>
          <label>标题 *<input type="text" maxLength={100} required value={form.title} onInput={e => set('title', (e.target as HTMLInputElement).value)} /></label>
          <label>英文原名<input type="text" maxLength={150} value={form.originalTitle} onInput={e => set('originalTitle', (e.target as HTMLInputElement).value)} /></label>
          <label>年份 *<input type="number" min={1889} max={2100} required value={form.year} onInput={e => set('year', (e.target as HTMLInputElement).value)} /></label>
          <label>频道
            <select value={form.channel} onChange={e => set('channel', (e.target as HTMLSelectElement).value)}>
              <option value="movie">电影</option><option value="tv">电视剧</option><option value="anime">动漫</option>
            </select>
          </label>
          <label>类型（用顿号或逗号分隔）<input type="text" placeholder="科幻、冒险" value={form.genres} onInput={e => set('genres', (e.target as HTMLInputElement).value)} /></label>
          <label>国家 / 地区<input type="text" placeholder="美国、日本" value={form.countries} onInput={e => set('countries', (e.target as HTMLInputElement).value)} /></label>
          <label>原始语言<input type="text" maxLength={50} value={form.language} onInput={e => set('language', (e.target as HTMLInputElement).value)} /></label>
          <label>导演<input type="text" maxLength={100} value={form.director} onInput={e => set('director', (e.target as HTMLInputElement).value)} /></label>
          <label>片长（分钟）<input type="number" min={1} max={6000} value={form.runtime} onInput={e => set('runtime', (e.target as HTMLInputElement).value)} /></label>
          <label class="full">简介<textarea rows={4} maxLength={2000} value={form.summary} onInput={e => set('summary', (e.target as HTMLTextAreaElement).value)} /></label>
          <label>来源说明<input type="text" maxLength={100} placeholder="编辑整理 / Wikipedia" value={form.source} onInput={e => set('source', (e.target as HTMLInputElement).value)} /></label>
          <label>来源链接（https）<input type="url" maxLength={300} value={form.sourceUrl} onInput={e => set('sourceUrl', (e.target as HTMLInputElement).value)} /></label>
          <label class="full">海报 *
            <span class="upload-row">
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => void upload('poster', (e.target as HTMLInputElement).files?.[0])} />
              <input type="text" placeholder="assets/xxx.jpg" readOnly class="upload-path" value={form.poster} />
              {form.poster ? <img class="upload-preview" src={assetURL(form.poster)} alt="" /> : null}
            </span>
          </label>
          <label>背景图
            <span class="upload-row">
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => void upload('backdrop', (e.target as HTMLInputElement).files?.[0])} />
              <input type="text" placeholder="assets/xxx.jpg" readOnly class="upload-path" value={form.backdrop} />
              {form.backdrop ? <img class="upload-preview" src={assetURL(form.backdrop)} alt="" /> : null}
            </span>
          </label>
          {error ? <p class="form-error full" role="alert">{error}</p> : null}
          <div class="form-actions full">
            <button type="button" class="ghost-btn" onClick={onClose}>取消</button>
            <button type="submit" class="primary-btn" disabled={busy}>{busy ? '保存中…' : '保存影片'}</button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

/* ---------------- comic sources ---------------- */

interface ComicSourceRow { id: string; name: string; key: string; version: string; enabled: boolean }

function ComicSourcesTab(): JSX.Element {
  const [items, setItems] = useState<ComicSourceRow[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [check, setCheck] = useState<{ pending: boolean; completed: number; total: number; results: { id: string; name: string; ok: boolean; reason: string }[]; unavailable: unknown[]; duplicates: unknown[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async (): Promise<void> => {
    try {
      const data = await request<{ items: ComicSourceRow[] }>('/api/admin/comic/sources');
      setItems(data.items);
      setSelected(current => new Set([...current].filter(id => data.items.some(item => item.id === id))));
    } catch (err) { store.showToast((err as Error).message || '加载失败'); }
  };
  useEffect(() => { void load(); }, []);

  const setEnabled = async (ids: string[], enabled: boolean): Promise<void> => {
    if (!ids.length) return;
    setBusy(true);
    try {
      await request('/api/admin/comic/sources/enabled', { method: 'POST', body: { ids, enabled } });
      store.showToast(enabled ? '所选漫画源已启用' : '所选漫画源已关闭');
      await load();
    } catch (err) { store.showToast((err as Error).message || '操作失败'); }
    finally { setBusy(false); }
  };
  const test = async (id: string): Promise<void> => {
    try { await request('/api/admin/comic/sources/' + encodeURIComponent(id) + '/test', { method: 'POST', body: {} }); store.showToast('源可用'); }
    catch (err) { store.showToast((err as Error).message || '连接失败'); }
  };
  const remove = async (id: string, name: string): Promise<void> => {
    if (!confirm(`确认删除漫画源「${name}」？`)) return;
    await request('/api/admin/comic/sources/' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {});
    await load();
  };
  const poll = async (id: string): Promise<void> => {
    try {
      const data = await request<typeof check & { id: string; pending: boolean }>('/api/admin/comic/sources/check/' + encodeURIComponent(id));
      setCheck(data);
      if (data.pending) timer.current = setTimeout(() => void poll(id), 800);
    } catch (err) { store.showToast((err as Error).message || '获取检测进度失败'); }
  };
  const startCheck = async (): Promise<void> => {
    try {
      const data = await request<typeof check & { id: string; pending: boolean }>('/api/admin/comic/sources/check', { method: 'POST', body: {} });
      setCheck(data);
      if (data.pending) timer.current = setTimeout(() => void poll(data.id), 800);
    } catch (err) { store.showToast((err as Error).message || '启动检测失败'); }
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const all = items ?? [];
  const selectedEnabled = all.some(item => selected.has(item.id) && item.enabled);
  const selectedDisabled = all.some(item => selected.has(item.id) && !item.enabled);

  return (
    <section>
      <div class="users-card">
        <div class="movies-toolbar">
          <div>
            <h2>漫画源</h2>
            <p class="users-sub" style={{ margin: '4px 0 0' }}>导入 VeneraNext 兼容的 .js 漫画源；作品与章节按需从源读取，不写入数据库。</p>
          </div>
          <div class="row-actions" style={{ gap: '8px' }}>
            <button type="button" class="ghost-btn" onClick={() => void startCheck()}>一键测试全部源</button>
            <button type="button" class="primary-btn" onClick={() => setImportOpen(true)}>+ 导入漫画源</button>
          </div>
        </div>
        <p class="comic-check-progress" role="status" aria-live="polite">
          {check ? (check.pending ? `正在测试全部源：${check.completed} / ${check.total}，配置尚未改变。` : `检测完成：${check.completed} / ${check.total}，${check.unavailable.length} 个不可用。`) : '测试包含已停用的源；检测不会自动修改配置。'}
        </p>
        <div class="comic-source-bulk">
          <label class="comic-source-select">
            <input
              type="checkbox" checked={all.length > 0 && selected.size === all.length}
              onChange={event => setSelected((event.target as HTMLInputElement).checked ? new Set(all.map(item => item.id)) : new Set())}
            />全选源
          </label>
          <button type="button" class="ghost-btn" onClick={() => setSelected(new Set(all.filter(item => !selected.has(item.id)).map(item => item.id)))}>反选</button>
          <span role="status" aria-live="polite">已选 {selected.size} / {all.length}</span>
          <div class="row-actions">
            <button type="button" disabled={busy || !selectedDisabled} onClick={() => void setEnabled([...selected], true)}>启用所选</button>
            <button type="button" disabled={busy || !selectedEnabled} onClick={() => void setEnabled([...selected], false)}>关闭所选</button>
          </div>
        </div>
        {items === null ? (
          <div class="motion-loading" role="status"><span class="motion-mark" aria-hidden="true" /><span>正在加载…</span></div>
        ) : !items.length ? (
          <p class="users-empty">还没有导入漫画源。点右上角「+ 导入漫画源」，粘贴 VeneraNext 兼容的 .js 脚本或地址。</p>
        ) : (
          <table class="users-table">
            <thead><tr><th>选择</th><th>名称</th><th>版本</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {items.map(source => (
                <tr key={source.id}>
                  <td>
                    <input
                      type="checkbox" aria-label={`选择 ${source.name}`} checked={selected.has(source.id)}
                      onChange={event => setSelected(current => {
                        const next = new Set(current);
                        if ((event.target as HTMLInputElement).checked) next.add(source.id); else next.delete(source.id);
                        return next;
                      })}
                    />
                  </td>
                  <td><strong>{source.name}</strong><small>{source.key}</small></td>
                  <td>{source.version || '—'}</td>
                  <td><span class={'role-badge' + (source.enabled ? ' admin' : '')}>{source.enabled ? '启用' : '停用'}</span></td>
                  <td>
                    <div class="row-actions">
                      <button type="button" disabled={busy} onClick={() => void test(source.id)}>测试</button>
                      <button type="button" disabled={busy} onClick={() => void setEnabled([source.id], !source.enabled)}>{source.enabled ? '停用' : '启用'}</button>
                      <button type="button" class="danger" disabled={busy} onClick={() => void remove(source.id, source.name)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {importOpen ? <ComicSourceImport onClose={() => setImportOpen(false)} onDone={async () => { setImportOpen(false); await load(); }} /> : null}
    </section>
  );
}

function ComicSourceImport({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [script, setScript] = useState('');
  const [url, setUrl] = useState('');
  const [trusted, setTrusted] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError('');
    if (!trusted) { setError('请确认该脚本来自可信来源'); return; }
    setBusy(true);
    try {
      await request('/api/admin/comic/sources', { method: 'POST', body: { source: { name, script, scriptUrl: url, trusted } } });
      store.showToast('已导入');
      await onDone();
    } catch (err) { setError((err as Error).message || '导入失败'); }
    finally { setBusy(false); }
  };
  return (
    <dialog ref={dialogRef} aria-label="导入漫画源">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <h2 style="margin:0 0 6px;font-size:17px">导入漫画源</h2>
        <p class="users-sub" style="margin:0 0 18px">支持 VeneraNext 兼容的 .js 源脚本。只启用搜索、详情、目录和章节图片。</p>
        <form class="movie-form" onSubmit={submit} novalidate>
          <label class="full">名称（留空使用源自身名称）<input type="text" maxLength={60} value={name} onInput={e => setName((e.target as HTMLInputElement).value)} /></label>
          <label class="full">源脚本 .js<textarea rows={9} placeholder="粘贴脚本内容" value={script} onInput={e => setScript((e.target as HTMLTextAreaElement).value)} /></label>
          <label class="full">或脚本地址（二选一）<input type="url" placeholder="https://example.com/source.js" value={url} onInput={e => setUrl((e.target as HTMLInputElement).value)} /></label>
          <label class="full" style="flex-direction:row;align-items:flex-start;gap:8px">
            <input type="checkbox" checked={trusted} onChange={e => setTrusted((e.target as HTMLInputElement).checked)} style="width:auto" />
            <span>我确认该脚本来自可信来源。脚本会在服务器执行，只应导入你信任的源。</span>
          </label>
          {error ? <p class="form-error full" role="alert">{error}</p> : null}
          <div class="form-actions full">
            <button type="button" class="ghost-btn" onClick={onClose}>取消</button>
            <button type="submit" class="primary-btn" disabled={busy}>{busy ? '导入中…' : '导入'}</button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

/* ---------------- novel sources ---------------- */

interface NovelSourceRow { id: string; name: string; kind: string; engine: string; enabled: boolean; config: { rule?: { bookSourceUrl?: string }; importError?: string; warnings?: string[]; lastProbe?: { ok: boolean; error?: string } }; updatedAt: number }

function NovelSourcesTab(): JSX.Element {
  const [items, setItems] = useState<NovelSourceRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const load = async (): Promise<void> => {
    try {
      const data = await request<{ items: NovelSourceRow[] }>('/api/admin/reading/sources');
      setItems(data.items.filter(item => item.kind === 'novel'));
    } catch (err) { store.showToast((err as Error).message || '加载失败'); }
  };
  useEffect(() => { void load(); }, []);

  const toggle = async (source: NovelSourceRow): Promise<void> => {
    if (source.config.importError) { store.showToast('该书源未通过导入校验，请修正规则后重新导入'); return; }
    setBusy(true);
    try {
      await request(`/api/admin/reading/sources/${encodeURIComponent(source.id)}/enabled`, { method: 'POST', body: { enabled: !source.enabled } });
      store.showToast(source.enabled ? '已停用' : '已启用');
      await load();
    } catch (err) { store.showToast((err as Error).message || '操作失败'); }
    finally { setBusy(false); }
  };
  const test = async (source: NovelSourceRow): Promise<void> => {
    try {
      const data = await request<{ searchCount?: number; elapsedMs?: number; sampleTitles?: string[] }>(`/api/admin/reading/sources/${encodeURIComponent(source.id)}/test`, { method: 'POST', body: {} });
      const sample = data.sampleTitles?.length ? `（如 ${data.sampleTitles.slice(0, 2).join('、')}）` : '';
      store.showToast(`「${source.name}」可用：搜索到 ${data.searchCount ?? 0} 部${sample}`);
    } catch (err) { store.showToast((err as Error).message || '校验失败'); }
  };
  const remove = async (source: NovelSourceRow): Promise<void> => {
    if (!confirm(`确认删除小说源「${source.name}」？已保存的该来源阅读记录会一并移除。`)) return;
    await request(`/api/admin/reading/sources/${encodeURIComponent(source.id)}`, { method: 'DELETE' }).catch(() => {});
    await load();
  };

  return (
    <section>
      <div class="users-card">
        <div class="movies-toolbar">
          <div>
            <h2>小说源</h2>
            <p class="users-sub" style={{ margin: '4px 0 0' }}>导入阅读 3.0 / Legado 书源 JSON；搜索、目录与正文按需从源读取。同一书源地址重复导入会更新原记录。</p>
          </div>
          <div class="row-actions" style={{ gap: '8px' }}>
            <button type="button" class="ghost-btn" onClick={() => void load()}>刷新</button>
            <button type="button" class="primary-btn" onClick={() => setImportOpen(true)}>+ 导入小说源</button>
          </div>
        </div>
        {items === null ? (
          <div class="motion-loading" role="status"><span class="motion-mark" aria-hidden="true" /><span>正在加载…</span></div>
        ) : !items.length ? (
          <p class="users-empty">还没有导入小说源。点右上角「+ 导入小说源」，粘贴阅读 3.0 / Legado 书源 JSON。</p>
        ) : (
          <table class="users-table">
            <thead><tr><th>名称</th><th>引擎</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {items.map(source => (
                <tr key={source.id}>
                  <td>
                    <strong>{source.name}</strong>
                    <small>{source.config.rule?.bookSourceUrl ?? ''}</small>
                    {source.config.importError ? <p class="form-error">未通过导入校验：{source.config.importError}。需修正规则后重新导入，不能直接启用。</p> : null}
                  </td>
                  <td>{source.engine}</td>
                  <td><span class={'role-badge' + (source.enabled && !source.config.importError ? ' admin' : '')}>{source.config.importError ? '停用（规则不受支持）' : source.enabled ? '启用' : '停用'}</span></td>
                  <td>
                    <div class="row-actions">
                      <button type="button" disabled={busy} onClick={() => void test(source)}>校验规则</button>
                      <button type="button" disabled={busy || !!source.config.importError} onClick={() => void toggle(source)}>{source.enabled ? '停用' : '启用'}</button>
                      <button type="button" class="danger" disabled={busy} onClick={() => void remove(source)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {importOpen ? <NovelSourceImport onClose={() => setImportOpen(false)} onDone={async () => { setImportOpen(false); await load(); }} /> : null}
    </section>
  );
}

function NovelSourceImport({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [json, setJson] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<{ imported?: number; disabled?: number; total?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const pickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError('文件超过 2 MiB，请拆分书源合集后重试'); return; }
    setJson(await file.text());
  };
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError(''); setSummary(null);
    if (!json.trim() && !url.trim()) { setError('请粘贴书源 JSON、选择文件或填写 JSON 地址'); return; }
    if (json.trim() && url.trim()) { setError('JSON 地址与粘贴 / 文件内容请二选一'); return; }
    setBusy(true);
    try {
      const data = await request<{ imported?: number; disabled?: number; total?: number }>('/api/admin/reading/sources', {
        method: 'POST', body: url.trim() ? { legadoUrl: url.trim() } : { legado: json },
      });
      setSummary(data);
      store.showToast(`已导入 ${data.imported ?? 0} 个书源（未验证可读）`);
      await onDone();
    } catch (err) { setError((err as Error).message || '导入失败'); }
    finally { setBusy(false); }
  };
  return (
    <dialog ref={dialogRef} aria-label="导入小说源">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <h2 style="margin:0 0 6px;font-size:17px">导入小说源</h2>
        <p class="users-sub" style="margin:0 0 18px">支持阅读 3.0 / Legado 单个书源或数组合集。地址与 JSON 二选一。</p>
        <form class="movie-form" onSubmit={submit} novalidate>
          <label class="full">书源 JSON 地址<input type="url" placeholder="https://example.com/shuyuan.json" value={url} onInput={e => setUrl((e.target as HTMLInputElement).value)} /></label>
          <label class="full">或粘贴书源 JSON<textarea rows={9} value={json} onInput={e => setJson((e.target as HTMLTextAreaElement).value)} /></label>
          <label class="full">或选择文件<input type="file" accept=".json,.txt,application/json,text/plain" onChange={e => void pickFile((e.target as HTMLInputElement).files?.[0])} /></label>
          {summary ? <p class="users-sub full">共 {summary.total} 项，已导入 {summary.imported} 项，停用 {summary.disabled} 项。</p> : null}
          {error ? <p class="form-error full" role="alert">{error}</p> : null}
          <div class="form-actions full">
            <button type="button" class="ghost-btn" onClick={onClose}>取消</button>
            <button type="submit" class="primary-btn" disabled={busy}>{busy ? '导入中…' : '导入'}</button>
          </div>
        </form>
      </div>
    </dialog>
  );
}

/* ---------------- users ---------------- */

function UsersTab({ me }: { me: PublicUser }): JSX.Element {
  const [users, setUsers] = useState<PublicUser[] | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (target = page): Promise<void> => {
    try {
      const params = new URLSearchParams({ page: String(target), pageSize: '50' });
      if (query.trim()) params.set('q', query.trim());
      const data = await request<{ users: PublicUser[]; page: number; pages: number }>('/api/admin/users?' + params);
      setUsers(data.users); setPage(data.page); setPages(data.pages);
    } catch (err) { store.showToast((err as Error).message || '加载失败'); }
  };
  useEffect(() => { void load(1); }, []);

  const resetPassword = async (user: PublicUser): Promise<void> => {
    const next = prompt(`为「${user.username}」设置新密码（至少 12 位）：`);
    if (next === null) return;
    if (next.length < 12) { store.showToast('密码至少 12 位'); return; }
    try { await request('/api/admin/users/reset-password', { method: 'POST', body: { id: user.id, newPassword: next } }); store.showToast(`已重置「${user.username}」的密码`); }
    catch (err) { store.showToast((err as Error).message || '操作失败'); }
  };
  const setRole = async (user: PublicUser): Promise<void> => {
    const role = user.role === 'admin' ? 'user' : 'admin';
    if (!confirm(`确认将该用户角色改为「${role === 'admin' ? '管理员' : '普通用户'}」？`)) return;
    try { await request('/api/admin/users/set-role', { method: 'POST', body: { id: user.id, role } }); await load(); }
    catch (err) { store.showToast((err as Error).message || '操作失败'); }
  };
  const remove = async (user: PublicUser): Promise<void> => {
    if (!confirm(`确认删除用户「${user.username}」？此操作不可恢复。`)) return;
    try { await request('/api/admin/users/delete', { method: 'POST', body: { id: user.id } }); store.showToast('已删除'); await load(); }
    catch (err) { store.showToast((err as Error).message || '操作失败'); }
  };

  return (
    <section>
      <div class="users-card">
        <div class="movies-toolbar">
          <div><h2>用户列表</h2><p class="users-sub" style={{ margin: '4px 0 0' }}>创建用户在浮窗表单中完成，内置管理员不可删除。</p></div>
          <button type="button" class="primary-btn" onClick={() => setBusy(true)}>+ 新建用户</button>
        </div>
        <div class="admin-query">
          <label for="users-query">搜索</label>
          <input id="users-query" type="search" placeholder="按用户名开头搜索" maxLength={100} value={query}
            onInput={e => setQuery((e.target as HTMLInputElement).value)}
            onKeyDown={e => { if (e.key === 'Enter') void load(1); }} />
        </div>
        {users === null ? (
          <div class="motion-loading" role="status"><span class="motion-mark" aria-hidden="true" /><span>正在加载…</span></div>
        ) : (
          <table class="users-table">
            <thead><tr><th>用户名</th><th>角色</th><th>注册时间</th><th>操作</th></tr></thead>
            <tbody>
              {users.map(user => (
                <tr key={user.id}>
                  <td>
                    {user.username}
                    {user.builtin ? <span class="role-badge">内置</span> : null}
                    {user.id === me.id ? <span class="role-badge">我</span> : null}
                  </td>
                  <td><span class={'role-badge' + (user.role === 'admin' ? ' admin' : '')}>{user.role === 'admin' ? '管理员' : '普通用户'}</span></td>
                  <td>{new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(user.createdAt)}</td>
                  <td>
                    <div class="row-actions">
                      <button type="button" onClick={() => void resetPassword(user)}>重置密码</button>
                      {!user.builtin ? (
                        <button type="button" disabled={user.id === me.id} onClick={() => void setRole(user)}>{user.role === 'admin' ? '设为普通用户' : '设为管理员'}</button>
                      ) : null}
                      <button type="button" class="danger" disabled={user.builtin || user.id === me.id} onClick={() => void remove(user)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <nav class="catalog-pager" aria-label="用户管理分页">
          <button type="button" class="ghost-btn" disabled={page <= 1} onClick={() => void load(page - 1)}>上一页</button>
          <span aria-live="polite">{page} / {pages}</span>
          <button type="button" class="ghost-btn" disabled={page >= pages} onClick={() => void load(page + 1)}>下一页</button>
        </nav>
      </div>
      {busy ? <CreateUser onClose={() => setBusy(false)} onDone={async () => { setBusy(false); await load(1); }} /> : null}
    </section>
  );
}

function CreateUser({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const username = (form.querySelector('#new-username') as HTMLInputElement).value.trim();
    const password = (form.querySelector('#new-password') as HTMLInputElement).value;
    const role = (form.querySelector('#new-role') as HTMLSelectElement).value;
    setError('');
    try {
      await request('/api/admin/users', { method: 'POST', body: { username, password, role } });
      store.showToast(`已创建用户「${username}」`);
      await onDone();
    } catch (err) { setError((err as Error).message || '创建失败'); }
  };
  return (
    <dialog ref={dialogRef} aria-label="新建用户">
      <div class="auth-body">
        <button type="button" class="auth-close" aria-label="关闭" onClick={onClose}>×</button>
        <h2 style="margin:0 0 6px;font-size:17px">新建用户</h2>
        <p class="users-sub" style="margin:0 0 18px">创建后把初始密码告知对方，用户可自行修改。</p>
        <form class="movie-form" onSubmit={submit}>
          <label>用户名<input type="text" id="new-username" maxLength={24} required /></label>
          <label>初始密码（至少 12 位）<input type="password" id="new-password" minLength={12} required /></label>
          <label>角色<select id="new-role"><option value="user">普通用户</option><option value="admin">管理员</option></select></label>
          {error ? <p class="form-error full" role="alert">{error}</p> : null}
          <div class="form-actions full">
            <button type="button" class="ghost-btn" onClick={onClose}>取消</button>
            <button type="submit" class="primary-btn">创建</button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
