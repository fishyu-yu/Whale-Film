// The metadata provider contract. Metadata (names, overviews, artwork, seasons)
// is kept separate from media files: a provider here never knows where the
// video lives. Framework-agnostic: no "server-only", no database access.

export type MetadataKind = "movie" | "tv";

/** Provider-scoped reference. TMDB ids are only unique per kind. */
export type MetadataRef = { kind: MetadataKind; id: string };

export function refKey(ref: MetadataRef): string {
  return `${ref.kind}:${ref.id}`;
}

export function parseRef(key: string): MetadataRef | null {
  const m = /^(movie|tv):([A-Za-z0-9_-]{1,64})$/.exec(key);
  return m ? { kind: m[1] as MetadataKind, id: m[2] } : null;
}

export const kindToTitleType = (k: MetadataKind) => (k === "movie" ? "MOVIE" : "SERIES") as "MOVIE" | "SERIES";
export const titleTypeToKind = (t: "MOVIE" | "SERIES"): MetadataKind => (t === "MOVIE" ? "movie" : "tv");

export type MetadataState =
  /** Calls allowed. */
  | "READY"
  /** Calls allowed outside production only; commercial licence not confirmed. */
  | "DEVELOPMENT"
  | "NOT_CONFIGURED"
  /** Configured, but the operator has not confirmed the required external licence. */
  | "BLOCKED_BY_EXTERNAL_AUTHORIZATION";

export type MetadataStatus = { state: MetadataState; message: string };

export const isUsable = (s: MetadataStatus) => s.state === "READY" || s.state === "DEVELOPMENT";

/** A text value and the language it was taken from (null when no value exists). */
export type Localized = { value: string | null; language: string | null };

export type SearchQuery = {
  query?: string;
  kind?: MetadataKind | "all";
  year?: number;
  /** Look up one id directly (TMDB ID). */
  id?: string;
  page?: number;
};

export type SearchResult = {
  ref: MetadataRef;
  name: string;
  originalName: string | null;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  rating: number | null;
  voteCount: number | null;
  genres: string[];
};

export type SearchPage = { results: SearchResult[]; page: number; totalPages: number; totalResults: number };

export type CastMember = { name: string; character: string | null; profileUrl: string | null };

export type SeasonSummary = {
  number: number;
  name: string | null;
  overview: string | null;
  airDate: string | null;
  episodeCount: number | null;
  posterUrl: string | null;
  providerId: number | null;
};

export type MetadataTitle = {
  provider: string;
  ref: MetadataRef;
  /** Language the provider was asked for (e.g. zh-CN). */
  requestedLanguage: string;
  name: Localized;
  originalName: string | null;
  overview: Localized;
  originalOverview: string | null;
  year: number | null;
  releaseDate: string | null;
  genres: string[];
  /** Display names in the configured language, e.g. "美国". */
  countries: string[];
  /** Display name of the original language, e.g. "英语". */
  originalLanguage: string | null;
  /** ISO 639-1 code of the original language, e.g. "en". */
  originalLanguageCode: string | null;
  runtimeMin: number | null;
  rating: number | null;
  voteCount: number | null;
  /** Director(s) for movies, creators for series. */
  director: string | null;
  cast: CastMember[];
  posterUrl: string | null;
  backdropUrl: string | null;
  externalIds: Record<string, string>;
  sourceName: string;
  sourceUrl: string | null;
  seasons: SeasonSummary[];
};

export type MetadataEpisode = {
  number: number;
  name: Localized;
  overview: Localized;
  airDate: string | null;
  runtimeMin: number | null;
  stillUrl: string | null;
  providerId: number | null;
};

export type MetadataSeason = {
  number: number;
  name: Localized;
  overview: Localized;
  airDate: string | null;
  posterUrl: string | null;
  providerId: number | null;
  episodes: MetadataEpisode[];
};

export type Attribution = {
  name: string;
  url: string;
  /** Notice shown on /credits when this provider's data is in use. */
  notice: string;
};

export interface MetadataProvider {
  id: string;
  displayName: string;
  attribution: Attribution;
  /** Whether artwork URLs may be offered for import (still requires admin confirmation). */
  providesImages: boolean;
  status(): MetadataStatus;
  search(query: SearchQuery): Promise<SearchPage>;
  getTitle(ref: MetadataRef): Promise<MetadataTitle>;
  getSeason(ref: MetadataRef, season: number, opts?: { originalLanguage?: string | null }): Promise<MetadataSeason>;
}

export type MetadataErrorCode =
  | "NOT_CONFIGURED"
  | "BLOCKED_BY_EXTERNAL_AUTHORIZATION"
  | "AUTH"
  | "RATE_LIMITED"
  | "NOT_FOUND"
  | "UPSTREAM"
  | "INVALID_RESPONSE";

export class MetadataError extends Error {
  constructor(
    message: string,
    readonly code: MetadataErrorCode,
    readonly status?: number,
  ) {
    super(message);
    this.name = "MetadataError";
  }
}

/** Chinese message for the admin UI. */
export function describeMetadataError(err: unknown): string {
  if (!(err instanceof MetadataError)) return (err as Error)?.message || "未知错误";
  switch (err.code) {
    case "NOT_CONFIGURED":
      return "元数据服务未配置。";
    case "BLOCKED_BY_EXTERNAL_AUTHORIZATION":
      return "BLOCKED_BY_EXTERNAL_AUTHORIZATION：尚未确认元数据服务的商业使用授权。";
    case "AUTH":
      return "元数据服务拒绝了凭证（401），请检查令牌。";
    case "RATE_LIMITED":
      return "请求过于频繁（429），请稍后重试。";
    case "NOT_FOUND":
      return "元数据服务中不存在该作品。";
    case "UPSTREAM":
      return `元数据服务暂时不可用${err.status ? `（HTTP ${err.status}）` : ""}，请稍后重试。`;
    case "INVALID_RESPONSE":
      return "元数据服务返回了无法识别的数据。";
  }
}
