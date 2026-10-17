import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { ProviderError, type MediaProvider, type ProviderFile } from "@/server/providers/types";
import type {
  MetadataProvider,
  MetadataRef,
  MetadataSeason,
  MetadataTitle,
  SearchResult,
} from "@/server/metadata/types";

// Integration tests run against a real PostgreSQL database with all
// migrations applied. They are skipped unless INTEGRATION_DATABASE_URL is set:
//   INTEGRATION_DATABASE_URL=postgres://... npm test
export const DB_URL = process.env.INTEGRATION_DATABASE_URL;

export function connect() {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL, max: 1, idleTimeoutMillis: 1 }) });
}

export const RUN = `it${Date.now().toString(36)}`;

/** In-memory media provider with controllable pages and failures. */
export function fakeMediaProvider(state: {
  files: ProviderFile[];
  /** Throw on these page indexes (0-based); value = number of times to fail (Infinity = always). */
  failPages?: Record<number, number>;
  error?: () => Error;
}): MediaProvider & { calls: number } {
  const failures = { ...(state.failPages ?? {}) };
  const p = {
    calls: 0,
    getCapabilities: () => ({
      supported: true,
      listFiles: true,
      playback: true,
      expiringUrls: false,
      requiresCredentials: false,
      authorization: "none" as const,
    }),
    validateConnection: async () => ({ ok: true as const }),
    async listFiles(opts?: { cursor?: string; pageSize?: number }) {
      p.calls++;
      const size = opts?.pageSize ?? 2;
      const start = Number(opts?.cursor ?? 0);
      const index = Math.floor(start / size);
      if ((failures[index] ?? 0) > 0) {
        failures[index]--;
        throw state.error?.() ?? new ProviderError("upstream timeout", "UPSTREAM");
      }
      const end = start + size;
      return { files: state.files.slice(start, end), nextCursor: end < state.files.length ? String(end) : null };
    },
    getFileInfo: async (key: string) => state.files.find((f) => f.key === key) ?? null,
    getPlaybackSource: async (key: string) => ({ url: `https://media.example/${key}`, mimeType: "video/mp4" }),
    disconnect: async () => {},
  };
  return p;
}

export const file = (path: string): ProviderFile => ({
  key: path,
  name: path.split("/").pop()!,
  path,
  size: 100,
  mimeType: path.endsWith(".mkv") ? "video/x-matroska" : "video/mp4",
  folderId: path.split("/").slice(0, -1).join("/"),
});

/** TMDB-shaped fake metadata provider (id "tmdb", numeric refs) with mutable records. */
export function fakeTmdb(records: { titles: MetadataTitle[]; seasons?: Record<string, MetadataSeason> }) {
  const key = (r: MetadataRef) => `${r.kind}:${r.id}`;
  const p: MetadataProvider & { calls: number } = {
    calls: 0,
    id: "tmdb",
    displayName: "TMDB (fake)",
    providesImages: true,
    attribution: { name: "fake", url: "https://example.org", notice: "fake" },
    status: () => ({ state: "READY", message: "fake" }),
    async search(q) {
      const rows = records.titles.filter(
        (t) => !q.query || t.name.value?.includes(q.query) || t.originalName?.includes(q.query),
      );
      const results: SearchResult[] = rows.map((t) => ({
        ref: t.ref,
        name: t.name.value ?? "",
        originalName: t.originalName,
        year: t.year,
        overview: t.overview.value,
        posterUrl: t.posterUrl,
        rating: t.rating,
        voteCount: t.voteCount,
        genres: t.genres,
      }));
      return { results, page: 1, totalPages: 1, totalResults: results.length };
    },
    async getTitle(ref) {
      p.calls++;
      const t = records.titles.find((x) => key(x.ref) === key(ref));
      if (!t) throw new Error("not found");
      return structuredClone(t);
    },
    async getSeason(ref, n) {
      const s = records.seasons?.[`${key(ref)}/${n}`];
      if (!s) throw new Error("no season");
      return structuredClone(s);
    },
  };
  return p;
}

export function metaTitle(
  over: Omit<Partial<MetadataTitle>, "name"> & { ref: MetadataRef; name: string },
): MetadataTitle {
  const { name, ...rest } = over;
  return {
    provider: "tmdb",
    requestedLanguage: "zh-CN",
    name: { value: name, language: "zh-CN" },
    originalName: null,
    overview: { value: null, language: null },
    originalOverview: null,
    year: 2020,
    releaseDate: null,
    genres: [],
    countries: [],
    originalLanguage: null,
    originalLanguageCode: null,
    runtimeMin: null,
    rating: null,
    voteCount: null,
    director: null,
    cast: [],
    posterUrl: null,
    backdropUrl: null,
    externalIds: {},
    sourceName: "TMDB",
    sourceUrl: null,
    seasons: [],
    ...rest,
  };
}
