/** Header: channel wheel, search, filter toggle, auth entry. Mirrors index.html + auth-ui.js. */

import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { MEDIA_LIBS, type Media, type PageState } from '@yingji/shared';
import { useActions, useStore, store } from './store.js';
import { Icon } from './components.js';
import { AuthDialog, UserMenu } from './auth.js';

const LIB_ORDER: Media[] = ['movie', 'comic', 'novel'];

export function Header(): JSX.Element {
  const { route, user } = useStore();
  const { navigate } = useActions();
  const [search, setSearch] = useState(route.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setSearch(route.q); }, [route.q]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const commitSearch = (value: string): void => {
    const q = value.slice(0, 100);
    navigate({ q, view: q.trim() ? 'categories' : route.view });
  };

  const onInput = (value: string): void => {
    setSearch(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => commitSearch(value), 220);
  };

  const toggleFilters = (): void => {
    if (route.view === 'discover' && !route.q.trim()) {
      navigate({ view: 'categories' });
      setFiltersOpen(true);
      store.set({ filtersOpen: true });
      return;
    }
    setFiltersOpen(open => !open);
    store.set({ filtersOpen: !filtersOpen });
  };

  return (
    <>
      <a class="skip-link" href="#library">跳至电影库</a>
      <header class="site-header">
        <div class="header-spacer" aria-hidden="true" />
        <div class="header-center">
          <nav class="top-nav" aria-label="主导航">
            <MediaWheel current={route.media} onSelect={media => navigate({ ...emptyFor(media), media })} />
          </nav>
          <form
            class="search-box"
            role="search"
            onSubmit={(event) => { event.preventDefault(); if (searchTimer.current) clearTimeout(searchTimer.current); commitSearch(search); }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
            </svg>
            <input
              ref={searchRef}
              id="search"
              aria-label={placeholder(route.media)}
              placeholder={placeholder(route.media)}
              autocomplete="off"
              maxLength={100}
              value={search}
              onInput={event => onInput((event.target as HTMLInputElement).value)}
            />
            {search && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => { setSearch(''); commitSearch(''); searchRef.current?.focus(); }}
              >×</button>
            )}
            <button
              type="button"
              class={'filter-toggle' + (filtersOpen ? ' open' : '')}
              aria-label="展开或收起筛选"
              aria-expanded={filtersOpen}
              onClick={toggleFilters}
            >
              <Icon name="expand_more" />
            </button>
          </form>
          {user ? <UserMenu user={user} /> : <button type="button" class="login-btn" id="login-btn" onClick={() => setAuthOpen(true)}>登录</button>}
        </div>
        <div class="header-spacer" aria-hidden="true" />
      </header>
      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
}

function placeholder(media: Media): string {
  return media === 'comic' ? '搜索漫画、作者' : media === 'novel' ? '搜索小说、作者' : '搜索电影、英文名、导演';
}

export function emptyFor(media: Media): Partial<PageState> {
  return { media, view: 'discover', q: '', channel: '', genre: '', region: '', year: '', language: '', sort: 'curated', source: '' };
}

/** Long-press channel wheel: the button extends downward into a glass list. */
function MediaWheel({ current, onSelect }: { current: Media; onSelect: (media: Media) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(-1);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppress = useRef(false);
  const lastY = useRef(0);

  const order = LIB_ORDER.filter(key => key !== current);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('click', onDoc);
    return () => document.removeEventListener('click', onDoc);
  }, [open]);

  const indexFromY = (clientY: number): number => {
    const items = btnRef.current?.querySelectorAll('.media-wheel-item');
    const first = items?.[0]?.getBoundingClientRect();
    if (!first) return -1;
    const index = Math.floor((clientY - first.top) / 42);
    return index >= 0 && index < items!.length ? index : -1;
  };

  const commit = (): void => {
    const index = hover;
    setOpen(false);
    setHover(-1);
    if (index >= 0 && order[index]) onSelect(order[index]!);
  };

  return (
    <span class="media-picker-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        class={'emby-tab-button media-picker-btn' + (open ? ' wheel-active' : '')}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`媒体库：${MEDIA_LIBS[current].name}（短按进入，长按拖动选择）`}
        onPointerDown={event => {
          if (event.button !== 0 && event.pointerType === 'mouse') return;
          event.preventDefault();
          lastY.current = event.clientY;
          try { btnRef.current?.setPointerCapture(event.pointerId); } catch { /* ignore */ }
          if (holdTimer.current) clearTimeout(holdTimer.current);
          holdTimer.current = setTimeout(() => { suppress.current = true; setOpen(true); setHover(indexFromY(lastY.current)); }, 280);
        }}
        onPointerMove={event => {
          lastY.current = event.clientY;
          if (open) setHover(indexFromY(event.clientY));
        }}
        onPointerUp={() => { if (holdTimer.current) clearTimeout(holdTimer.current); if (open) commit(); }}
        onPointerCancel={() => { if (holdTimer.current) clearTimeout(holdTimer.current); if (open) commit(); }}
        onClick={() => {
          if (suppress.current) { suppress.current = false; return; }
          if (open) return;
          onSelect(current);
        }}
      >
        <span class="mp-label">
          <Icon name={MEDIA_LIBS[current].icon} />
          {MEDIA_LIBS[current].name}
          <span class="mp-hint material-icons-round" aria-hidden="true">swap_vert</span>
        </span>
        {order.map((key, index) => (
          <div class={'media-wheel-item' + (hover === index ? ' hover' : '')} role="option" key={key} aria-selected={hover === index}>
            <Icon name={MEDIA_LIBS[key].icon} />
            {MEDIA_LIBS[key].name}
          </div>
        ))}
      </button>
    </span>
  );
}
