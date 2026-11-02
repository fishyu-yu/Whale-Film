/** Reading progress helpers shared by cards and the reader. */

import type { Work } from '@yingji/shared';

export interface ReadingCardMeta {
  channel: string;
  favorite?: boolean;
  sourceCount?: number;
  progress?: number;
  progressLabel?: string;
  chapterLine?: string;
  unavailable?: boolean;
}

export function readingCardMeta(work: Work): ReadingCardMeta {
  const state = work.readingState;
  const index = Number(state?.chapterIndex);
  const total = Number(state?.chapterTotal);
  const hasProgress = !!state?.chapterId && Number.isFinite(index) && index >= 0;
  const done = total > 0 ? Math.min(index + 1, total) : index + 1;
  const progress = hasProgress ? (total > 0 ? Math.min(100, Math.max(2, Math.round(((index + 1) / total) * 100))) : 100) : undefined;
  const unit = work.channel === 'comic' ? '话' : '章';
  const head = hasProgress ? `第 ${index + 1} ${unit}` : '';
  const chapterLine = [head, String(state?.chapterTitle ?? '').trim()].filter(Boolean).join(' · ') || undefined;
  return {
    channel: work.channel,
    favorite: !!state?.favorite,
    sourceCount: work.sourceCount,
    progress,
    progressLabel: hasProgress ? `已看 ${done}${total > 0 ? ` / ${total}` : ''} ${unit}` : undefined,
    chapterLine,
    unavailable: work.unavailable,
  };
}

/** Normalised title comparison used for chapter alignment (mirrors reading-identity.normalize). */
export function normalizeTitle(value: string): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}
