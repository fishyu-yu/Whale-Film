/** Inline reading detail: cover header, chapter content, continuous loading, reader chrome. */

import type { JSX } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Chapter, ChapterContent, ReadingState, SourceEntry, Work } from '@yingji/shared';
import { request } from './api.js';
import { store, useStore } from './store.js';
import { assetURL, Icon } from './components.js';
import { normalizeTitle } from './reading-state.js';
import { openSourcePicker } from './source-picker.js';

interface LoadedSection { chapter: Chapter; content: ChapterContent }

const PREFS_KEY = 'yingji.reader.preferences';

function readPrefs(): { theme: string; inlineWidth: string; fontSize: number } {
  try {
    const value = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Record<string, unknown>;
    return { theme: String(value.theme ?? 'dark'), inlineWidth: String(value.inlineWidth ?? '900'), fontSize: Number(value.fontSize ?? 20) };
  } catch { return { theme: 'dark', inlineWidth: '900', fontSize: 20 }; }
}

export function ReadingDetail({ work }: { work: Record<string, unknown> }): JSX.Element {
  const typed = work as unknown as Work;
  const { user } = useStore();
  const [state, setState] = useState<ReadingState | null>(null);
  const [, setSources] = useState<SourceEntry[] | null>(null);
  const [entry, setEntry] = useState<SourceEntry | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [sections, setSections] = useState<LoadedSection[]>([]);
  const [error, setError] = useState('');
  const [contentError, setContentError] = useState('');
  const [chrome, setChrome] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [prefs, setPrefs] = useState(readPrefs);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sectionsRef = useRef<LoadedSection[]>([]);
  const appending = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentChapter = useRef<Chapter | null>(null);

  sectionsRef.current = sections;

  const saveState = useCallback(async (patch: Partial<ReadingState>): Promise<void> => {
    const previous = state;
    if (!user) return;
    try {
      const data = await request<{ state: ReadingState }>(`/api/reading/works/${encodeURIComponent(typed.id)}/state`, {
        method: 'PUT',
        body: { ...patch, expectedRevision: Number(previous?.revision ?? 0) },
        keepalive: true,
      });
      setState(data.state);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 409) store.showToast('另一处进度已更新，请重新打开作品详情');
      else if (status !== 0) store.showToast('进度未同步，稍后重试');
    }
  }, [state, typed.id, user]);

  /* Load state + sources */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [detail, list] = await Promise.all([
          request<{ work: Work; state: ReadingState | null }>(`/api/reading/works/${encodeURIComponent(typed.id)}`),
          request<{ items: SourceEntry[] }>(`/api/reading/works/${encodeURIComponent(typed.id)}/sources`).catch(() => ({ items: [] as SourceEntry[] })),
        ]);
        if (cancelled) return;
        setState(detail.state);
        setSources(list.items);
        const preferred = list.items.find(item => item.id === detail.state?.entryId) ?? list.items[0] ?? null;
        setEntry(preferred);
      } catch (err) {
        if (!cancelled) setError((err as Error).message || '阅读记录暂时无法加载');
      }
    })();
    /* Record the visit (history). */
    request(`/api/reading/works/${encodeURIComponent(typed.id)}/history`, { method: 'PUT', body: {} })
      .then(() => request<{ state: ReadingState | null }>(`/api/reading/works/${encodeURIComponent(typed.id)}`))
      .then(data => { if (!cancelled && data.state) setState(data.state); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [typed.id]);

  /* Load chapter list once an entry is chosen */
  useEffect(() => {
    if (!entry) return;
    let cancelled = false;
    setChapters([]); setSections([]); setContentError('');
    request<{ items: Chapter[] }>(`/api/reading/entries/${encodeURIComponent(entry.id)}/chapters`)
      .then(data => {
        if (cancelled) return;
        setChapters(data.items);
        const start = alignChapter(data.items, state, entry.id) ?? data.items[0];
        if (start) void loadChapter(start, true);
      })
      .catch((err: unknown) => { if (!cancelled) setContentError((err as Error).message || '读取目录失败'); });
    return () => { cancelled = true; };
  }, [entry?.id]);

  const loadChapter = async (chapter: Chapter, reset = false): Promise<void> => {
    if (!entry) return;
    try {
      const data = await request<{ content: ChapterContent }>(`/api/reading/entries/${encodeURIComponent(entry.id)}/chapters/${encodeURIComponent(chapter.id)}`);
      currentChapter.current = chapter;
      setContentError('');
      if (reset) setSections([{ chapter, content: data.content }]);
      else setSections(current => [...current, { chapter, content: data.content }]);
      scheduleSave(chapter, data.content);
    } catch (err) {
      setContentError((err as Error).message || '读取正文失败');
    }
  };

  const nextChapter = (): Chapter | null => {
    const current = currentChapter.current;
    if (!current) return null;
    const index = chapters.findIndex(item => item.id === current.id);
    return index >= 0 && index < chapters.length - 1 ? chapters[index + 1]! : null;
  };

  /* Continuous reading: append the next chapter when near the bottom. */
  const onScroll = (): void => {
    const dialog = dialogRef.current;
    if (!dialog || appending.current) return;
    const remaining = dialog.scrollHeight - dialog.scrollTop - dialog.clientHeight;
    if (remaining < 1400) {
      const next = nextChapter();
      if (next) { appending.current = true; void loadChapter(next).finally(() => { appending.current = false; }); }
    }
    /* Chapter indicator follows the section nearest the top. */
    const box = contentRef.current;
    if (box) {
      const top = dialog.scrollTop + 100;
      let active = sectionsRef.current[0];
      for (const node of Array.from(box.querySelectorAll('.inline-chapter'))) {
        const element = node as HTMLElement;
        if (element.offsetTop <= top) {
          const found = sectionsRef.current.find(section => section.chapter.id === element.dataset.chapterId);
          if (found) active = found;
        }
      }
      if (active && active.chapter.id !== currentChapter.current?.id) {
        currentChapter.current = active.chapter;
        scheduleSave(active.chapter, active.content);
      }
    }
    /* Auto-hide the toolbar while scrolling. */
    if (chrome) setChrome(false);
  };

  const scheduleSave = (chapter: Chapter, content: ChapterContent): void => {
    if (!user) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const dialog = dialogRef.current;
      const box = contentRef.current;
      let position = 0;
      if (dialog && box) {
        const section = box.querySelector(`.inline-chapter[data-chapter-id="${chapter.id}"]`) as HTMLElement | null;
        if (section) {
          const max = Math.max(0, section.offsetHeight - dialog.clientHeight);
          position = max > 0 ? Math.min(1, Math.max(0, (dialog.scrollTop - section.offsetTop) / max)) : 0;
        }
      }
      const index = chapters.findIndex(item => item.id === chapter.id);
      void saveState({
        entryId: entry?.id ?? null,
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex: Math.max(0, index),
        chapterTotal: chapters.length,
        position,
        page: content.type === 'images' ? 0 : 0,
      });
    }, 900);
  };

  const jumpTo = (chapter: Chapter): void => {
    const dialog = dialogRef.current;
    const box = contentRef.current;
    const node = box?.querySelector(`.inline-chapter[data-chapter-id="${chapter.id}"]`) as HTMLElement | null;
    if (node && dialog) {
      currentChapter.current = chapter;
      dialog.scrollTop = Math.max(0, node.offsetTop - 8);
      const found = sectionsRef.current.find(section => section.chapter.id === chapter.id);
      if (found) scheduleSave(found.chapter, found.content);
      return;
    }
    void loadChapter(chapter, true);
  };

  const moveChapter = (direction: 1 | -1): void => {
    const current = currentChapter.current;
    if (!current) return;
    const index = chapters.findIndex(item => item.id === current.id);
    const target = chapters[index + direction];
    if (target) jumpTo(target);
  };

  /* Keyboard: Esc closes overlays / detail; ← → change chapter. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.target as HTMLElement).closest('input, textarea, select')) return;
      if (event.key === 'Escape') {
        /* preventDefault stops the enclosing <dialog> from firing `cancel`. */
        if (directoryOpen) { event.preventDefault(); event.stopPropagation(); setDirectoryOpen(false); return; }
        if (settingsOpen) { event.preventDefault(); event.stopPropagation(); setSettingsOpen(false); return; }
        if (chrome) { event.preventDefault(); event.stopPropagation(); setChrome(false); }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); moveChapter(-1); }
      if (event.key === 'ArrowRight') { event.preventDefault(); moveChapter(1); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  /* Click content toggles the chrome; drags and selections do not. */
  const tapStart = useRef<{ x: number; y: number; at: number } | null>(null);
  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    tapStart.current = { x: event.clientX, y: event.clientY, at: Date.now() };
  };
  const onPointerUp = (event: PointerEvent): void => {
    const start = tapStart.current;
    tapStart.current = null;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12 || Date.now() - start.at > 800) return;
    if ((event.target as HTMLElement).closest('button, a, input, label, select, textarea, .detail-reader-drawer, .detail-reader-sheet, .detail-reader-toolbar, .detail-reader-topbar')) return;
    if (String(window.getSelection?.() ?? '')) return;
    setChrome(value => !value);
  };

  const favorite = !!state?.favorite;
  const toggleFavorite = async (): Promise<void> => {
    if (!user) { store.showToast('请先登录'); return; }
    await saveState({ favorite: !favorite });
    store.showToast(favorite ? '已取消收藏' : '已加入收藏');
  };

  const savePrefs = (patch: Partial<typeof prefs>): void => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* storage full */ }
  };

  const isNovel = typed.channel === 'novel';
  const unit = isNovel ? '章' : '话';
  const currentIndex = chapters.findIndex(item => item.id === currentChapter.current?.id);
  const directoryItems = useMemo(() => chapters, [chapters]);

  return (
    <div class="reading-detail reading-detail-inline" data-reading-kind={typed.channel} style={{ '--inline-width': prefs.inlineWidth === 'none' ? 'none' : prefs.inlineWidth + 'px' } as JSX.CSSProperties}>
      <div class="reading-detail-backdrop" aria-hidden="true">
        {typed.poster ? <img src={assetURL(String(typed.poster))} alt="" /> : null}
      </div>
      <div class="reading-detail-summary">
        <div class="reading-detail-cover reading-cover">
          <span class="reading-cover-fallback"><Icon name={isNovel ? 'menu_book' : 'auto_stories'} /></span>
          {typed.poster ? <img src={assetURL(String(typed.poster))} alt={`${typed.title}封面`} referrerPolicy="no-referrer" width={400} height={600} /> : null}
        </div>
        <div class="reading-detail-copy">
          <p class="reading-eyebrow">映集 · {isNovel ? '小说' : '漫画'}</p>
          <h2 id="detail-title">{typed.title}</h2>
          {typed.originalTitle && typed.originalTitle !== typed.title ? <p class="reading-original-title">{typed.originalTitle}</p> : null}
          <p class="reading-author">{typed.author || typed.director || '作者资料暂未收录'}</p>
          <div class="reading-tags">
            {[typed.year, ...(typed.genres ?? []).slice(0, 5)].filter(Boolean).map(tag => <span key={String(tag)}>{String(tag)}</span>)}
          </div>
          <p class="reading-description">{typed.summary || '暂无作品简介，选择来源后可查看该来源的资料。'}</p>
          <div class="reading-detail-actions">
            <button type="button" class="btn btn-info" aria-pressed={favorite} onClick={() => void toggleFavorite()}>
              <Icon name={favorite ? 'bookmark' : 'bookmark_border'} />
              <span>{favorite ? '已收藏' : '收藏作品'}</span>
            </button>
          </div>
        </div>
      </div>

      <section class="reading-preview-section is-inline" aria-label="章节内容">
        <div class="reading-preview reading-preview-inline" ref={(element) => { (contentRef as { current: HTMLDivElement | null }).current = element; }}>
          <div class="reading-preview-pages">
            {sections.map(section => (
              <InlineChapter key={section.chapter.id} chapter={section.chapter} content={section.content} />
            ))}
            {sections.length > 0 && sections.map((section, index) => index < sections.length - 1 ? (
              <div class="inline-chapter-divider" key={'d' + section.chapter.id}><span>{sections[index + 1]?.chapter.title}</span></div>
            ) : null)}
            {contentError ? (
              <div class="reading-empty">
                <p>{contentError}</p>
                <button class="btn btn-info" type="button" onClick={() => currentChapter.current && void loadChapter(currentChapter.current, true)}>重试加载</button>
                <button class="btn btn-info" type="button" onClick={() => openSourcePicker(typed.id, entry?.id ?? '', setEntry)}>换个来源</button>
              </div>
            ) : !sections.length && !error ? (
              <div class="reading-loading" role="status"><span class="reading-spinner" aria-hidden="true" /><span>正在加载章节内容…</span></div>
            ) : null}
          </div>
        </div>
      </section>

      {error ? <p class="reading-home-empty">{error}</p> : null}

      {/* reader chrome */}
      <header class={'detail-reader-topbar' + (chrome ? ' is-open' : '')} aria-hidden={!chrome}>
        <button type="button" class="detail-reader-back" aria-label="返回上一页" onClick={() => document.getElementById('close-detail')?.click()}>
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="m15 18-6-6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <div class="detail-reader-titles">
          <span class="detail-reader-source">{entry?.sourceName ?? '章节内容'}</span>
          <strong class="detail-reader-chapter">{currentChapter.current?.title ?? '章节内容'}</strong>
        </div>
      </header>
      <nav class={'detail-reader-toolbar' + (chrome ? ' is-open' : '')} aria-label="阅读控制" aria-hidden={!chrome}>
        <div class="detail-reader-nav">
          <button type="button" class="detail-reader-step" aria-label={`上一${unit}`} disabled={currentIndex <= 0} onClick={() => moveChapter(-1)}>
            <Icon name="chevron_left" /><span class="detail-reader-step-label">上一{unit}</span>
          </button>
          <label class="detail-reader-progress">
            <input
              type="range" min={0} max={1000} step={1} value={0} aria-label={`本${unit}阅读进度`}
              onInput={(event) => {
                const dialog = dialogRef.current;
                const box = contentRef.current;
                const chapter = currentChapter.current;
                if (!dialog || !box || !chapter) return;
                const section = box.querySelector(`.inline-chapter[data-chapter-id="${chapter.id}"]`) as HTMLElement | null;
                if (!section) return;
                const max = Math.max(0, section.offsetHeight - dialog.clientHeight);
                dialog.scrollTop = section.offsetTop + (Number((event.target as HTMLInputElement).value) / 1000) * max;
              }}
            />
            <span class="detail-reader-progress-label">第 {Math.max(1, currentIndex + 1)} / {chapters.length} {unit}</span>
          </label>
          <button type="button" class="detail-reader-step" aria-label={`下一${unit}`} disabled={currentIndex < 0 || currentIndex >= chapters.length - 1} onClick={() => moveChapter(1)}>
            <span class="detail-reader-step-label">下一{unit}</span><Icon name="chevron_right" />
          </button>
        </div>
        <div class="detail-reader-actions">
          <button type="button" class="detail-reader-action" onClick={() => setDirectoryOpen(true)}><Icon name="format_list_bulleted" /><span>目录</span></button>
          <button type="button" class="detail-reader-action" onClick={() => openSourcePicker(typed.id, entry?.id ?? '', setEntry)}><Icon name="swap_horiz" /><span>换源</span></button>
          <button type="button" class="detail-reader-action" aria-pressed={prefs.theme !== 'dark'} onClick={() => savePrefs({ theme: prefs.theme === 'dark' ? 'paper' : 'dark' })}>
            <Icon name={prefs.theme === 'dark' ? 'light_mode' : 'dark_mode'} /><span>{prefs.theme === 'dark' ? '日间' : '夜间'}</span>
          </button>
          <button type="button" class="detail-reader-action" onClick={() => setSettingsOpen(true)}><Icon name="tune" /><span>设置</span></button>
        </div>
      </nav>

      <aside class="detail-reader-drawer" aria-label="章节目录" hidden={!directoryOpen}>
        <div class="detail-reader-drawer-head">
          <h3>章节目录</h3>
          <button type="button" class="detail-reader-close" aria-label="关闭章节目录" onClick={() => setDirectoryOpen(false)}><Icon name="close" /></button>
        </div>
        <input type="search" id="detail-directory-search" placeholder="搜索章节名称" autocomplete="off"
          onInput={(event) => {
            const query = normalizeTitle((event.target as HTMLInputElement).value);
            document.querySelectorAll<HTMLElement>('#detail-directory-list [data-chapter-id]').forEach(node => {
              node.hidden = !!query && !normalizeTitle(node.dataset.title ?? '').includes(query);
            });
          }}
        />
        <div class="detail-reader-drawer-list" id="detail-directory-list">
          {directoryItems.map(chapter => (
            <button
              type="button"
              key={chapter.id}
              data-chapter-id={chapter.id}
              data-title={chapter.title}
              class={chapter.id === currentChapter.current?.id ? 'is-current' : ''}
              onClick={() => { setDirectoryOpen(false); jumpTo(chapter); }}
            >{chapter.title}</button>
          ))}
        </div>
      </aside>

      <aside class="detail-reader-sheet" aria-label="阅读设置" hidden={!settingsOpen}>
        <div class="detail-reader-drawer-head">
          <h3>阅读设置</h3>
          <button type="button" class="detail-reader-close" aria-label="关闭阅读设置" onClick={() => setSettingsOpen(false)}><Icon name="close" /></button>
        </div>
        <p class="detail-reader-hint">阅读背景</p>
        <div class="detail-reader-themes">
          {[['dark', '深色'], ['paper', '纸白'], ['sepia', '暖纸']].map(([value, label]) => (
            <button type="button" key={value} class={prefs.theme === value ? 'is-active' : ''} onClick={() => savePrefs({ theme: value! })}>{label}</button>
          ))}
        </div>
        <p class="detail-reader-hint">正文宽度（大屏生效，小屏自动满宽）</p>
        <div class="detail-reader-themes">
          {[['720', '窄'], ['900', '标准'], ['1100', '宽'], ['none', '全宽']].map(([value, label]) => (
            <button type="button" key={value} class={prefs.inlineWidth === value ? 'is-active' : ''} onClick={() => savePrefs({ inlineWidth: value! })}>{label}</button>
          ))}
        </div>
        <p class="detail-reader-hint">进度会自动保存；点内容可收起底部工具栏。</p>
      </aside>
      <span class="sr-only" role="status" aria-live="polite">{entry ? `来源：${entry.sourceName}` : ''}</span>
      <div
        class="sr-only"
        ref={(element) => {
          (dialogRef as { current: HTMLDialogElement | null }).current = (element?.closest('dialog') as HTMLDialogElement | null) ?? null;
        }}
      />
      <ScrollBinder dialogRef={dialogRef} onScroll={onScroll} onPointerDown={onPointerDown} onPointerUp={onPointerUp} theme={prefs.theme} />
    </div>
  );
}

/** Binds scroll/pointer handlers to the enclosing dialog element. */
function ScrollBinder({ dialogRef, onScroll, onPointerDown, onPointerUp, theme }: {
  dialogRef: { current: HTMLDialogElement | null };
  onScroll: () => void;
  onPointerDown: (event: PointerEvent) => void;
  onPointerUp: (event: PointerEvent) => void;
  theme: string;
}): JSX.Element {
  useEffect(() => {
    const dialog = document.getElementById('detail-dialog') as HTMLDialogElement | null;
    if (!dialog) return;
    dialogRef.current = dialog;
    dialog.dataset.readerChrome = 'closed';
    dialog.addEventListener('scroll', onScroll, { passive: true });
    dialog.addEventListener('pointerdown', onPointerDown, { passive: true });
    dialog.addEventListener('pointerup', onPointerUp);
    const body = document.getElementById('detail-body');
    if (body) body.dataset.readerTheme = theme;
    return () => {
      dialog.removeEventListener('scroll', onScroll);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
      delete dialog.dataset.readerChrome;
    };
  }, [dialogRef, onScroll, onPointerDown, onPointerUp, theme]);
  return <></>;
}

function InlineChapter({ chapter, content }: { chapter: Chapter; content: ChapterContent }): JSX.Element {
  if (content.type === 'text') {
    return (
      <section class="inline-chapter reader-content-text" data-chapter-id={chapter.id} style="max-width:none;padding:0">
        {(content.paragraphs ?? []).map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      </section>
    );
  }
  return (
    <section class="inline-chapter" data-chapter-id={chapter.id}>
      {(content.pages ?? []).map((page, index) => (
        <figure class="reader-page" data-page={index} key={index}>
          <img src={page.url} data-fallback={page.fallback || undefined} alt={`${chapter.title}，第 ${index + 1} 页`} loading={index < 2 ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" />
          <figcaption>第 {index + 1} 页</figcaption>
        </figure>
      ))}
      {content.attribution ? <p class="reader-attribution">{content.attribution}</p> : null}
    </section>
  );
}

/** Same alignment rule as the server: same entry id by chapter id, else unique title match. */
export function alignChapter(chapters: Chapter[], state: ReadingState | null, entryId: string): Chapter | null {
  if (!state || (!state.chapterId && !state.chapterTitle)) return null;
  if (String(state.entryId) === String(entryId)) {
    const same = chapters.find(chapter => chapter.id === String(state.chapterId));
    if (same) return same;
  }
  const title = normalizeTitle(state.chapterTitle);
  if (!title) return null;
  const matches = chapters.filter(chapter => normalizeTitle(chapter.title) === title);
  return matches.length === 1 ? matches[0]! : null;
}
