/** Reactive app store: route state, session, toasts, filters, and history mirror. */

import { createContext } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  EMPTY_STATE, readPageRoute, pageURL, type PageState, type PublicUser, type Media,
} from '@yingji/shared';
import { request, ApiError } from './api.js';

export interface AppState {
  route: PageState;
  detailId: string;
  user: PublicUser | null;
  authReady: boolean;
  filtersOpen: boolean;
  toast: string;
  filters: { genres: string[]; regions: string[]; languages: string[]; total: number };
  watched: { id: string; at: number }[];
}

type Listener = () => void;

class Store {
  state: AppState = {
    route: { ...EMPTY_STATE },
    detailId: '',
    user: null,
    authReady: false,
    filtersOpen: false,
    toast: '',
    filters: { genres: [], regions: [], languages: [], total: 0 },
    watched: [],
  };
  private listeners = new Set<Listener>();
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  private pendingScroll: number | null = null;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get = (): AppState => this.state;

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /* ---------- route ---------- */

  hydrateRoute(): void {
    const parsed = readPageRoute(location.href);
    this.set({ route: parsed.state, detailId: parsed.detailId });
  }

  rememberScroll(): void {
    history.replaceState({ ...(history.state ?? {}), yingjiPage: true, scrollY: window.scrollY }, '');
  }

  navigate(next: Partial<PageState>, { replace = false, detailId = '' }: { replace?: boolean; detailId?: string } = {}): void {
    const route = { ...this.state.route, ...next };
    const url = pageURL(route, { detailId });
    const changed = url !== location.pathname + location.search;
    if (changed) {
      /* Keep the outgoing entry's scroll so Back returns to the same place. */
      history.replaceState({ ...(history.state ?? {}), yingjiPage: true, scrollY: window.scrollY }, '', location.pathname + location.search);
      const method = replace ? 'replaceState' : 'pushState';
      history[method]({ yingjiPage: true, scrollY: 0 }, '', url);
      this.pendingScroll = 0;
    }
    this.set({ route, detailId });
    /* Only a real page change resets the scroll; opening a detail keeps it. */
    if (!changed || detailId) return;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }

  openDetail(id: string): void {
    if (this.state.detailId === id) return;
    const url = pageURL(this.state.route, { detailId: id });
    /* Record the list's scroll on its own entry, then push the detail entry with
       the same value so closing the detail restores the list position. */
    const y = Number(history.state?.scrollY ?? window.scrollY);
    history.replaceState({ ...(history.state ?? {}), yingjiPage: true, scrollY: y }, '', location.pathname + location.search);
    history.pushState({ yingjiPage: true, yingjiDetail: true, scrollY: y }, '', url);
    this.set({ detailId: id });
  }

  closeDetail(): void {
    if (!this.state.detailId) return;
    if (history.state?.yingjiDetail) {
      history.back();
      return;
    }
    this.set({ detailId: '' });
    history.replaceState({ yingjiPage: true, scrollY: window.scrollY }, '', pageURL(this.state.route));
  }

  syncFromLocation(): void {
    const parsed = readPageRoute(location.href);
    this.set({ route: parsed.state, detailId: parsed.detailId });
    /* Restore the scroll position recorded for this history entry. */
    const y = Number(history.state?.scrollY ?? 0);
    this.pendingScroll = y;
    const apply = (): void => {
      if (this.pendingScroll === null) return;
      window.scrollTo({ top: this.pendingScroll, behavior: 'instant' as ScrollBehavior });
    };
    requestAnimationFrame(() => requestAnimationFrame(apply));
    /* The list may still be loading; retry briefly until the height allows it. */
    let tries = 0;
    const timer = setInterval(() => {
      if (this.pendingScroll === null || tries++ > 20) { clearInterval(timer); return; }
      apply();
    }, 100);
  }

  /* ---------- session ---------- */

  async loadSession(): Promise<void> {
    try {
      const data = await request<{ user: PublicUser }>('/api/auth/me');
      this.set({ user: data.user, authReady: true });
    } catch {
      this.set({ user: null, authReady: true });
    }
  }

  async loadFilters(): Promise<void> {
    try {
      const data = await request<AppState['filters']>('/api/filters');
      this.set({ filters: data });
    } catch { /* keep empty filters */ }
  }

  /* ---------- toast ---------- */

  showToast(message: string): void {
    this.set({ toast: message });
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.set({ toast: '' }), 3000);
  }

  /* ---------- watch history ---------- */

  private watchedKey(): string {
    return this.state.user ? 'yingji.watched.v2.user.' + this.state.user.id : 'yingji.watched.v2.guest';
  }

  readLocalWatched(): { id: string; at: number }[] {
    try {
      const value = JSON.parse(localStorage.getItem(this.watchedKey()) || '[]') as unknown;
      return Array.isArray(value)
        ? (value as { id: string; at: number }[]).filter(x => typeof x?.id === 'string' && Number.isFinite(x?.at)).slice(0, 500)
        : [];
    } catch { return []; }
  }

  async loadWatched(importLocal = false): Promise<void> {
    if (!this.state.user) {
      this.set({ watched: this.readLocalWatched() });
      return;
    }
    try {
      let data = await request<{ items: { id: string; at: number }[] }>('/api/watched');
      if (importLocal) {
        const pending = this.readLocalWatched();
        if (pending.length) {
          let importId = localStorage.getItem('yingji.guest.importId');
          if (!importId) { importId = crypto.randomUUID(); localStorage.setItem('yingji.guest.importId', importId); }
          data = await request('/api/watched/import', { method: 'POST', body: { items: pending, importId } });
          localStorage.removeItem('yingji.guest.importId');
        }
      }
      this.set({ watched: data.items });
      localStorage.setItem(this.watchedKey(), JSON.stringify(data.items));
    } catch { this.set({ watched: this.readLocalWatched() }); }
  }

  async changeWatched(action: 'add' | 'remove' | 'clear', id = ''): Promise<void> {
    if (this.state.user) {
      const url = action === 'clear' ? '/api/watched' : '/api/watched/' + encodeURIComponent(id);
      const data = await request<{ items: { id: string; at: number }[] }>(url, { method: action === 'add' ? 'PUT' : 'DELETE' });
      this.set({ watched: data.items });
      return;
    }
    const current = this.state.watched;
    const next = action === 'clear'
      ? []
      : action === 'remove'
        ? current.filter(w => w.id !== id)
        : [{ id, at: Date.now() }, ...current.filter(w => w.id !== id)].slice(0, 500);
    this.set({ watched: next });
    try { localStorage.setItem(this.watchedKey(), JSON.stringify(next)); } catch { /* storage full */ }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    /* We restore scroll ourselves; the browser's automatic restore fights it. */
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    this.hydrateRoute();
    /* Give the initial entry our state shape so scroll can be recorded on it. */
    history.replaceState({ ...(history.state ?? {}), yingjiPage: true, scrollY: window.scrollY }, '');
    void this.loadFilters();
    void this.loadSession().then(() => this.loadWatched(true));
    window.addEventListener('popstate', () => this.syncFromLocation());
    /* Record the current scroll on every entry so Back can restore it.
       Ignore the programmatic scrolls issued while restoring. */
    window.addEventListener('scroll', () => {
      if (this.pendingScroll !== null && Math.abs(window.scrollY - this.pendingScroll) < 4) { this.pendingScroll = null; }
      if (history.state?.yingjiPage) history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
      else history.replaceState({ ...(history.state ?? {}), yingjiPage: true, scrollY: window.scrollY }, '');
    }, { passive: true });
  }
}

export const store = new Store();

export const StoreContext = createContext(store);

export function useStore(): AppState {
  const instance = useContext(StoreContext);
  const [state, setState] = useState(instance.get());
  useEffect(() => instance.subscribe(() => setState(instance.get())), [instance]);
  return state;
}

export function useActions() {
  const instance = useContext(StoreContext);
  const navigate = useCallback((next: Partial<PageState>, opts?: { replace?: boolean; detailId?: string }) => instance.navigate(next, opts), [instance]);
  const openDetail = useCallback((id: string) => instance.openDetail(id), [instance]);
  const closeDetail = useCallback(() => instance.closeDetail(), [instance]);
  const toast = useCallback((message: string) => instance.showToast(message), [instance]);
  return useMemo(() => ({ navigate, openDetail, closeDetail, toast, store: instance }), [navigate, openDetail, closeDetail, toast, instance]);
}

/** Small fetch hook with abort + loading/error state. */
export function useFetch<T>(key: string | null, loader: (signal: AbortSignal) => Promise<T>): {
  data: T | null; error: Error | null; loading: boolean; reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(!!key);
  const [tick, setTick] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    if (!key) { setData(null); setLoading(false); setError(null); return; }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    loaderRef.current(controller.signal)
      .then(value => { if (!controller.signal.aborted) { setData(value); setLoading(false); } })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 0) return;
        setError(err as Error);
        setLoading(false);
      });
    return () => controller.abort();
  }, [key, tick]);

  return { data, error, loading, reload: () => setTick(t => t + 1) };
}

export function mediaFromRoute(route: PageState): Media {
  return route.media;
}
