import { asArray, asRecord, getJson, num, plain, str, yearOf, type FetchLike } from "./http";
import {
  MetadataError,
  type MetadataProvider,
  type MetadataSeason,
  type MetadataTitle,
  type SearchResult,
} from "./types";

// TVmaze (https://www.tvmaze.com/api): free, no key, TV series only, English
// data, CC BY-SA (attribution required). Used as a backup for series.

const BASE = "https://api.tvmaze.com";
const LANG = "en";
const none = { value: null, language: null };
const text = (v: string | null) => (v ? { value: v, language: LANG } : none);

export type TvmazeConfig = { enabled: boolean; fetch?: FetchLike; sleep?: (ms: number) => Promise<void> };

function toResult(show: Record<string, unknown>): SearchResult {
  const image = asRecord(show.image);
  return {
    ref: { kind: "tv", id: String(show.id) },
    name: str(show.name) ?? String(show.id),
    originalName: str(show.name),
    year: yearOf(show.premiered),
    overview: plain(show.summary),
    posterUrl: str(image.medium) ?? str(image.original),
    rating: num(asRecord(show.rating).average),
    voteCount: null,
    genres: asArray<string>(show.genres).filter((g) => typeof g === "string"),
  };
}

export function createTvmazeProvider(config: TvmazeConfig): MetadataProvider {
  const get = (path: string) => getJson(config.fetch, `${BASE}${path}`, { sleep: config.sleep });
  const ensureTv = (kind: string) => {
    if (kind !== "tv") throw new MetadataError("TVmaze only has TV series", "NOT_FOUND");
  };

  return {
    id: "tvmaze",
    displayName: "TVmaze（剧集备用）",
    providesImages: true,
    attribution: {
      name: "TVmaze",
      url: "https://www.tvmaze.com/",
      notice: "部分剧集资料来自 TVmaze（CC BY-SA 许可）。",
    },
    status: () =>
      config.enabled
        ? { state: "READY", message: "免费，无需密钥，仅剧集，英文资料（CC BY-SA，需署名）。" }
        : { state: "NOT_CONFIGURED", message: "已在设置中停用。" },

    async search(q) {
      if (q.kind === "movie") return { results: [], page: 1, totalPages: 0, totalResults: 0 };
      if (q.id) {
        const show = asRecord(await get(`/shows/${encodeURIComponent(q.id)}`));
        return { results: [toResult(show)], page: 1, totalPages: 1, totalResults: 1 };
      }
      const query = q.query?.trim();
      if (!query) return { results: [], page: 1, totalPages: 0, totalResults: 0 };
      const rows = asArray(await get(`/search/shows?q=${encodeURIComponent(query)}`));
      let results = rows.map((r) => toResult(asRecord(asRecord(r).show)));
      if (q.year) results = results.filter((r) => r.year === q.year);
      return { results, page: 1, totalPages: 1, totalResults: results.length };
    },

    async getTitle(ref): Promise<MetadataTitle> {
      ensureTv(ref.kind);
      const show = asRecord(await get(`/shows/${encodeURIComponent(ref.id)}?embed[]=cast&embed[]=seasons`));
      const embedded = asRecord(show._embedded);
      const image = asRecord(show.image);
      const network = asRecord(show.network ?? show.webChannel);
      const country = str(asRecord(network.country).name);
      return {
        provider: "tvmaze",
        ref,
        requestedLanguage: LANG,
        name: text(str(show.name)),
        originalName: str(show.name),
        overview: text(plain(show.summary)),
        originalOverview: null,
        year: yearOf(show.premiered),
        releaseDate: str(show.premiered),
        genres: asArray<string>(show.genres).filter((g) => typeof g === "string"),
        countries: country ? [country] : [],
        originalLanguage: str(show.language),
        originalLanguageCode: null,
        runtimeMin: num(show.runtime) ?? num(show.averageRuntime),
        rating: num(asRecord(show.rating).average),
        voteCount: null,
        director: null,
        cast: asArray(embedded.cast)
          .slice(0, 12)
          .map((c) => {
            const row = asRecord(c);
            return {
              name: str(asRecord(row.person).name) ?? "",
              character: str(asRecord(row.character).name),
              profileUrl: str(asRecord(asRecord(row.person).image).medium),
            };
          })
          .filter((c) => c.name),
        posterUrl: str(image.original) ?? str(image.medium),
        backdropUrl: null,
        externalIds: {
          tvmaze: String(show.id),
          ...(str(asRecord(show.externals).imdb) ? { imdb: str(asRecord(show.externals).imdb)! } : {}),
        },
        sourceName: "TVmaze",
        sourceUrl: str(show.url),
        seasons: asArray(embedded.seasons)
          .map((s) => asRecord(s))
          .filter((s) => num(s.number) != null && (num(s.number) as number) > 0)
          .map((s) => ({
            number: num(s.number) as number,
            name: str(s.name),
            overview: plain(s.summary),
            airDate: str(s.premiereDate),
            episodeCount: num(s.episodeOrder),
            posterUrl: str(asRecord(s.image).medium),
            providerId: null,
          })),
      };
    },

    async getSeason(ref, number): Promise<MetadataSeason> {
      ensureTv(ref.kind);
      const seasons = asArray(await get(`/shows/${encodeURIComponent(ref.id)}/seasons`)).map((s) => asRecord(s));
      const season = seasons.find((s) => num(s.number) === number);
      if (!season) throw new MetadataError(`No season ${number}`, "NOT_FOUND");
      const episodes = asArray(await get(`/seasons/${season.id}/episodes`)).map((e) => asRecord(e));
      return {
        number,
        name: text(str(season.name)),
        overview: text(plain(season.summary)),
        airDate: str(season.premiereDate),
        posterUrl: str(asRecord(season.image).medium),
        providerId: null,
        episodes: episodes
          .filter((e) => num(e.number) != null)
          .map((e) => ({
            number: num(e.number) as number,
            name: text(str(e.name)),
            overview: text(plain(e.summary)),
            airDate: str(e.airdate),
            runtimeMin: num(e.runtime),
            stillUrl: str(asRecord(e.image).medium),
            providerId: null,
          })),
      };
    },
  };
}
