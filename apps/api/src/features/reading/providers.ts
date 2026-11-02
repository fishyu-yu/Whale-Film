/** Typed façade over the JS provider adapters (legacy modules kept as .mjs). */

import {
  validateSource as validateSourceJs,
  probeSource as probeSourceJs,
  searchSource as searchSourceJs,
  getSourceChapters as getSourceChaptersJs,
  getSourceContent as getSourceContentJs,
  fetchSourceImage as fetchSourceImageJs,
  SourceError,
} from './providers.mjs';

export { SourceError };

export interface ReadingSourceRecord {
  id: string;
  name: string;
  kind: 'comic' | 'novel';
  engine: string;
  enabled: boolean;
  config: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}

export interface SourceItem {
  externalId: string;
  title: string;
  author: string;
  summary: string;
  cover: string;
  url: string;
  sourceName?: string;
  [k: string]: unknown;
}

export interface SourceChapter {
  id: string;
  title: string;
  number: number;
  order?: number;
  [k: string]: unknown;
}

export interface SourceContent {
  type: 'images' | 'text';
  pages?: { url: string; fallback?: string }[];
  paragraphs?: string[];
  attribution?: string;
  accessNote?: string;
  sourceUrl?: string;
  licenseUrl?: string;
}

export function validateSource(input: unknown): { name: string; kind: 'comic' | 'novel'; engine: string; enabled: boolean; config: Record<string, unknown> } {
  return validateSourceJs(input as never);
}

export function probeSource(source: ReadingSourceRecord, options?: { online?: boolean }): Promise<Record<string, unknown>> {
  return probeSourceJs(source as never, options as never);
}

export function searchSource(source: ReadingSourceRecord, query: string): Promise<{ items: SourceItem[]; hasMore: boolean }> {
  return searchSourceJs(source as never, query) as never;
}

export function getSourceChapters(source: ReadingSourceRecord, entry: { externalId: string; title: string; author: string }): Promise<SourceChapter[]> {
  return getSourceChaptersJs(source as never, entry as never) as never;
}

export function getSourceContent(source: ReadingSourceRecord, entry: { externalId: string; title: string; author: string }, chapter: { id: string }): Promise<SourceContent> {
  return getSourceContentJs(source as never, entry as never, chapter as never) as never;
}

export function fetchSourceImage(source: ReadingSourceRecord, url: string, headers?: Record<string, string>): Promise<{ data: Buffer; mime: string }> {
  return fetchSourceImageJs(source as never, url, headers) as never;
}
