/** Comic/novel discovery, category browsing, search, and personal shelves. */

import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  COMIC_GENRE_FALLBACK, MEDIA_LIBS, NOVEL_GENRES, detailURL, pageURL,
  type ComicShelfIndex, type ComicSource, type PageState, type Work,
} from '@yingji/shared';
import { request } from '../api.js';
import { useActions, useStore } from '../store.js';
import { PosterCard, SkeletonRow, useDragScroll } from '../components.js';
import { readingCardMeta } from '../reading-state.js';

export function ReadingPage({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element {
  const isHome = route.view === 'discover' && !route.q.trim() && !route.genre;
  useEffect(() => {
    document.body.classList.add('media-page');
    document.body.classList.toggle('comic-home', isHome);
    return () => { document.body.classList.remove('media-page', 'comic-home'); };
  }, [isHome]);

  return (
    <section class="media-home">
      <ReadingFilters route={route} kind={kind} />
      {isHome
        ? <ReadingHome route={route} kind={kind} />
        : <ReadingResults route={route} kind={kind} />}
    </section>
  );
}

/* ---------------- sources & genres ---------------- */

const sourceCache = new Map<string, ComicSource[]>();

function useSources(kind: 'comic' | 'novel'): ComicSource[] {
  const [sources, setSources] = useState<ComicSource[]>(sourceCache.get(kind) ?? []);
  useEffect(() => {
    if (sourceCache.has(kind)) return;
    const controller = new AbortController();
    request<{ items: ComicSource[] }>(kind === 'comic' ? '/api/comic/sources' : '/api/novel/sources', { signal: controller.signal })
      .then(data => { sourceCache.set(kind, data.items); if (!controller.signal.aborted) setSources(data.items); })
      .catch(() => { if (!controller.signal.aborted) setSources([]); });
    return () => controller.abort();
  }, [kind]);
  return sources;
}

function useGenres(kind: 'comic' | 'novel', source: string): string[] {
  const [genres, setGenres] = useState<string[]>(kind === 'novel' ? [...NOVEL_GENRES] : []);
  useEffect(() => {
    if (kind === 'novel') { setGenres([...NOVEL_GENRES]); return; }
    const controller = new AbortController();
    request<ComicShelfIndex>('/api/comic/shelves' + (source ? `?source=${encodeURIComponent(source)}` : ''), { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const list = (data.shelves ?? []).map(item => item.genre).filter(genre => genre !== '__all__');
        setGenres(list.length ? list : [...COMIC_GENRE_FALLBACK]);
      })
      .catch(() => { if (!controller.signal.aborted) setGenres([...COMIC_GENRE_FALLBACK]); });
    return () => controller.abort();
  }, [kind, source]);
  return genres;
}

function ReadingFilters({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element {
  const { navigate } = useActions();
  const { filtersOpen } = useStore();
  const sources = useSources(kind);
  const genres = useGenres(kind, route.source);
  const { ref } = useDragScroll<HTMLDivElement>();
  const chip = (key: 'source' | 'genre', value: string, label: string): JSX.Element => (
    <button
      key={key + value}
      class={'filter-chip' + (route[key] === value ? ' selected' : '')}
      aria-pressed={route[key] === value}
      onClick={() => navigate({ [key]: value, view: value || route.q ? 'categories' : 'discover' } as Partial<PageState>)}
    >{label}</button>
  );
  if (!filtersOpen) return <></>;
  return (
    <div class="filter-panel comic-filter-panel" role="group" aria-label="筛选">
      <div class="filter-row">
        <span class="filter-label">来源</span>
        <div class="filter-options comic-category-options" ref={ref} data-drag-scroll role="group" aria-label={`按${MEDIA_LIBS[kind].name}源筛选`}>
          {chip('source', '', '全部源')}
          {sources.map(source => chip('source', source.id, source.name))}
        </div>
      </div>
      <div class="filter-row">
        <span class="filter-label">题材</span>
        <div class="filter-options comic-category-options" ref={ref} data-drag-scroll role="group" aria-label={`按${MEDIA_LIBS[kind].name}题材筛选`}>
          {chip('genre', '', kind === 'comic' ? '不限类型' : '不限题材')}
          {genres.map(genre => chip('genre', genre, genre))}
        </div>
      </div>
    </div>
  );
}

/* ---------------- home: random + personal + genre shelves ---------------- */

function ReadingHome({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element {
  const { navigate } = useActions();
  return (
    <>
      <RandomShelf route={route} kind={kind} />
      {!route.source && <PersonalShelves kind={kind} route={route} />}
      <GenreShelves route={route} kind={kind} />
      <div class="scroll-status" role="status">已经到底了</div>
      <button class="sr-only" onClick={() => navigate({ view: 'categories' })}>全部作品</button>
    </>
  );
}

function RandomShelf({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element | null {
  const [items, setItems] = useState<Work[] | null>(null);
  const [paused, setPaused] = useState(false);
  const [offset, setOffset] = useState(0);
  const rowRef = useRef<HTMLDivElement>(null);
  const { openDetail } = useActions();
  const { ref } = useDragScroll<HTMLDivElement>();

  const load = (fresh = false): void => {
    const controller = new AbortController();
    setItems(null);
    const url = kind === 'comic'
      ? '/api/comic/random' + (route.source ? `?source=${encodeURIComponent(route.source)}` : '')
      : '/api/novel/browse?pageSize=24' + (route.source ? `&source=${encodeURIComponent(route.source)}` : '');
    request<{ items: Work[] }>(url, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setItems(data.items ?? []); })
      .catch(() => { if (!controller.signal.aborted) setItems([]); });
    void fresh;
  };
  useEffect(() => { load(); }, [kind, route.source]);

  /* Marquee: continuous horizontal drift, paused on hover/focus/manual. */
  useEffect(() => {
    if (paused || !items?.length) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const row = rowRef.current;
    if (!row) return;
    let frame = 0;
    let last = 0;
    const step = (time: number): void => {
      if (last) setOffset(value => (value + Math.min(time - last, 64) * 0.028) % Math.max(1, row.scrollWidth));
      last = time;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [paused, items]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row || !offset) return;
    row.scrollLeft = offset;
  }, [offset]);

  if (items && !items.length) return null;
  return (
    <section class="shelf-section" aria-label="随机推荐">
      <div class="shelf-heading">
        <h2>随机推荐</h2>
        <div class="comic-random-actions">
          <button class="filter-chip" type="button" aria-pressed={paused} onClick={() => setPaused(p => !p)}>{paused ? '继续' : '暂停'}</button>
          <button class="filter-chip" type="button" onClick={() => load(true)}>换一批</button>
        </div>
      </div>
      <div class="poster-row" ref={(element) => { ref(element); (rowRef as { current: HTMLDivElement | null }).current = element; }} data-drag-scroll role="group" aria-label="随机推荐">
        {(items ?? Array.from({ length: 8 }, () => null)).map((work, index) => work ? (
          <PosterCard key={work.id} movie={work} index={index} href={detailURL(work, route)} reading={readingCardMeta(work)} />
        ) : <div class="movie-card skeleton-card" aria-hidden="true" key={'s' + index}><div /><span /><small /></div>)}
      </div>
      <button class="sr-only" onClick={() => items?.[0] && openDetail(items[0].id)}>打开推荐</button>
    </section>
  );
}

function PersonalShelves({ kind, route }: { kind: 'comic' | 'novel'; route: PageState }): JSX.Element {
  const { user } = useStore();
  const [history, setHistory] = useState<Work[] | null>(null);
  const [favorites, setFavorites] = useState<Work[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      try {
        const [h, f] = await Promise.all([
          request<{ items: Work[] }>(`/api/reading/library?kind=${kind}`, { signal: controller.signal }),
          request<{ items: Work[] }>(`/api/reading/library?kind=${kind}&favorite=true`, { signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        setHistory(h.items.filter(work => work.channel === kind).slice(0, 20));
        setFavorites(f.items.filter(work => work.channel === kind).slice(0, 20));
      } catch {
        if (!controller.signal.aborted) { setHistory([]); setFavorites([]); }
      }
    };
    void load();
    return () => controller.abort();
  }, [kind, user?.id]);

  const empty = (text: string): JSX.Element => (
    <p class="reading-home-empty">{text}{!user ? '当前为访客，记录仅保存在此浏览器；登录后可随账号保存。' : ''}</p>
  );
  return (
    <>
      <section class="shelf-section" aria-label="历史记录">
        <div class="shelf-heading">
          <h2>历史记录</h2>
          <a class="shelf-view-all" href={pageURL({ ...route, view: 'history', q: '', genre: '', source: '' })}>查看全部</a>
        </div>
        <div class="poster-row" data-drag-scroll role="group" aria-label="历史记录">
          {history === null || !history.length
            ? <SkeletonRow count={5} />
            : history.map((work, index) => <PosterCard key={work.id} movie={work} index={index} href={detailURL(work, route)} reading={readingCardMeta(work)} />)}
        </div>
        {history !== null && !history.length ? empty(`还没有阅读记录，打开${MEDIA_LIBS[kind].name}详情后会自动记录。`) : null}
      </section>
      <section class="shelf-section" aria-label="我的收藏">
        <div class="shelf-heading">
          <h2>我的收藏</h2>
          <a class="shelf-view-all" href={pageURL({ ...route, view: 'favorites', q: '', genre: '', source: '' })}>查看全部</a>
        </div>
        <div class="poster-row" data-drag-scroll role="group" aria-label="我的收藏">
          {favorites === null || !favorites.length
            ? <SkeletonRow count={5} />
            : favorites.map((work, index) => <PosterCard key={work.id} movie={work} index={index} href={detailURL(work, route)} reading={readingCardMeta(work)} />)}
        </div>
        {favorites !== null && !favorites.length ? empty(`还没有收藏，喜欢的${MEDIA_LIBS[kind].name}可以在详情中收藏。`) : null}
      </section>
    </>
  );
}

function GenreShelves({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element {
  const genres = useGenres(kind, route.source);
  const genreKey = genres.join('|');
  const [loaded, setLoaded] = useState<Record<string, Work[] | 'error'>>({});

  const loadedRef = useRef<Record<string, Work[] | 'error'>>({});
  loadedRef.current = loaded;
  const inflight = useRef(new Set<string>());
  const [index, setIndex] = useState<ComicShelfIndex | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const { ref } = useDragScroll<HTMLDivElement>();

  useEffect(() => {
    if (kind !== 'comic') return;
    const controller = new AbortController();
    request<ComicShelfIndex>('/api/comic/shelves' + (route.source ? `?source=${encodeURIComponent(route.source)}` : ''), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setIndex(data); })
      .catch(() => { /* keep the fallback list */ });
    return () => controller.abort();
  }, [kind, route.source]);

  useEffect(() => {
    if (!genres.length) return;
    const controller = new AbortController();
    let cancelled = false;
    const fetchShelf = async (genre: string): Promise<void> => {
      if (inflight.current.has(genre)) return;
      inflight.current.add(genre);
      try {
        const url = kind === 'comic'
          ? `/api/comic/shelves?genre=${encodeURIComponent(genre)}${route.source ? `&source=${encodeURIComponent(route.source)}` : ''}`
          : `/api/novel/shelves?genre=${encodeURIComponent(genre)}${route.source ? `&source=${encodeURIComponent(route.source)}` : ''}`;
        const data = await request<{ items: Work[] }>(url, { signal: controller.signal });
        if (!cancelled) setLoaded(current => ({ ...current, [genre]: data.items ?? [] }));
      } catch {
        if (!cancelled) setLoaded(current => ({ ...current, [genre]: 'error' }));
      } finally {
        inflight.current.delete(genre);
      }
    };
    /* First three shelves immediately; the rest when they approach the viewport.
       A scroll handler (not IntersectionObserver) keeps the first paint from
       enqueueing 150+ requests while still filling as the reader scrolls. */
    for (const genre of genres.slice(0, 3)) void fetchShelf(genre);
    const onScroll = (): void => {
      const nodes = [...document.querySelectorAll<HTMLElement>('[data-shelf-genre]')];
      let started = 0;
      for (const node of nodes) {
        if (started >= 2) break;
        const genre = node.getAttribute('data-shelf-genre') ?? '';
        if (!genre || loadedRef.current[genre] !== undefined || inflight.current.has(genre)) continue;
        if (node.getBoundingClientRect().top > window.innerHeight + 900) continue;
        started++;
        void fetchShelf(genre);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    requestAnimationFrame(onScroll);
    return () => {
      cancelled = true;
      controller.abort();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [genreKey, kind, route.source]);

  if (!genres.length) return <p class="reading-home-empty">{kind === 'comic' ? '题材货架正在准备中，稍后会自动更新。' : '还没有可用的小说来源。'}</p>;
  const visible = genres;
  return (
    <div ref={() => { void sentinel; }}>
      {visible.map(genre => {
        const items = loaded[genre];
        return (
          <section class="shelf-section" data-shelf-genre={genre} key={genre} aria-label={genre}>
            <div class="shelf-heading">
              <a class="shelf-title-link" href={pageURL({ ...route, view: 'categories', genre, q: '' })}><h2>{genre}</h2></a>
              <a class="shelf-view-all" href={pageURL({ ...route, view: 'categories', genre, q: '' })}>查看全部</a>
            </div>
            <div class="poster-row" ref={ref} data-drag-scroll role="group" aria-label={genre}>
              {items === undefined ? <SkeletonRow count={12} />
                : items === 'error' ? (
                  <p class="reading-home-empty">
                    来源暂时不可用
                    <button class="filter-chip" type="button" onClick={() => setLoaded(current => { const next = { ...current }; delete next[genre]; return next; })}>重试</button>
                  </p>
                ) : items.length
                  ? items.map((work, index) => <PosterCard key={work.id} movie={work} index={index} href={detailURL(work, route)} reading={readingCardMeta(work)} />)
                  : null}
            </div>
          </section>
        );
      })}
      {index?.stale ? <p class="reading-home-empty">题材货架正在准备中，稍后会自动更新。</p> : null}
    </div>
  );
}

/* ---------------- results: search / category / personal lists ---------------- */

function ReadingResults({ route, kind }: { route: PageState; kind: 'comic' | 'novel' }): JSX.Element {
  const { navigate } = useActions();
  const personal = route.view === 'history' || route.view === 'favorites';
  const [items, setItems] = useState<Work[] | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const key = useMemo(() => JSON.stringify([route.q, route.genre, route.source, route.view, kind]), [route.q, route.genre, route.source, route.view, kind]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    setItems(null); setError(''); setNote(''); setPending(false);
    const run = async (): Promise<void> => {
      try {
        if (personal) {
          const data = await request<{ items: Work[] }>(`/api/reading/library?kind=${kind}${route.view === 'favorites' ? '&favorite=true' : ''}`, { signal: controller.signal });
          if (!stopped) setItems(data.items.filter(work => work.channel === kind));
          return;
        }
        if (route.q.trim()) {
          if (kind === 'novel') {
            const data = await request<{ items: Work[]; errors: string[]; warnings: string[] }>(`/api/novel/search?q=${encodeURIComponent(route.q)}${route.source ? `&source=${encodeURIComponent(route.source)}` : ''}`, { signal: controller.signal });
            if (stopped) return;
            setItems(data.items);
            if (!data.items.length && data.errors.length) setError(`来源暂时不可用：${data.errors[0]}`);
            else if (data.warnings.length) setNote(data.warnings.join('；'));
            return;
          }
          await pollComicSearch();
          return;
        }
        /* category browse (comic) or genre shelves (novel) */
        if (kind === 'novel') {
          const data = await request<{ items: Work[]; errors: string[] }>(`/api/novel/shelves?genre=${encodeURIComponent(route.genre)}${route.source ? `&source=${encodeURIComponent(route.source)}` : ''}`, { signal: controller.signal });
          if (stopped) return;
          setItems(data.items);
          if (!data.items.length && data.errors.length) setError(`来源暂时不可用：${data.errors[0]}`);
          return;
        }
        await pollComicBrowse();
      } catch (err) {
        if (stopped || controller.signal.aborted) return;
        setError((err as Error).message || '加载失败，请重试');
        setItems([]);
      }
    };

    const pollComicSearch = async (): Promise<void> => {
      let rounds = 0;
      for (;;) {
        const params = new URLSearchParams({ q: route.q, progressive: '1' });
        if (route.source) params.set('source', route.source);
        if (route.genre) params.set('genre', route.genre);
        const data = await request<{ items: Work[]; errors: string[]; warnings: string[]; pending: boolean; completed: number; total: number }>('/api/comic/search?' + params, { signal: controller.signal });
        if (stopped) return;
        setItems(data.items);
        setPending(!!data.pending);
        setNote(data.pending ? `其余 ${data.completed}/${data.total} 个源仍在补充…` : data.errors.length ? `${data.errors.length} 个源暂不可用` : '');
        if (!data.pending) {
          if (!data.items.length) setError(data.errors.length ? `没有搜到结果：${data.errors.join('；')}` : '');
          return;
        }
        rounds++;
        await new Promise<void>(resolve => { timer.current = setTimeout(resolve, rounds < 2 ? 400 : rounds < 6 ? 800 : 1200); });
      }
    };

    const pollComicBrowse = async (): Promise<void> => {
      let cursor: string | null = null;
      const collected: Work[] = [];
      let rounds = 0;
      for (;;) {
        const params = new URLSearchParams({ pageSize: '24', progressive: '1' });
        if (route.source) params.set('source', route.source);
        if (route.genre) params.set('genre', route.genre); else params.set('all', '1');
        if (cursor) params.set('cursor', cursor);
        const data = await request<{ items: Work[]; errors: string[]; hasMore: boolean; nextCursor: string | null; pending?: boolean; pollCursor?: string }>('/api/comic/browse?' + params, { signal: controller.signal });
        if (stopped) return;
        const seen = new Set(collected.map(work => work.id));
        for (const work of data.items) if (!seen.has(work.id)) { collected.push(work); seen.add(work.id); }
        setItems([...collected]);
        setPending(!!data.pending);
        setNote(data.pending ? '其余来源仍在加载…' : '');
        if (!data.pending) { if (!collected.length && data.errors.length) setError('暂时没有可用的源推荐，请重试或选择其他源。'); return; }
        cursor = data.pollCursor ?? null;
        rounds++;
        if (rounds > 8) return;
        await new Promise<void>(resolve => { timer.current = setTimeout(resolve, 400); });
      }
    };

    void run();
    return () => { stopped = true; controller.abort(); if (timer.current) clearTimeout(timer.current); };
  }, [key, personal, kind, route.q, route.genre, route.source, route.view]);

  const title = personal
    ? route.view === 'history' ? '历史记录' : '我的收藏'
    : route.q.trim() ? '搜索结果' : route.genre ? `${route.genre} · ${MEDIA_LIBS[kind].name}` : '全部作品';

  return (
    <>
      <section class="shelf-section" aria-label={title}>
        <div class="shelf-heading">
          <h2>{title}</h2>
          <span class="shelf-view-all" role="status">{note || (items ? `${items.length} 部` : '')}</span>
        </div>
        <div class="comic-result-grid" aria-busy={pending || items === null}>
          {items === null ? <SkeletonRow count={12} />
            : items.map((work, index) => <PosterCard key={work.id} movie={work} index={index} href={detailURL(work, route)} reading={readingCardMeta(work)} showHistory={route.view === 'history'} />)}
        </div>
        {items !== null && !items.length && (
          <div class="reading-empty">
            <p>{error || (personal
              ? route.view === 'history' ? '还没有阅读记录，打开作品详情后会自动记录。' : '还没有收藏，喜欢的作品可以在详情中收藏。'
              : '没有找到匹配的作品。')}</p>
            {error && <button class="btn btn-info" onClick={() => navigate({ q: route.q })}>重试</button>}
          </div>
        )}
        {items !== null && items.length > 0 && error ? <p class="reading-home-empty">{error}</p> : null}
      </section>
    </>
  );
}
