import { asArray, asRecord, getJson, num, str, yearOf, type FetchLike } from "./http";
import {
  MetadataError,
  type MetadataProvider,
  type MetadataRef,
  type MetadataSeason,
  type MetadataTitle,
  type SearchResult,
} from "./types";

// OMDb API (https://www.omdbapi.com/): IMDb-derived data in English. A free key
// allows about 1000 requests a day for personal use; commercial use needs a
// paid plan from OMDb. The key is set in the admin console.

const BASE = "https://www.omdbapi.com/";
const LANG = "en";
const none = { value: null, language: null };
const text = (v: string | null) => (v ? { value: v, language: LANG } : none);
const na = (v: unknown) => {
  const s = str(v);
  return s && s !== "N/A" ? s : null;
};
const list = (v: unknown) =>
  (na(v) ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export type OmdbConfig = {
  enabled: boolean;
  apiKey?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
};

export function createOmdbProvider(config: OmdbConfig): MetadataProvider {
  const status = (): ReturnType<MetadataProvider["status"]> =>
    !config.enabled
      ? { state: "NOT_CONFIGURED", message: "已在设置中停用。" }
      : !config.apiKey
        ? { state: "NOT_CONFIGURED", message: "未设置 OMDb API 密钥。请在后台“元数据”页的备用来源设置中填写。" }
        : { state: "READY", message: "已配置。英文资料；免费密钥每天约 1000 次，商用需付费套餐。" };

  async function call(params: Record<string, string>) {
    const s = status();
    if (s.state !== "READY") throw new MetadataError(s.message, "NOT_CONFIGURED");
    const body = asRecord(
      await getJson(config.fetch, `${BASE}?${new URLSearchParams({ apikey: config.apiKey!, ...params })}`, {
        sleep: config.sleep,
      }),
    );
    if (body.Response === "False") {
      const err = str(body.Error) ?? "";
      if (/invalid api key/i.test(err)) throw new MetadataError("OMDb rejected the API key", "AUTH");
      if (/limit/i.test(err)) throw new MetadataError(err, "RATE_LIMITED");
      if (/not found/i.test(err)) throw new MetadataError(err, "NOT_FOUND");
      throw new MetadataError(err || "OMDb error", "UPSTREAM");
    }
    return body;
  }

  const kindOfType = (t: unknown) => (t === "movie" ? ("movie" as const) : t === "series" ? ("tv" as const) : null);

  return {
    id: "omdb",
    displayName: "OMDb（备用）",
    providesImages: false,
    attribution: { name: "OMDb API", url: "https://www.omdbapi.com/", notice: "部分资料来自 OMDb API。" },
    status,

    async search(q) {
      const empty = { results: [], page: 1, totalPages: 0, totalResults: 0 };
      if (q.id) {
        const body = await call({ i: q.id });
        const kind = kindOfType(body.Type);
        if (!kind) return empty;
        return { results: [toResult(body, kind)], page: 1, totalPages: 1, totalResults: 1 };
      }
      const query = q.query?.trim();
      if (!query) return empty;
      const page = q.page ?? 1;
      let body: Record<string, unknown>;
      try {
        body = await call({
          s: query,
          page: String(page),
          ...(q.kind && q.kind !== "all" ? { type: q.kind === "movie" ? "movie" : "series" } : {}),
          ...(q.year ? { y: String(q.year) } : {}),
        });
      } catch (err) {
        if (err instanceof MetadataError && err.code === "NOT_FOUND") return empty;
        throw err;
      }
      const results = asArray(body.Search).flatMap((r) => {
        const row = asRecord(r);
        const kind = kindOfType(row.Type);
        return kind ? [toResult(row, kind)] : [];
      });
      const total = num(body.totalResults) ?? results.length;
      return { results, page, totalPages: Math.ceil(total / 10), totalResults: total };
    },

    async getTitle(ref: MetadataRef): Promise<MetadataTitle> {
      const b = await call({ i: ref.id, plot: "full" });
      const runtime = /(\d+)/.exec(na(b.Runtime) ?? "");
      const seasons = num(b.totalSeasons) ?? 0;
      return {
        provider: "omdb",
        ref,
        requestedLanguage: LANG,
        name: text(na(b.Title)),
        originalName: na(b.Title),
        overview: text(na(b.Plot)),
        originalOverview: null,
        year: yearOf(na(b.Year)),
        releaseDate: null,
        genres: list(b.Genre),
        countries: list(b.Country),
        originalLanguage: list(b.Language)[0] ?? null,
        originalLanguageCode: null,
        runtimeMin: runtime ? Number(runtime[1]) : null,
        rating: num(na(b.imdbRating)),
        voteCount: num((na(b.imdbVotes) ?? "").replace(/,/g, "")),
        director: na(b.Director),
        cast: list(b.Actors).map((name) => ({ name, character: null, profileUrl: null })),
        posterUrl: na(b.Poster),
        backdropUrl: null,
        externalIds: { imdb: ref.id },
        sourceName: "OMDb",
        sourceUrl: `https://www.imdb.com/title/${ref.id}/`,
        seasons: Array.from({ length: seasons }, (_, i) => ({
          number: i + 1,
          name: null,
          overview: null,
          airDate: null,
          episodeCount: null,
          posterUrl: null,
          providerId: null,
        })),
      };
    },

    async getSeason(ref, number): Promise<MetadataSeason> {
      const b = await call({ i: ref.id, Season: String(number) });
      return {
        number,
        name: none,
        overview: none,
        airDate: null,
        posterUrl: null,
        providerId: null,
        episodes: asArray(b.Episodes).flatMap((e) => {
          const row = asRecord(e);
          const n = num(na(row.Episode));
          return n == null
            ? []
            : [
                {
                  number: n,
                  name: text(na(row.Title)),
                  overview: none,
                  airDate: na(row.Released),
                  runtimeMin: null,
                  stillUrl: null,
                  providerId: null,
                },
              ];
        }),
      };
    },
  };

  function toResult(row: Record<string, unknown>, kind: "movie" | "tv"): SearchResult {
    return {
      ref: { kind, id: String(row.imdbID) },
      name: na(row.Title) ?? String(row.imdbID),
      originalName: na(row.Title),
      year: yearOf(na(row.Year)),
      overview: na(row.Plot),
      posterUrl: na(row.Poster),
      rating: num(na(row.imdbRating)),
      voteCount: null,
      genres: list(row.Genre),
    };
  }
}
