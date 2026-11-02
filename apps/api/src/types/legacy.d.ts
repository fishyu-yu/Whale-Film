/* Hand-written declarations for the JS provider adapters kept as .mjs.
   They are exercised by contract tests; typing them here keeps the rest strict. */

declare module '*/venera-runtime.mjs' {
  export function createVeneraRuntime(source: { id: string; name: string; config: { script: string } }): Promise<{
    name: string; key: string; version: string;
    categories(): Promise<unknown[]>;
    category(category: unknown, options?: { cursor?: string | null; genre?: string }): Promise<{ title: string; comics: Record<string, unknown>[]; hasMore: boolean; nextCursor: string | null }>;
    search(query: string, options?: { genre?: string }): Promise<{ comics: Record<string, unknown>[]; maxPage: number; categoryFiltered: boolean }>;
    explore(options?: { cursor?: string | null }): Promise<{ title: string; comics: Record<string, unknown>[]; hasMore: boolean; nextCursor: string | null }>;
    loadInfo(comicId: string): Promise<Record<string, unknown>>;
    loadChapters(comicId: string): Promise<{ id: string; title: string }[]>;
    primeChapters?(comicId: string, info: Record<string, unknown>): { id: string; title: string }[];
    loadImages(comicId: string, chapterId: string): Promise<{ url: string; fallback?: string }[]>;
  }>;
  export function fetchVeneraScript(url: string): Promise<string>;
}

declare module '*/comic-search-jobs.mjs' {
  export function createComicSearchJobs(options: Record<string, unknown>): {
    search(key: string, sources: unknown[], options?: { progressive?: boolean }): Promise<{
      items: never[]; errors: string[]; pending: boolean; completed: number; total: number; pollCursor?: string | null;
    }>;
    clear(): void;
  };
}

declare module '*/comic-browse-pages.mjs' {
  export function createComicBrowsePages(options: Record<string, unknown>): {
    browse(sourceId: string, options: Record<string, unknown>): Promise<Record<string, unknown>>;
    clear(): void;
  };
}

declare module '*/comic-categories.mjs' {
  export function comicGenres(comic: Record<string, unknown>): string[];
  export function optionValue(option: unknown): string;
  export function optionDefaults(groups: unknown, category?: unknown): unknown[];
  export function isComicGenreCategory(category: unknown): boolean;
  export function createComicCategories(options: Record<string, unknown>): {
    get(options?: { wait?: number }): Promise<{ items: unknown[]; bySource: Record<string, unknown[]>; rawBySource: Record<string, unknown[]>; errors: string[]; ready: string[] }>;
    getFor(ids: string[], options?: { wait?: number }): Promise<{ rawBySource: Record<string, unknown[]>; ready: string[] }>;
    clear(): void;
  };
}

declare module '*/comic-shelf-genres.mjs' {
  export function normalizeGenreName(name: string): string;
  export function comicGenreMatchKey(name: string): string;
  export function clusterShelfGenres(items: unknown[]): { key: string; genre: string; name: string; aliases: string[]; sourceCount: number }[];
  export function planSourceTasks(genres: unknown[], bySource: Record<string, unknown[]>): { sourceId: string; picks: unknown[] }[];
  export function weekBuildAnchor(reference: number, options?: { weekday?: number; hour?: number }): number;
  export function nextWeekBuild(reference: number, options?: { weekday?: number; hour?: number }): number;
}

declare module '*/comic-source-checks.mjs' {
  export function probeComicSource(source: unknown, options?: Record<string, unknown>): Promise<{ ok: boolean; reason: string; [k: string]: unknown }>;
  export function createComicSourceChecks(options: Record<string, unknown>): {
    start(): Promise<unknown>;
    get(id: string): unknown;
    apply(id: string, action: string, ids?: string[]): Promise<unknown>;
  };
}

declare module '*/comic-source-probe-pool.mjs' {
  export function createComicSourceProbePool(options?: Record<string, unknown>): {
    concurrency: number;
    run(source: unknown): Promise<{ ok: boolean; reason: string; [k: string]: unknown }>;
  };
}

declare module '*/reading-identity.mjs' {
  export function normalize(value: unknown): string;
  export function alignChapter(
    state: { chapterId?: string | null; chapterTitle?: string | null; position?: number; page?: number } | null,
    chapters?: { id: string; title: string }[],
  ): { chapterId: string | null; position: number; page: number; matchedBy: string; requiresChoice: boolean } | null;
}

declare module '*/providers.mjs' {
  export class SourceError extends Error { code: string }
  export function validateSource(input: unknown): { name: string; kind: 'comic' | 'novel'; engine: string; enabled: boolean; config: Record<string, unknown> };
  export function probeSource(source: unknown, options?: { online?: boolean }): Promise<Record<string, unknown>>;
  export function searchSource(source: unknown, query: string): Promise<{ items: { externalId: string; title: string; author: string; summary: string; cover: string; url: string; sourceName?: string }[]; hasMore: boolean }>;
  export function getSourceChapters(source: unknown, entry: unknown): Promise<{ id: string; title: string; number: number; order?: number }[]>;
  export function getSourceContent(source: unknown, entry: unknown, chapter: unknown): Promise<{
    type: 'images' | 'text'; pages?: { url: string; fallback?: string }[]; paragraphs?: string[];
    attribution?: string; accessNote?: string; sourceUrl?: string; licenseUrl?: string;
  }>;
  export function fetchSourceImage(source: unknown, url: string, headers?: Record<string, string>): Promise<{ data: Buffer; mime: string }>;
  export function fetchReadingBytes(url: string, options?: Record<string, unknown>): Promise<{ data: Buffer; mime: string }>;
}

declare module '*/legado-source.mjs' {
  export class LegadoSourceError extends Error { code: string }
  export function checkedUrl(value: unknown, base?: string): string;
  export function validateLegadoRule(input: unknown): Record<string, unknown>;
  export function importLegadoSource(json: unknown): { name: string; kind: 'novel'; engine: string; enabled: boolean; config: Record<string, unknown> };
  export const legadoAdapter: {
    search(source: unknown, query: string): Promise<{ items: { externalId: string; title: string; author: string; summary: string; cover: string; url: string }[]; hasMore: boolean }>;
    chapters(source: unknown, entry: unknown): Promise<{ id: string; title: string; number: number }[]>;
    content(source: unknown, entry: unknown, chapter: unknown): Promise<{ type: string; paragraphs?: string[]; pages?: { url: string }[] }>;
  };
}

declare module '*/legado-net.mjs' {
  export function fetchLegadoText(url: string, options?: Record<string, unknown>): Promise<{ text: string; data?: Buffer; mime?: string }>;
}
