/** Source picker drawer: lists current sources, then searches every source by title. */

import { useEffect, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { SourceEntry } from '@yingji/shared';
import { request } from './api.js';
import { Icon } from './components.js';

let opener: ((workId: string, currentEntry: string, onPick: (entry: SourceEntry) => void) => void) | null = null;

export function openSourcePicker(workId: string, currentEntry: string, onPick: (entry: SourceEntry) => void): void {
  opener?.(workId, currentEntry, onPick);
}

export function SourcePickerHost(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [workId, setWorkId] = useState('');
  const [current, setCurrent] = useState('');
  const [items, setItems] = useState<SourceEntry[] | null>(null);
  const [hint, setHint] = useState('');
  const [onPick, setOnPick] = useState<((entry: SourceEntry) => void) | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    opener = (id, entry, pick) => {
      setWorkId(id); setCurrent(entry); setOnPick(() => pick); setOpen(true); setItems(null); setRetry(0);
      setHint('正在按书名搜索有这个作品的来源…');
    };
    return () => { opener = null; };
  }, []);

  useEffect(() => {
    if (!open || !workId) return;
    let cancelled = false;
    (async () => {
      try {
        const existing = await request<{ items: SourceEntry[] }>(`/api/reading/works/${encodeURIComponent(workId)}/sources`);
        if (cancelled) return;
        setItems(existing.items);
        setHint(`已列出 ${existing.items.length} 个来源，正在继续搜索…`);
        const found = await request<{ items: SourceEntry[]; errors: string[] }>(`/api/reading/works/${encodeURIComponent(workId)}/sources/search`, { method: 'POST', body: {} });
        if (cancelled) return;
        setItems(found.items);
        setHint(found.items.length
          ? `共 ${found.items.length} 个来源有这个作品${found.errors.length ? `，${found.errors.length} 个来源暂时不可用` : ''}`
          : '这次没搜到别的来源，可以换个书名再试');
      } catch (err) {
        if (cancelled) return;
        setHint('搜索来源失败：' + ((err as Error).message || '网络错误'));
        if (!items) setItems([]);
      }
    })();
    return () => { cancelled = true; };
  }, [open, workId, retry]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return <></>;
  return (
    <dialog class="source-picker" open aria-label="更换阅读来源" onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <div class="source-picker-card">
        <div class="source-picker-head">
          <h3>换源</h3>
          <button type="button" class="source-picker-close" aria-label="关闭换源" onClick={() => setOpen(false)}><Icon name="close" /></button>
        </div>
        <p class="source-picker-hint">{hint}</p>
        <div class="source-picker-list">
          {items === null ? (
            <div class="reading-loading" role="status"><span class="reading-spinner" aria-hidden="true" /><span>正在查找来源…</span></div>
          ) : items.length ? items.map(entry => (
            <button
              type="button"
              key={entry.id}
              class={'source-picker-option' + (entry.id === current ? ' is-current' : '')}
              onClick={() => { setOpen(false); onPick?.(entry); }}
            >
              <Icon name="auto_stories" />
              <span class="copy">
                <strong>{entry.sourceName || '阅读来源'}</strong>
                <small>{entry.id === current ? '当前来源 · ' : ''}{[entry.title, entry.author].filter(Boolean).join(' · ') || '同作品'}</small>
              </span>
              <Icon name="chevron_right" />
            </button>
          )) : (
            <>
              <p class="source-picker-empty">这次没有搜到有这个作品的来源，可能是源站暂时不可用。</p>
              <button type="button" class="source-picker-retry" onClick={() => setRetry(value => value + 1)}>重新搜索</button>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
