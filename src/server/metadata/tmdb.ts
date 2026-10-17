import { z } from "zod";
import { buildImageUrl, DEFAULT_IMAGE_CONFIG, type ImageConfig } from "./images";
import { createTmdbClient, type FetchLike, type TmdbClient } from "./tmdb-client";
import {
  MetadataError,
  type CastMember,
  type Localized,
  type MetadataEpisode,
  type MetadataKind,
  type MetadataProvider,
  type MetadataRef,
  type MetadataSeason,
  type MetadataStatus,
  type MetadataTitle,
  type SearchPage,
  type SearchQuery,
  type SearchResult,
} from "./types";

// TMDB metadata provider. Commercial production use requires a separate
// written agreement with TMDB (https://www.themoviedb.org/api-terms-of-use);
// TMDB_COMMERCIAL_LICENSE_CONFIRMED only records that the operator has one.

export type TmdbConfig = {
  token?: string;
  /** Primary language, e.g. zh-CN. */
  language: string;
  /** Tried in order when the primary language has no value: language tags or "original". */
  fallbackLanguages: string[];
  commercialLicenseConfirmed: boolean;
  production: boolean;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
};

// ---------------------------------------------------------------- schemas

const str = z.string().nullish();
const num = z.number().nullish();

const translation = z.object({
  iso_639_1: z.string(),
  iso_3166_1: z.string().nullish(),
  data: z.object({ title: str, name: str, overview: str }).partial().nullish(),
});

const credits = z
  .object({
    cast: z.array(z.object({ name: z.string(), character: str, profile_path: str, order: num })).nullish(),
    crew: z.array(z.object({ name: z.string(), job: str })).nullish(),
  })
  .nullish();

const searchItem = z.object({
  id: z.number(),
  title: str,
  name: str,
  original_title: str,
  original_name: str,
  overview: str,
  release_date: str,
  first_air_date: str,
  poster_path: str,
  vote_average: num,
  vote_count: num,
  genre_ids: z.array(z.number()).nullish(),
});

const searchPage = z.object({
  page: z.number(),
  total_pages: z.number(),
  total_results: z.number(),
  results: z.array(searchItem),
});

const detail = z.object({
  id: z.number(),
  title: str,
  name: str,
  original_title: str,
  original_name: str,
  overview: str,
  release_date: str,
  first_air_date: str,
  runtime: num,
  episode_run_time: z.array(z.number()).nullish(),
  last_episode_to_air: z.object({ runtime: num }).nullish(),
  genres: z.array(z.object({ id: z.number(), name: z.string() })).nullish(),
  production_countries: z.array(z.object({ iso_3166_1: z.string() })).nullish(),
  origin_country: z.array(z.string()).nullish(),
  original_language: str,
  poster_path: str,
  backdrop_path: str,
  vote_average: num,
  vote_count: num,
  created_by: z.array(z.object({ name: z.string() })).nullish(),
  credits,
  external_ids: z.record(z.string(), z.unknown()).nullish(),
  translations: z.object({ translations: z.array(translation) }).nullish(),
  seasons: z
    .array(
      z.object({
        id: num,
        season_number: z.number(),
        name: str,
        overview: str,
        air_date: str,
        episode_count: num,
        poster_path: str,
      }),
    )
    .nullish(),
});
type Detail = z.infer<typeof detail>;

const season = z.object({
  id: num,
  season_number: z.number(),
  name: str,
  overview: str,
  air_date: str,
  poster_path: str,
  episodes: z
    .array(
      z.object({
        id: num,
        episode_number: z.number(),
        name: str,
        overview: str,
        air_date: str,
        runtime: num,
        still_path: str,
      }),
    )
    .nullish(),
});
type Season = z.infer<typeof season>;

const configuration = z.object({
  images: z.object({
    secure_base_url: z.string(),
    poster_sizes: z.array(z.string()),
    backdrop_sizes: z.array(z.string()),
    profile_sizes: z.array(z.string()),
    still_sizes: z.array(z.string()),
  }),
});

const genreList = z.object({ genres: z.array(z.object({ id: z.number(), name: z.string() })) });

// ---------------------------------------------------------------- helpers

const DAY_MS = 24 * 60 * 60 * 1000;

const clean = (s: string | null | undefined) => {
  const t = s?.trim();
  return t ? t : null;
};

// TMDB fills untranslated episode/season names with generated placeholders.
// They carry no information, so they count as missing and never block a fallback.
const PLACEHOLDER = /^(第\s*\d+\s*[集话話季]|episode\s*\d+|season\s*\d+|épisode\s*\d+|saison\s*\d+)$/i;
export const meaningful = (s: string | null | undefined) => {
  const t = clean(s);
  return t && !PLACEHOLDER.test(t) ? t : null;
};

const yearOf = (date: string | null | undefined) => {
  const y = Number(date?.slice(0, 4));
  return Number.isInteger(y) && y > 1800 ? y : null;
};

function displayNames(language: string, type: "region" | "language") {
  try {
    return new Intl.DisplayNames([language], { type });
  } catch {
    return null;
  }
}

/** ISO code → display name in `language` (CLDR locale data, not a TMDB translation). */
export function regionName(code: string, language: string): string {
  return displayNames(language, "region")?.of(code.toUpperCase()) ?? code;
}

export function languageName(code: string, language: string): string {
  if (code === "xx") return "无对白";
  return displayNames(language, "language")?.of(code) ?? code;
}

function splitTag(tag: string) {
  const [lang, region] = tag.split("-");
  return { lang: lang.toLowerCase(), region: region?.toUpperCase() ?? null };
}

/**
 * Picks a translated field following the language order. "original" means the
 * work's original language. Never invents a translation: when no language
 * has a value the result is { value: null, language: null }.
 */
export function pickTranslation(
  translations: z.infer<typeof translation>[],
  field: "title" | "name" | "overview",
  order: string[],
  originalLanguage: string | null | undefined,
): Localized {
  for (const tag of order) {
    if (tag === "original") {
      if (!originalLanguage) continue;
      const t = translations.find((x) => x.iso_639_1 === originalLanguage && meaningful(x.data?.[field]));
      if (t) return { value: meaningful(t.data?.[field]), language: originalLanguage };
      continue;
    }
    const { lang, region } = splitTag(tag);
    const exact = translations.find(
      (x) => x.iso_639_1 === lang && (!region || x.iso_3166_1 === region) && meaningful(x.data?.[field]),
    );
    if (exact) return { value: meaningful(exact.data?.[field]), language: tag };
  }
  return { value: null, language: null };
}

// ---------------------------------------------------------------- provider

export function tmdbStatus(
  config: Pick<TmdbConfig, "token" | "commercialLicenseConfirmed" | "production">,
): MetadataStatus {
  if (!config.token) return { state: "NOT_CONFIGURED", message: "未设置 TMDB_BEARER_TOKEN（TMDB API 读访问令牌）。" };
  if (config.commercialLicenseConfirmed) return { state: "READY", message: "已配置，运营方已确认 TMDB 商业授权。" };
  if (config.production) {
    return {
      state: "BLOCKED_BY_EXTERNAL_AUTHORIZATION",
      message:
        "生产环境未确认 TMDB 商业授权（TMDB_COMMERCIAL_LICENSE_CONFIRMED=false），已禁止调用。签署 TMDB 商业协议后再开启。",
    };
  }
  return {
    state: "DEVELOPMENT",
    message: "开发模式：尚未确认 TMDB 商业授权，仅供开发测试；生产环境会禁止调用。",
  };
}

export function createTmdbProvider(config: TmdbConfig): MetadataProvider {
  const status = () => tmdbStatus(config);
  let client: TmdbClient | null = null;
  const api = (): TmdbClient => {
    const s = status();
    if (s.state === "NOT_CONFIGURED") throw new MetadataError(s.message, "NOT_CONFIGURED");
    if (s.state === "BLOCKED_BY_EXTERNAL_AUTHORIZATION") throw new MetadataError(s.message, s.state);
    client ??= createTmdbClient({ token: config.token!, fetch: config.fetch, sleep: config.sleep });
    return client;
  };

  const order = [config.language, ...config.fallbackLanguages.filter((l) => l !== config.language)];
  const displayLanguage = config.language;

  // Configuration and genre lists change rarely: cache them in memory for a day.
  let images: { value: ImageConfig; at: number } | null = null;
  const imageConfig = async (): Promise<ImageConfig> => {
    if (images && Date.now() - images.at < DAY_MS) return images.value;
    try {
      const c = await api().get("/configuration", {}, configuration);
      images = {
        value: {
          secureBaseUrl: c.images.secure_base_url,
          posterSizes: c.images.poster_sizes,
          backdropSizes: c.images.backdrop_sizes,
          profileSizes: c.images.profile_sizes,
          stillSizes: c.images.still_sizes,
        },
        at: Date.now(),
      };
      return images.value;
    } catch (err) {
      if (err instanceof MetadataError && (err.code === "AUTH" || err.code === "BLOCKED_BY_EXTERNAL_AUTHORIZATION"))
        throw err;
      return DEFAULT_IMAGE_CONFIG;
    }
  };

  const genres = new Map<MetadataKind, { value: Map<number, string>; at: number }>();
  const genreNames = async (kind: MetadataKind) => {
    const cached = genres.get(kind);
    if (cached && Date.now() - cached.at < DAY_MS) return cached.value;
    try {
      const list = await api().get(`/genre/${kind}/list`, { language: config.language }, genreList);
      const value = new Map(list.genres.map((g) => [g.id, g.name]));
      genres.set(kind, { value, at: Date.now() });
      return value;
    } catch {
      return new Map<number, string>();
    }
  };

  const toResult = (kind: MetadataKind, item: z.infer<typeof searchItem>, img: ImageConfig, g: Map<number, string>) =>
    ({
      ref: { kind, id: String(item.id) },
      name: clean(kind === "movie" ? item.title : item.name) ?? clean(item.original_title ?? item.original_name) ?? "",
      originalName: clean(kind === "movie" ? item.original_title : item.original_name),
      year: yearOf(kind === "movie" ? item.release_date : item.first_air_date),
      overview: clean(item.overview),
      posterUrl: buildImageUrl(img, "poster", item.poster_path, "w342"),
      rating: item.vote_count ? Math.round((item.vote_average ?? 0) * 10) / 10 : null,
      voteCount: item.vote_count ?? null,
      genres: (item.genre_ids ?? []).map((id) => g.get(id)).filter((x): x is string => !!x),
    }) satisfies SearchResult;

  async function searchKind(kind: MetadataKind, q: SearchQuery): Promise<SearchPage> {
    const [page, img, g] = await Promise.all([
      api().get(
        `/search/${kind}`,
        {
          query: q.query,
          language: config.language,
          page: q.page ?? 1,
          include_adult: false,
          ...(kind === "movie" ? { year: q.year } : { first_air_date_year: q.year }),
        },
        searchPage,
      ),
      imageConfig(),
      genreNames(kind),
    ]);
    return {
      results: page.results.map((r) => toResult(kind, r, img, g)),
      page: page.page,
      totalPages: page.total_pages,
      totalResults: page.total_results,
    };
  }

  async function fetchDetail(ref: MetadataRef): Promise<Detail> {
    if (!/^\d+$/.test(ref.id)) throw new MetadataError("TMDB ID 必须是数字", "NOT_FOUND");
    return api().get(
      `/${ref.kind}/${ref.id}`,
      { language: config.language, append_to_response: "credits,external_ids,translations" },
      detail,
    );
  }

  function mapDetail(ref: MetadataRef, d: Detail, img: ImageConfig): MetadataTitle {
    const isMovie = ref.kind === "movie";
    const translations = d.translations?.translations ?? [];
    const field = isMovie ? "title" : "name";
    const originalName = clean(isMovie ? d.original_title : d.original_name);
    let name = pickTranslation(translations, field, order, d.original_language);
    // Without a translations block, trust the localized top-level value.
    if (!name.value && translations.length === 0) {
      const top = clean(isMovie ? d.title : d.name);
      if (top) name = { value: top, language: config.language };
    }
    if (!name.value && originalName) name = { value: originalName, language: d.original_language ?? null };

    let overview = pickTranslation(translations, "overview", order, d.original_language);
    if (!overview.value && translations.length === 0 && clean(d.overview)) {
      overview = { value: clean(d.overview), language: config.language };
    }
    const original = d.original_language
      ? pickTranslation(translations, "overview", ["original"], d.original_language).value
      : null;

    const crew = d.credits?.crew ?? [];
    const director = isMovie
      ? crew.filter((c) => c.job === "Director").map((c) => c.name)
      : (d.created_by ?? []).map((c) => c.name);
    const cast: CastMember[] = (d.credits?.cast ?? [])
      .slice()
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
      .slice(0, 12)
      .map((c) => ({
        name: c.name,
        character: clean(c.character),
        profileUrl: buildImageUrl(img, "profile", c.profile_path),
      }));

    const countryCodes = d.production_countries?.length
      ? d.production_countries.map((c) => c.iso_3166_1)
      : (d.origin_country ?? []);
    const ext: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.external_ids ?? {})) {
      if ((typeof v === "string" && v) || typeof v === "number") ext[k.replace(/_id$/, "")] = String(v);
    }

    const runtime = isMovie ? d.runtime : (d.episode_run_time?.[0] ?? d.last_episode_to_air?.runtime);
    return {
      provider: "tmdb",
      ref,
      requestedLanguage: config.language,
      name,
      originalName,
      overview,
      originalOverview: original,
      year: yearOf(isMovie ? d.release_date : d.first_air_date),
      releaseDate: clean(isMovie ? d.release_date : d.first_air_date),
      genres: (d.genres ?? []).map((g) => g.name),
      countries: [...new Set(countryCodes)].map((c) => regionName(c, displayLanguage)),
      originalLanguage: d.original_language ? languageName(d.original_language, displayLanguage) : null,
      originalLanguageCode: d.original_language ?? null,
      runtimeMin: runtime && runtime > 0 ? runtime : null,
      rating: d.vote_count ? Math.round((d.vote_average ?? 0) * 10) / 10 : null,
      voteCount: d.vote_count ?? null,
      director: director.length ? director.join(" / ") : null,
      cast,
      posterUrl: buildImageUrl(img, "poster", d.poster_path),
      backdropUrl: buildImageUrl(img, "backdrop", d.backdrop_path),
      externalIds: ext,
      sourceName: "TMDB",
      sourceUrl: `https://www.themoviedb.org/${ref.kind}/${ref.id}`,
      seasons: (d.seasons ?? [])
        .map((s) => ({
          number: s.season_number,
          name: meaningful(s.name),
          overview: clean(s.overview),
          airDate: clean(s.air_date),
          episodeCount: s.episode_count ?? null,
          posterUrl: buildImageUrl(img, "poster", s.poster_path),
          providerId: s.id ?? null,
        }))
        .sort((a, b) => a.number - b.number),
    };
  }

  return {
    id: "tmdb",
    displayName: "TMDB",
    providesImages: true,
    attribution: {
      name: "TMDB (The Movie Database)",
      url: "https://www.themoviedb.org/",
      notice: "This website uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.",
    },
    status,

    async search(q) {
      if (q.id) {
        if (!/^\d+$/.test(q.id)) throw new MetadataError("TMDB ID 必须是数字", "NOT_FOUND");
        const kinds: MetadataKind[] = q.kind && q.kind !== "all" ? [q.kind] : ["movie", "tv"];
        const img = await imageConfig();
        const found: SearchResult[] = [];
        for (const kind of kinds) {
          try {
            const d = await fetchDetail({ kind, id: q.id });
            const t = mapDetail({ kind, id: q.id }, d, img);
            found.push({
              ref: t.ref,
              name: t.name.value ?? t.originalName ?? "",
              originalName: t.originalName,
              year: t.year,
              overview: t.overview.value,
              posterUrl: buildImageUrl(img, "poster", d.poster_path, "w342"),
              rating: t.rating,
              voteCount: t.voteCount,
              genres: t.genres,
            });
          } catch (err) {
            if (!(err instanceof MetadataError && err.code === "NOT_FOUND")) throw err;
          }
        }
        return { results: found, page: 1, totalPages: 1, totalResults: found.length };
      }
      if (!q.query?.trim()) return { results: [], page: 1, totalPages: 0, totalResults: 0 };
      if (q.kind === "movie" || q.kind === "tv") return searchKind(q.kind, q);
      const [movies, shows] = await Promise.all([searchKind("movie", q), searchKind("tv", q)]);
      // Interleave so both kinds are visible on the first page.
      const results: SearchResult[] = [];
      for (let i = 0; i < Math.max(movies.results.length, shows.results.length); i++) {
        if (movies.results[i]) results.push(movies.results[i]);
        if (shows.results[i]) results.push(shows.results[i]);
      }
      return {
        results,
        page: q.page ?? 1,
        totalPages: Math.max(movies.totalPages, shows.totalPages),
        totalResults: movies.totalResults + shows.totalResults,
      };
    },

    async getTitle(ref) {
      const [d, img] = await Promise.all([fetchDetail(ref), imageConfig()]);
      return mapDetail(ref, d, img);
    },

    async getSeason(ref, number, opts) {
      if (ref.kind !== "tv") throw new MetadataError("只有剧集有季信息", "NOT_FOUND");
      const path = `/tv/${ref.id}/season/${number}`;
      const tags = order
        .map((t) => (t === "original" ? (opts?.originalLanguage ?? null) : t))
        .filter(Boolean) as string[];
      const unique = [...new Set(tags)].slice(0, 3);
      const img = await imageConfig();
      // One request per language; the first is required, fallbacks are best effort.
      const responses: { tag: string; data: Season }[] = [];
      for (const [i, tag] of unique.entries()) {
        try {
          responses.push({ tag, data: await api().get(path, { language: tag }, season) });
        } catch (err) {
          if (i === 0) throw err;
        }
      }
      const primary = responses[0].data;
      const pick = (get: (s: Season) => string | null | undefined, filter = meaningful): Localized => {
        for (const r of responses) {
          const v = filter(get(r.data));
          if (v) return { value: v, language: r.tag };
        }
        return { value: null, language: null };
      };
      const episodes: MetadataEpisode[] = (primary.episodes ?? []).map((ep) => {
        const find = (s: Season) => s.episodes?.find((e) => e.episode_number === ep.episode_number);
        return {
          number: ep.episode_number,
          name: pick((s) => find(s)?.name),
          overview: pick((s) => find(s)?.overview, clean),
          airDate: clean(ep.air_date),
          runtimeMin: ep.runtime && ep.runtime > 0 ? ep.runtime : null,
          stillUrl: buildImageUrl(img, "still", ep.still_path),
          providerId: ep.id ?? null,
        };
      });
      return {
        number: primary.season_number,
        name: pick((s) => s.name),
        overview: pick((s) => s.overview, clean),
        airDate: clean(primary.air_date),
        posterUrl: buildImageUrl(img, "poster", primary.poster_path),
        providerId: primary.id ?? null,
        episodes,
      } satisfies MetadataSeason;
    },
  };
}
