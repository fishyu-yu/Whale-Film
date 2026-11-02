/** App shell: header, routed page, footer, detail overlay, toast. */

import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Header } from './header.js';
import { store, useStore } from './store.js';
import { matchRoute, type Route } from './router.js';
import { isPagePath, readPageRoute } from '@yingji/shared';
import { MoviePage } from './pages/movie.js';
import { ReadingPage } from './pages/reading.js';
import { AdminPage } from './pages/admin.js';
import { DetailDialog } from './detail.js';
import { Icon } from './components.js';
import { installImageFallbacks } from './components.js';
import { SourcePickerHost } from './source-picker.js';

export function App(): JSX.Element {
  const state = useStore();
  const [route, setRoute] = useState<Route>(() => matchRoute(location.pathname, location.search));

  useEffect(() => {
    const sync = (): void => setRoute(matchRoute(location.pathname, location.search));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  /* Keep the rendered route in step with store-driven navigation. */
  useEffect(() => {
    setRoute(matchRoute(location.pathname, location.search));
  }, [state.route]);

  useEffect(() => { installImageFallbacks(); }, []);

  /* Same-origin page links navigate through the store so history state (and the
     scroll position) is preserved; modifier clicks keep browser behaviour. */
  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, location.href);
      if (url.origin !== location.origin) return;
      if (!isPagePath(url.pathname)) return;
      event.preventDefault();
      store.rememberScroll();
      const parsed = readPageRoute(url);
      if (parsed.detailId && !parsed.state.q && parsed.state.media === store.get().route.media) {
        /* Opening a work from a card: same page, new history entry, scroll kept. */
        store.navigate(parsed.state);
        store.openDetail(parsed.detailId);
      } else {
        store.navigate(parsed.state, { detailId: parsed.detailId });
      }
      setRoute(matchRoute(url.pathname, url.search));
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  useEffect(() => {
    document.title = titleFor(route);
  }, [route]);

  if (route.kind === 'admin') return <AdminPage />;

  return (
    <>
      <Header />
      <main>
        {route.kind === 'notfound' ? <NotFound /> : null}
        {route.kind === 'movie' ? <MoviePage route={state.route} /> : null}
        {route.kind === 'comic' || route.kind === 'novel' ? <ReadingPage route={state.route} kind={route.kind} /> : null}
      </main>
      <Footer />
      <DetailDialog detailId={state.detailId} route={state.route} />
      <SourcePickerHost />
      <div class={'toast' + (state.toast ? ' visible' : '')} role="status" aria-live="polite">{state.toast}</div>
    </>
  );
}

function titleFor(route: Route): string {
  if (route.kind === 'admin') return '管理后台 · 映集';
  const { state } = route;
  if (route.detailId) return '映集';
  if (state.media === 'comic') return state.q ? `搜索 ${state.q} · 漫画 · 映集` : '漫画 · 映集';
  if (state.media === 'novel') return state.q ? `搜索 ${state.q} · 小说 · 映集` : state.genre ? `${state.genre}小说 · 映集` : '小说 · 映集';
  if (state.view === 'history') return '历史记录 · 映集';
  if (state.q) return `搜索 ${state.q} · 映集`;
  return '映集 · 电影，值得相遇';
}

function Footer(): JSX.Element {
  return (
    <footer>
      <a class="footer-brand" href="/movie">映集 <span>YINGJI</span></a>
      <p>光影之间，总有一个属于你的故事。</p>
      <div>
        <a href="https://github.com/AumGupta/abyss-jellyfin" target="_blank" rel="noopener noreferrer">基于 Abyss 开源主题</a>
        <span>·</span>
        <span>海报与资料：TMDB / Cinemeta / TVmaze / Wikipedia</span>
      </div>
    </footer>
  );
}

function NotFound(): JSX.Element {
  return (
    <section class="library">
      <div class="empty-state" style="margin-top:60px">
        <Icon name="travel_explore" />
        <h3>页面不存在</h3>
        <p>地址可能有误，或该页面已经移动。</p>
        <a class="btn btn-play" href="/movie">返回映集</a>
      </div>
    </section>
  );
}
