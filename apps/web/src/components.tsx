/** Small shared UI primitives. */

import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { CHANNEL_NAMES, type Card, type Work } from '@yingji/shared';

/** Relative artwork paths resolve against the site root, not the current route. */
export function assetURL(value: string): string {
  return /^(?:assets|fonts|vendor)\//.test(value) ? '/' + value : value;
}

export function Icon({ name, className }: { name: string; className?: string }): JSX.Element {
  return <span class={'material-icons-round' + (className ? ' ' + className : '')} aria-hidden="true">{name}</span>;
}

export function Spinner({ text }: { text: string }): JSX.Element {
  return (
    <div class="reading-loading" role="status">
      <span class="reading-spinner" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

export function LoadingLine({ text, className }: { text: string; className?: string }): JSX.Element {
  return (
    <div class={'motion-loading' + (className ? ' ' + className : '')} role="status">
      <span class="motion-mark" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

export function SkeletonGrid({ count = 7 }: { count?: number }): JSX.Element {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div class="skeleton-card" aria-hidden="true" key={i}>
          <div /><span /><small />
        </div>
      ))}
    </>
  );
}

export function SkeletonRow({ count = 6 }: { count?: number }): JSX.Element {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div class="movie-card skeleton-card" aria-hidden="true" key={i}>
          <div /><span /><small />
        </div>
      ))}
    </>
  );
}

/** Horizontal row with mouse-drag scrolling (mirrors legacy drag-scroll.js). */
export function useDragScroll<T extends HTMLElement>(): { ref: (el: T | null) => void } {
  const cleanup = useRef<(() => void) | null>(null);
  const ref = (element: T | null): void => {
    cleanup.current?.();
    cleanup.current = null;
    if (!element) return;
    let gesture: { pointerId: number; x: number; y: number; scrollLeft: number; dragging: boolean } | null = null;
    let suppress = false;
    const updateOverflow = (): void => { element.classList.toggle('is-scrollable', element.scrollWidth > element.clientWidth + 1); };
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(element);
    const mutation = new MutationObserver(updateOverflow);
    mutation.observe(element, { childList: true, subtree: true });
    updateOverflow();
    if (!element.hasAttribute('tabindex')) element.tabIndex = 0;

    const down = (event: PointerEvent): void => {
      if (event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary) return;
      if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
      if (element.scrollWidth <= element.clientWidth + 1) return;
      gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, scrollLeft: element.scrollLeft, dragging: false };
    };
    const move = (event: PointerEvent): void => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      if (!(event.buttons & 1)) { finish(); return; }
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.dragging) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
        if (Math.abs(dy) > Math.abs(dx)) { finish(); return; }
        gesture.dragging = true;
        element.classList.add('is-dragging');
        try { element.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      }
      event.preventDefault();
      element.scrollLeft = gesture.scrollLeft - dx;
    };
    const finish = (): void => {
      if (!gesture) return;
      const current = gesture;
      gesture = null;
      element.classList.remove('is-dragging');
      if (current.dragging) suppress = true;
      if (element.hasPointerCapture(current.pointerId)) element.releasePointerCapture(current.pointerId);
    };
    const click = (event: MouseEvent): void => {
      if (!suppress || event.detail === 0) return;
      suppress = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const keydown = (event: KeyboardEvent): void => {
      if (!(event.target as HTMLElement).matches?.('[data-drag-scroll]') && event.target !== element) return;
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      if (element.scrollWidth <= element.clientWidth + 1) return;
      event.preventDefault();
      element.scrollLeft += event.key === 'ArrowRight' ? 120 : -120;
    };
    const dragstart = (event: DragEvent): void => { if ((event.target as HTMLElement).closest('[data-drag-scroll], .poster-row, .filter-options')) event.preventDefault(); };
    element.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move, { passive: false });
    for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, finish);
    window.addEventListener('blur', finish);
    document.addEventListener('click', click, true);
    document.addEventListener('dragstart', dragstart);
    element.addEventListener('keydown', keydown);
    cleanup.current = () => {
      observer.disconnect();
      mutation.disconnect();
      element.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel'] as const) window.removeEventListener(type, finish);
      window.removeEventListener('blur', finish);
      document.removeEventListener('click', click, true);
      document.removeEventListener('dragstart', dragstart);
      element.removeEventListener('keydown', keydown);
    };
  };
  return { ref };
}

/** Cover image: the gradient placeholder paints immediately; the remote cover swaps in
 *  when it decodes, so a slow source never holds up LCP. */
function CoverImage({ src, alt, index, reading }: { src: string; alt: string; index: number; reading: boolean }): JSX.Element {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <span class={'cover-placeholder' + (loaded ? ' is-loaded' : '')} aria-hidden="true" />
      <img
        src={src}
        alt={alt}
        loading={index < 4 ? 'eager' : 'lazy'}
        fetchPriority={index === 0 ? 'high' : undefined}
        decoding="async"
        width={400}
        height={600}
        referrerPolicy={reading ? 'no-referrer' : undefined}
        onLoad={() => setLoaded(true)}
        style={loaded ? undefined : { opacity: 0 }}
      />
    </>
  );
}

export function PosterCard({ movie, index, href, watched, showHistory, onRemove, historyAt, reading }: {
  movie: Card | Work;
  index: number;
  href: string;
  watched?: boolean;
  showHistory?: boolean;
  onRemove?: () => void;
  historyAt?: number;
  reading?: { channel: string; favorite?: boolean; sourceCount?: number; progress?: number; progressLabel?: string; chapterLine?: string; unavailable?: boolean };
}): JSX.Element {
  const poster = (movie as Work).poster || '';
  const title = movie.title;
  const channel = (movie as Work).channel;
  const genres = movie.genres ?? [];
  return (
    <article class={'movie-card' + (reading ? ' reading-card' : '')} style={{ '--delay': `${Math.min(index, 11) * 22}ms`, ...(reading ? { '--reading-accent': channel === 'comic' ? '#ac83d8' : '#d9ad70' } : {}) } as JSX.CSSProperties}>
      <a class={'poster-link cardImageContainer' + (reading ? ' reading-cover' : '')} href={href} aria-label={`查看${title}详情`}>
        {reading && (
          <span class="reading-cover-fallback">
            <Icon name={channel === 'comic' ? 'auto_stories' : 'menu_book'} />
            <span>{title}</span>
          </span>
        )}
        {poster ? <CoverImage src={assetURL(poster)} alt={`${title}海报`} index={index} reading={!!reading} /> : null}
        {reading?.favorite && <span class="reading-favorite-badge" title="已收藏"><Icon name="bookmark" /></span>}
        {reading?.sourceCount ? <span class="reading-source-badge">{reading.sourceCount} 个来源</span> : null}
        {watched && !reading ? <span class="watched-badge" title="浏览过"><Icon name="done" /></span> : null}
        <span class="poster-overlay"><span><Icon name="info_outline" />查看作品详情</span></span>
        {reading?.progress !== undefined && (
          <span class="reading-progress" title={reading.progressLabel}>
            <span class="reading-progress-fill" style={{ width: `${reading.progress}%` }} />
          </span>
        )}
      </a>
      <a class="movie-title" href={href} title={title}>{title}</a>
      {reading?.chapterLine ? <p class="reading-chapter-line" title={reading.chapterLine}>{reading.chapterLine}</p> : null}
      {reading?.unavailable ? <span class="reading-stale-badge" title="来源已停用或作品快照已丢失">来源信息已失效</span> : null}
      {!reading && (
        <p class="movie-meta">
          <span>{movie.year ?? ''}</span><i />
          <span>{CHANNEL_NAMES[channel] ?? '电影'} · {genres[0] ?? ''}</span>
        </p>
      )}
      {showHistory && historyAt ? (
        <>
          <p class="movie-time">{new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(historyAt)} · 浏览过</p>
          {onRemove && <button class="text-button remove-record" onClick={onRemove} aria-label={`移除${title}的历史记录`}>移除记录 ×</button>}
        </>
      ) : null}
    </article>
  );
}

/** Hides a broken cover image so the fallback underneath shows (legacy behaviour). */
export function installImageFallbacks(): void {
  document.addEventListener('error', event => {
    const img = event.target as HTMLImageElement;
    if (img?.tagName === 'IMG' && img.closest('.reading-cover, .reading-detail-cover, .poster-link')) img.hidden = true;
  }, true);
}
