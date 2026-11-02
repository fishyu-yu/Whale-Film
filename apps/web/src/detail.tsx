/** Movie detail overlay (dialog). Mirrors app.js renderDetail/openDetail/closeDetail. */

import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Card, Movie, PageState } from '@yingji/shared';
import { request } from './api.js';
import { store, useActions } from './store.js';
import { assetURL, Icon, LoadingLine } from './components.js';
import { ReadingDetail } from './reading-detail.js';

export function DetailDialog({ detailId, route }: { detailId: string; route: PageState }): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { closeDetail } = useActions();
  const [movie, setMovie] = useState<Movie | null>(null);
  const [related, setRelated] = useState<Card[]>([]);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const isReading = detailId.startsWith('vw-') || detailId.startsWith('novel-') || detailId.startsWith('entry-');
  const [readingWork, setReadingWork] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (detailId && !dialog.open) {
      /* showModal() can scroll the document; restore the list position after it. */
      const y = Number(history.state?.scrollY ?? window.scrollY);
      dialog.showModal();
      document.body.style.overflow = 'hidden';
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior }));
    }
    if (!detailId && dialog.open) dialog.close();
  }, [detailId]);

  useEffect(() => {
    if (!detailId) {
      setMovie(null); setRelated([]); setError(''); setReadingWork(null);
      document.body.style.overflow = '';
      return;
    }
    let cancelled = false;
    setVersion(v => v + 1);
    setError('');
    if (isReading) {
      setMovie(null);
      request<{ work: Record<string, unknown> }>('/api/reading/works/' + encodeURIComponent(detailId))
        .then(data => { if (!cancelled) { setReadingWork(data.work); document.title = String(data.work.title ?? '') + ' · 映集'; } })
        .catch((err: unknown) => { if (!cancelled) setError((err as Error).message || '作品详情加载失败'); });
    } else {
      setReadingWork(null);
      Promise.all([
        request<{ movie: Movie }>('/api/movies/' + encodeURIComponent(detailId)),
        request<{ items: Card[] }>('/api/movies/' + encodeURIComponent(detailId) + '/related').catch(() => ({ items: [] as Card[] })),
      ])
        .then(([data, rec]) => {
          if (cancelled) return;
          setMovie(data.movie);
          setRelated(rec.items);
          document.title = data.movie.title + ' · 映集';
          if (['movie', 'tv', 'anime'].includes(data.movie.channel)) void store.changeWatched('add', detailId).catch(() => {});
        })
        .catch((err: unknown) => { if (!cancelled) setError((err as Error).message || '影片详情加载失败'); });
    }
    return () => { cancelled = true; };
  }, [detailId, isReading]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onCancel = (event: Event): void => { event.preventDefault(); closeDetail(); };
    const onClick = (event: MouseEvent): void => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      closeDetail();
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onClick);
    return () => { dialog.removeEventListener('cancel', onCancel); dialog.removeEventListener('click', onClick); };
  }, [closeDetail]);

  const retry = (): void => setVersion(v => v + 1);

  return (
    <dialog id="detail-dialog" ref={dialogRef} aria-labelledby="detail-title">
      <button class="dialog-close round-btn" aria-label="返回上一页" onClick={closeDetail}>
        <svg class="detail-back-icon" aria-hidden="true" viewBox="0 0 24 24" width="30" height="30">
          <path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <div id="detail-body">
        {error ? (
          <div class="empty-state" style="margin:80px auto;max-width:520px">
            <h3>{isReading ? '作品' : '影片'}详情加载失败</h3>
            <p>{error}</p>
            <button class="btn btn-info" onClick={retry}>重试</button>
          </div>
        ) : isReading ? (
          readingWork ? <ReadingDetail work={readingWork} key={version} /> : <LoadingLine text="正在加载作品详情…" className="motion-loading-detail" />
        ) : movie ? (
          <MovieDetail movie={movie} related={related} route={route} />
        ) : (
          <LoadingLine text="正在加载影片详情…" className="motion-loading-detail" />
        )}
      </div>
    </dialog>
  );
}

function MovieDetail({ movie, related, route }: { movie: Movie; related: Card[]; route: PageState }): JSX.Element {
  const rating = Number((movie as unknown as { rating?: number }).rating ?? 0);
  const runtime = Number(movie.runtime) || 0;
  const duration = runtime
    ? `${Math.floor(runtime / 60) ? Math.floor(runtime / 60) + '小时' : ''}${runtime % 60 ? (runtime % 60) + '分钟' : ''}`
    : '时长暂未收录';
  const directors = String(movie.director || '').split(/[、，,]/).map(name => name.trim()).filter(Boolean);
  return (
    <>
      <div class={'detail-backdrop' + (movie.backdrop ? '' : ' detail-backdrop-poster')} aria-hidden="true">
        <img src={assetURL(movie.backdrop || movie.poster)} alt="" />
      </div>
      <div class="detail-layout">
        <img class="detail-poster" src={assetURL(movie.poster)} alt={`${movie.title}海报`} width={400} height={600} />
        <div class="detail-copy">
          <div class="detail-heading">
            <p class="detail-kicker">THE FILM COLLECTION · {String(movie.order + 1).padStart(2, '0')}</p>
            <h2 id="detail-title">{movie.title}</h2>
            <p class="original-title">{movie.originalTitle}</p>
          </div>
          <div class="detail-pills">
            {[movie.year, ...movie.genres, ...(runtime ? [`${movie.runtime} 分钟`] : [])].map(value => (
              <span class="meta-pill" key={String(value)}>{value}</span>
            ))}
          </div>
          <div class="detail-mobile-meta">
            {rating > 0 && rating <= 10 ? <span class="detail-rating"><span aria-hidden="true">★</span> {rating.toFixed(1)}</span> : null}
            {movie.year ? <span>{movie.year}</span> : null}
            {movie.genres.length ? <span>{movie.genres.join(' / ')}</span> : null}
          </div>
          <p class="detail-mobile-runtime">{duration}</p>
          <p class="detail-summary">{movie.summary}</p>
          {directors.length > 0 && (
            <section class="detail-credits" aria-labelledby="detail-credits-title">
              <h3 id="detail-credits-title">演职人员</h3>
              <div class="detail-credits-row">
                {directors.map(name => (
                  <article class="detail-credit" key={name}>
                    <div class="detail-credit-avatar" aria-hidden="true">{Array.from(name)[0]}</div>
                    <p>{name}</p>
                    <small>导演</small>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
      {related.length > 0 && (
        <section class="related-section">
          <h3>你可能也会喜欢</h3>
          <div class="related-grid">
            {related.map(item => (
              <a class="related-card" href={`/movie/detail/${encodeURIComponent(item.id)}`} key={item.id}>
                <img src={assetURL(item.poster)} alt={`${item.title}海报`} loading="lazy" width={44} height={66} />
                <span><strong>{item.title}</strong><small>{item.year} · {item.genres[0] ?? ''}</small></span>
              </a>
            ))}
          </div>
        </section>
      )}
      <Icon name="info_outline" className="sr-only" />
      <span class="sr-only">{route.media}</span>
    </>
  );
}
