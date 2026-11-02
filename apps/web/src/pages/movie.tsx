/** Movie channel: spotlight home, category grid, history, search. */

import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CHANNEL_NAMES, LANGUAGE_ORDER, REGION_ORDER, YEAR_PRESETS, detailURL, libraryQuery, pageURL,
  type Card, type Filters, type HomeData, type PageState,
} from '@yingji/shared';
import { request } from '../api.js';
import { store, useActions, useStore } from '../store.js';
import { assetURL, Icon, LoadingLine, PosterCard, SkeletonGrid, SkeletonRow, useDragScroll } from '../components.js';

const SORTS: { key: string; label: string }[] = [
  { key: 'curated', label: '精选' },
  { key: 'newest', label: '按最新' },
  { key: 'title', label: '按片名' },
];

export function MoviePage({ route }: { route: PageState }): JSX.Element {
  const isDiscover = route.view === 'discover' && !route.q.trim();
  return isDiscover ? <MovieHome route={route} /> : <MovieLibrary route={route} />;
}

/* ---------------- home ---------------- */

function MovieHome({ route }: { route: PageState }): JSX.Element {
  const [home, setHome] = useState<HomeData | null>(null);
  const [error, setError] = useState<string>('');
  const [heroIndex, setHeroIndex] = useState(0);
  const [historyItems, setHistoryItems] = useState<Card[]>([]);
  const [paused, setPaused] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const { watched } = useStore();
  const { openDetail } = useActions();
  const heroList = home?.hero ?? [];
  const watchedIds = useMemo(() => new Set(watched.map(w => w.id)), [watched]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    request<HomeData>('/api/home', { signal: controller.signal })
      .then(setHome)
      .catch((err: unknown) => { if (!controller.signal.aborted) setError((err as Error).message || '加载失败'); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!watched.length) { setHistoryItems([]); return; }
    const controller = new AbortController();
    request<{ items: Card[] }>('/api/movies/lookup', { method: 'POST', body: { ids: watched.map(w => w.id) }, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setHistoryItems(data.items); })
      .catch(() => { if (!controller.signal.aborted) setHistoryItems([]); });
    return () => controller.abort();
  }, [watched]);

  useEffect(() => {
    if (paused || !heroList.length) return;
    const timer = setTimeout(() => setHeroIndex(i => (i + 1) % heroList.length), 8000);
    return () => clearTimeout(timer);
  }, [heroIndex, paused, heroList.length]);

  useEffect(() => {
    document.body.classList.add('cinema-home');
    return () => document.body.classList.remove('cinema-home');
  }, []);

  const hero = heroList[heroIndex] ?? null;
  const backdrop = hero ? hero.backdrop || hero.poster : '';

  return (
    <>
      <section class="spotlight" aria-label="精选电影">
        <div class="backdrop" aria-hidden="true">
          {backdrop ? <img src={assetURL(backdrop)} alt="" fetchPriority="high" /> : null}
        </div>
        <div class="hero-shade" aria-hidden="true" />
        <div class="content">
          {hero ? (
            <>
              <h1>{hero.title}</h1>
              <div class="meta">
                {[hero.year, ...hero.genres.slice(0, 2), `${hero.runtime} 分钟`].filter(Boolean).map(value => (
                  <span class="meta-pill" key={String(value)}>{value}</span>
                ))}
              </div>
              <p class="plot">{hero.summary}</p>
              <div class="buttons">
                <button class="btn btn-play" onClick={() => openDetail(hero.id)}>
                  <Icon name="info_outline" />查看详情
                </button>
                <button class="round-btn" aria-label="下一部精选电影" onClick={() => setHeroIndex(i => (i + 1) % heroList.length)}>→</button>
              </div>
            </>
          ) : (
            <LoadingLine text="正在整理片库…" />
          )}
        </div>
        {heroList.length > 0 && (
          <div class="hero-controls">
            <div class="carousel-dots" aria-label="切换精选电影">
              {heroList.map((item, index) => (
                <button
                  key={item.id}
                  class={'hero-dot' + (index === heroIndex ? ' active' : '')}
                  data-slide={index}
                  aria-label={`精选电影：${item.title}`}
                  aria-pressed={index === heroIndex}
                  onClick={() => setHeroIndex(index)}
                />
              ))}
            </div>
            <button
              class="carousel-pause"
              aria-label={paused ? '播放精选轮播' : '暂停精选轮播'}
              aria-pressed={paused}
              onClick={() => setPaused(p => !p)}
            >
              <Icon name={paused ? 'play_arrow' : 'pause'} />
            </button>
          </div>
        )}
      </section>

      <section class="home-shelves" aria-label="影视海报列表">
        {error ? (
          <div class="scroll-status" role="status">
            <span>{error}</span>
            <button class="text-button" onClick={() => location.reload()}>重试加载</button>
          </div>
        ) : home ? (
          <>
            <Shelf
              name="历史记录"
              href={pageURL({ ...route, view: 'history', q: '' })}
              items={historyItems}
              watchedIds={watchedIds}
              route={route}
              emptyText="还没有浏览记录。"
            />
            {home.shelves.map(shelf => (
              <Shelf
                key={shelf.id}
                name={shelf.name}
                href={pageURL({ ...route, view: 'categories', channel: shelf.channel ?? '', genre: shelf.genre ?? '', q: '' })}
                items={shelf.items}
                watchedIds={watchedIds}
                route={route}
              />
            ))}
            <div class="scroll-status" role="status">已经到底了</div>
          </>
        ) : (
          <div class="shelf-section">
            <div class="shelf-heading"><h2>电影</h2></div>
            <div class="poster-row">{<SkeletonRow />}</div>
          </div>
        )}
      </section>
    </>
  );
}

function Shelf({ name, href, items, watchedIds, route, emptyText = '还没有浏览记录。' }: { name: string; href: string; items: Card[]; watchedIds: Set<string>; route: PageState; emptyText?: string }): JSX.Element {
  const { ref } = useDragScroll<HTMLDivElement>();
  return (
    <section class="shelf-section" aria-label={name}>
      <div class="shelf-heading">
        <a class="shelf-title-link" href={href}><h2>{name}</h2></a>
        <a class="shelf-view-all" href={href} aria-label={`查看全部${name}`}>查看全部</a>
      </div>
      <div class="poster-row" ref={ref} data-drag-scroll role="group" aria-label={`${name}海报列表`}>
        {items.length
          ? items.map((item, index) => (
            <PosterCard
              key={item.id}
              movie={item}
              index={index}
              href={detailURL(item, route)}
              watched={watchedIds.has(item.id)}
            />
          ))
          : <p class="shelf-empty">{emptyText}</p>}
      </div>
    </section>
  );
}

/* ---------------- library / history / search ---------------- */

function MovieLibrary({ route }: { route: PageState }): JSX.Element {
  const isHistory = route.view === 'history';
  const { watched, filters, user } = useStore();
  const { navigate, toast } = useActions();
  const [items, setItems] = useState<Card[] | null>(null);
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [historyMovies, setHistoryMovies] = useState<Card[] | null>(null);
  const requestKey = useMemo(() => JSON.stringify(route), [route]);
  const lastKey = useRef('');

  /* history: resolve watched ids to cards */
  useEffect(() => {
    if (!isHistory) return;
    if (!watched.length) { setHistoryMovies([]); return; }
    const controller = new AbortController();
    request<{ items: Card[] }>('/api/movies/lookup', { method: 'POST', body: { ids: watched.map(w => w.id) }, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setHistoryMovies(data.items); })
      .catch(() => { if (!controller.signal.aborted) setHistoryMovies([]); });
    return () => controller.abort();
  }, [isHistory, watched]);

  useEffect(() => {
    if (isHistory) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const query = libraryQuery(route);
    if (!route.channel) query.set('channels', 'movie,tv,anime');
    request<{ items: Card[] }>('/api/movies?' + query.toString(), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setItems(data.items); setLoading(false); } })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError((err as Error).message || '加载失败');
        setLoading(false);
      });
    return () => controller.abort();
  }, [requestKey, isHistory]);

  useEffect(() => { lastKey.current = requestKey; }, [requestKey]);

  const filteredHistory = useMemo(() => {
    if (!isHistory || !historyMovies) return [];
    const words = route.q.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    return historyMovies.filter(m => {
      const text = [m.title, m.originalTitle, m.director, m.language, ...m.genres, ...m.countries, m.year].join(' ').normalize('NFKC').toLowerCase();
      return words.every(w => text.includes(w))
        && (!route.channel || route.channel === m.channel)
        && (!route.genre || m.genres.includes(route.genre))
        && (!route.region || m.countries.includes(route.region))
        && (!route.language || m.language === route.language)
        && (!route.year || (m.year ?? 0) < Number(route.year));
    });
  }, [isHistory, historyMovies, route]);

  const shown = isHistory ? filteredHistory : items ?? [];
  const showSkeleton = !isHistory && loading && !items;

  const reset = (): void => navigate({ q: '', channel: '', genre: '', region: '', year: '', language: '', sort: 'curated' });

  return (
    <section class="library" id="library" aria-labelledby="library-title">
      <div class="section-heading">
        <div>
          <div class="overline">{isHistory ? 'YOUR PERSONAL FILM DIARY' : route.q ? 'SEARCH THE COLLECTION' : 'A WORLD OF CINEMA'}</div>
          <h2 id="library-title">{(isHistory ? '历史记录' : route.q ? '搜索结果' : CHANNEL_NAMES[route.channel] || '找到你的那一部')}<span class="heading-dot">.</span></h2>
        </div>
        <span class="collection-note">{isHistory ? '最近访问的故事，留在这里' : '精挑细选，每一部都值得'}</span>
      </div>

      {isHistory && (
        <section class="history-summary" aria-label="历史记录">
          <nav class="history-media-tabs" role="tablist" aria-label="历史记录分类">
            {(['movie', 'comic', 'novel'] as const).map(media => (
              <button
                key={media}
                type="button"
                role="tab"
                class={route.media === media ? 'is-active' : ''}
                aria-selected={route.media === media}
                onClick={() => navigate({ media, view: 'history', q: '', channel: '', genre: '', region: '', year: '', language: '', sort: 'curated', source: '' })}
              >{CHANNEL_NAMES[media]}</button>
            ))}
          </nav>
        </section>
      )}

      <MovieFilters route={route} filters={filters} />

      <div class="results-bar">
        {!isHistory && (
          <div class="sort-tabs" role="group" aria-label="排序方式">
            {SORTS.map(sort => (
              <button
                key={sort.key}
                data-sort={sort.key}
                class={route.sort === sort.key ? 'active' : ''}
                aria-pressed={route.sort === sort.key}
                onClick={() => navigate({ sort: sort.key as PageState['sort'] })}
              >{sort.label}</button>
            ))}
          </div>
        )}
        <p aria-live="polite">{shown.length ? `已加载 ${shown.length} 部${isHistory ? '' : ` · 片库 ${filters.total} 部`}` : loading ? '正在加载…' : ''}</p>
        {!isHistory && <button class="text-button" onClick={reset}>重置筛选 ↺</button>}
        {isHistory && watched.length > 0 && (
          <div class="history-actions">
            <button class="text-button" onClick={async () => { await store.changeWatched('clear'); toast('历史记录已清空'); }}>清空记录</button>
          </div>
        )}
      </div>

      <div class="movie-grid" aria-busy={loading && !shown.length}>
        {showSkeleton ? <SkeletonGrid /> : shown.map((movie, index) => (
          <PosterCard
            key={movie.id}
            movie={movie}
            index={index}
            href={detailURL(movie, route)}
            watched={watched.some(w => w.id === movie.id)}
            showHistory={isHistory}
            historyAt={isHistory ? watched.find(w => w.id === movie.id)?.at : undefined}
            onRemove={isHistory ? () => { void store.changeWatched('remove', movie.id); } : undefined}
          />
        ))}
      </div>

      {!loading && !shown.length && (
        <div class="empty-state">
          {error ? (
            <>
              <h3>暂时无法加载</h3>
              <p>{error}</p>
              <button class="btn btn-info" onClick={() => location.reload()}>重试</button>
            </>
          ) : isHistory && !route.q ? (
            <>
              <h3>还没有历史记录</h3>
              <p>打开作品详情后会自动记录。{user ? '记录将随账号保存。' : '当前访客记录仅保存在此浏览器。'}</p>
              <button class="btn btn-info" onClick={() => navigate({ view: 'discover' })}>去发现作品</button>
            </>
          ) : (
            <>
              <h3>暂时没有找到匹配的作品</h3>
              <p>可以调整搜索条件。</p>
              <button class="btn btn-info" onClick={reset}>重置搜索</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function MovieFilters({ route, filters }: { route: PageState; filters: Filters }): JSX.Element {
  const { navigate } = useActions();
  const { filtersOpen } = useStore();
  const { ref } = useDragScroll<HTMLDivElement>();
  if (!filtersOpen) return <></>;
  const order = (values: string[], preferred: readonly string[]): string[] => values.slice().sort((a, b) => {
    const pa = preferred.indexOf(a) < 0 ? 99 : preferred.indexOf(a);
    const pb = preferred.indexOf(b) < 0 ? 99 : preferred.indexOf(b);
    return pa - pb || a.localeCompare(b, 'zh-CN');
  });
  const regions = order(filters.regions, REGION_ORDER);
  const languages = order(filters.languages, LANGUAGE_ORDER);
  const chip = (key: 'channel' | 'region' | 'genre' | 'year' | 'language', value: string, label: string): JSX.Element => (
    <button
      key={key + value}
      class={'filter-chip' + (route[key] === value ? ' selected' : '')}
      data-filter-key={key}
      data-filter-value={value}
      aria-pressed={route[key] === value}
      onClick={() => navigate({ [key]: value } as Partial<PageState>)}
    >{label}</button>
  );
  return (
    <div class="filter-panel" role="group" aria-label="筛选">
      <div class="filter-row">
        <span class="filter-label">频道</span>
        <div class="filter-options" ref={ref} data-drag-scroll role="group" aria-label="按频道筛选">
          {chip('channel', '', '全部')}
          {chip('channel', 'movie', '电影')}
          {chip('channel', 'tv', '电视剧')}
          {chip('channel', 'anime', '动漫')}
        </div>
      </div>
      <div class="filter-row">
        <span class="filter-label">国家</span>
        <div class="filter-options" ref={ref} data-drag-scroll role="group" aria-label="按国家筛选">
          {chip('region', '', '全部')}
          {regions.map(value => chip('region', value, value))}
        </div>
      </div>
      <div class="filter-row genre-row">
        <span class="filter-label">类型</span>
        <div class="filter-options" ref={ref} data-drag-scroll role="group" aria-label="按类型筛选">
          {chip('genre', '', '全部')}
          {filters.genres.map(value => chip('genre', value, value))}
        </div>
      </div>
      <div class="filter-row">
        <span class="filter-label">年份</span>
        <div class="filter-options" ref={ref} data-drag-scroll role="group" aria-label="按年份筛选">
          <span class="year-presets">
            {chip('year', '', '不限')}
            {YEAR_PRESETS.map(value => chip('year', value, `${value} 年之前`))}
          </span>
          <label class="custom-year-label">
            自定
            <input
              type="number" min={1889} max={2100} step={1} placeholder="年份"
              aria-label="自填年份"
              value={route.year}
              onInput={(event) => {
                const value = (event.target as HTMLInputElement).value;
                if (!value || (/^\d{4}$/.test(value) && Number(value) >= 1889 && Number(value) <= 2100)) navigate({ year: value });
              }}
            />
          </label>
        </div>
      </div>
      <div class="filter-row">
        <span class="filter-label">语言</span>
        <div class="filter-options" ref={ref} data-drag-scroll role="group" aria-label="按原始语言筛选">
          {chip('language', '', '全部')}
          {languages.map(value => chip('language', value, value))}
        </div>
      </div>
    </div>
  );
}

export { MoviePage as default };
