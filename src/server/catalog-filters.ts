// Pure catalog logic shared by the 映集 pages, the /api/v1/catalog endpoint
// and tests. Mirrors the filtering rules of the original static frontend
// (frontend/prototype/app.js): channel, region, genre, "before year",
// language, multi-word search and curated/newest/oldest/title sorting.
import type { Prisma } from "@/generated/prisma/client";
import { parseLibraryView, type LibraryView } from "./cloud/catalog-resolver";
import { sizedImage } from "./metadata/images";
import { visibleTitleWhere } from "./title-access";

export type Channel = "movie" | "tv" | "anime";
export type SortKey = "curated" | "newest" | "oldest" | "title";

export const CHANNEL_NAMES: Record<Channel, string> = { movie: "电影", tv: "电视剧", anime: "动漫" };
export const SORT_KEYS: SortKey[] = ["curated", "newest", "oldest", "title"];
export const YEAR_PRESETS = ["2026", "2025", "2024", "2023", "2022", "2020", "2015", "2010", "2000", "1990"];

const PRIORITY_REGIONS = ["中国大陆", "中国香港", "美国", "日本", "韩国", "英国", "法国"];
const PRIORITY_LANGUAGES = ["普通话", "粤语", "英语", "日语", "韩语", "法语", "德语", "西班牙语"];

export type CatalogFilters = {
  q?: string;
  channel?: Channel;
  genre?: string;
  region?: string;
  /** Strictly earlier than this year. */
  yearBefore?: number;
  language?: string;
  sort?: SortKey;
  /** Library view: everything (default), shared global sources, or the viewer's own drives. */
  lib?: LibraryView;
};

export function channelOf(t: { type: "MOVIE" | "SERIES"; isAnime: boolean }): Channel {
  if (t.isAnime) return "anime";
  return t.type === "SERIES" ? "tv" : "movie";
}

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/** Parses and validates URL search params (same names as the static frontend). */
export function parseFilters(sp: Params): CatalogFilters {
  const channel = one(sp.channel);
  const sort = one(sp.sort);
  const year = Number(one(sp.year));
  return {
    q: one(sp.q)?.slice(0, 100),
    channel: channel && channel in CHANNEL_NAMES ? (channel as Channel) : undefined,
    genre: one(sp.genre)?.slice(0, 40),
    region: one(sp.region)?.slice(0, 40),
    yearBefore: Number.isInteger(year) && year >= 1889 && year <= 2100 ? year : undefined,
    language: one(sp.language)?.slice(0, 40),
    sort: SORT_KEYS.includes(sort as SortKey) ? (sort as SortKey) : "curated",
    lib: parseLibraryView(one(sp.lib)) === "all" ? undefined : parseLibraryView(one(sp.lib)),
  };
}

/** Serialises filters back to a query string, dropping defaults. */
export function filtersToQuery(f: CatalogFilters, patch: Partial<CatalogFilters> = {}): string {
  const merged = { ...f, ...patch };
  const p = new URLSearchParams();
  if (merged.q) p.set("q", merged.q);
  if (merged.channel) p.set("channel", merged.channel);
  if (merged.region) p.set("region", merged.region);
  if (merged.genre) p.set("genre", merged.genre);
  if (merged.yearBefore) p.set("year", String(merged.yearBefore));
  if (merged.language) p.set("language", merged.language);
  if (merged.sort && merged.sort !== "curated") p.set("sort", merged.sort);
  if (merged.lib && merged.lib !== "all") p.set("lib", merged.lib);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function channelWhere(channel: Channel): Prisma.TitleWhereInput {
  if (channel === "anime") return { isAnime: true };
  return { isAnime: false, type: channel === "tv" ? "SERIES" : "MOVIE" };
}

/**
 * Prisma filter for the titles matching the filters: published ones, plus the
 * viewer's own private titles when a viewer is given (nobody else's).
 */
export function buildTitleWhere(f: CatalogFilters, viewerId?: string | null): Prisma.TitleWhereInput {
  const and: Prisma.TitleWhereInput[] = [visibleTitleWhere(viewerId)];
  if (f.channel) and.push(channelWhere(f.channel));
  if (f.genre) and.push({ genres: { has: f.genre } });
  if (f.region) and.push({ countries: { has: f.region } });
  if (f.yearBefore) and.push({ year: { lt: f.yearBefore } });
  if (f.language) and.push({ language: f.language });
  // Every word must match one of the searchable fields.
  for (const word of searchWords(f.q)) {
    and.push({
      OR: [
        { name: { contains: word, mode: "insensitive" } },
        { originalName: { contains: word, mode: "insensitive" } },
        { director: { contains: word, mode: "insensitive" } },
        { language: { contains: word, mode: "insensitive" } },
        { genres: { has: word } },
        { countries: { has: word } },
        ...(/^\d{4}$/.test(word) ? [{ year: Number(word) }] : []),
      ],
    });
  }
  return { AND: and };
}

export function searchWords(q?: string): string[] {
  return (q ?? "").normalize("NFKC").trim().split(/\s+/).filter(Boolean).slice(0, 8);
}

type Sortable = { name: string; year: number | null; sortOrder: number };

export function sortTitles<T extends Sortable>(list: T[], sort: SortKey = "curated"): T[] {
  const copy = [...list];
  const year = (t: T) => t.year ?? 0;
  if (sort === "newest") copy.sort((a, b) => year(b) - year(a) || a.sortOrder - b.sortOrder);
  else if (sort === "oldest") copy.sort((a, b) => year(a) - year(b) || a.sortOrder - b.sortOrder);
  else if (sort === "title") copy.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  else copy.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "zh-CN"));
  return copy;
}

/** Sorts the whole result set first, then keeps the first `limit` ids. */
export function firstSortedIds<T extends Sortable & { id: string }>(
  keys: T[],
  sort: SortKey = "curated",
  limit: number,
): string[] {
  return sortTitles(keys, sort)
    .slice(0, limit)
    .map((t) => t.id);
}

function prioritised(values: Iterable<string>, priority: string[]): string[] {
  const rank = (v: string) => (priority.includes(v) ? priority.indexOf(v) : 99);
  return [...new Set(values)].filter(Boolean).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "zh-CN"));
}

export type Facets = { genres: string[]; regions: string[]; languages: string[] };

export function buildFacets(rows: { genres: string[]; countries: string[]; language: string | null }[]): Facets {
  return {
    genres: [...new Set(rows.flatMap((r) => r.genres))],
    regions: prioritised(
      rows.flatMap((r) => r.countries),
      PRIORITY_REGIONS,
    ),
    languages: prioritised(
      rows.map((r) => r.language ?? ""),
      PRIORITY_LANGUAGES,
    ),
  };
}

type Relatable = { id: string; genres: string[]; director: string | null };

/** Same ranking as the static frontend: shared genres, +2 for the same director. */
export function relatedTitles<T extends Relatable>(title: Relatable, pool: T[], take = 4): T[] {
  return pool
    .filter((t) => t.id !== title.id)
    .map((t) => ({
      t,
      rank:
        t.genres.filter((g) => title.genres.includes(g)).length +
        (title.director && t.director === title.director ? 2 : 0),
    }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, take)
    .map((x) => x.t);
}

/** Generated cover, used when a title has no artwork or its image fails to load. */
export function generatedPoster(t: { slug: string }): string {
  return `/api/poster/${encodeURIComponent(t.slug)}`;
}

/** Poster URL with a generated fallback, so every card has artwork. TMDB images are resized per scenario. */
export function posterFor(
  t: { slug: string; posterUrl: string | null },
  variant: "poster-list" | "poster-detail" | "poster-thumb" = "poster-list",
): string {
  return sizedImage(t.posterUrl, variant) || generatedPoster(t);
}

export type CatalogItem = {
  id: string;
  slug: string;
  type: "movie" | "tv";
  channel: Channel;
  title: string;
  originalTitle: string;
  year: number | null;
  countries: string[];
  genres: string[];
  runtime: number | null;
  summary: string;
  director: string | null;
  language: string | null;
  poster: string;
  backdrop: string | null;
  logo: string | null;
  rating: number | null;
  ratingSource: string | null;
  source: string | null;
  sourceUrl: string | null;
  order: number;
  playable: boolean;
  url: string;
};

type CatalogSource = {
  id: string;
  slug: string;
  externalId: string | null;
  type: "MOVIE" | "SERIES";
  isAnime: boolean;
  name: string;
  originalName: string | null;
  year: number | null;
  countries: string[];
  genres: string[];
  runtimeMin: number | null;
  overview: string | null;
  director: string | null;
  language: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  logoUrl: string | null;
  rating: number | null;
  ratingSource: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  sortOrder: number;
};

/** Maps a title to the item shape of the original catalog.json (plus slug/url/playable). */
export function toCatalogItem(t: CatalogSource, playable: boolean): CatalogItem {
  return {
    id: t.externalId ?? t.id,
    slug: t.slug,
    type: t.type === "SERIES" ? "tv" : "movie",
    channel: channelOf(t),
    title: t.name,
    originalTitle: t.originalName ?? t.name,
    year: t.year,
    countries: t.countries,
    genres: t.genres,
    runtime: t.runtimeMin,
    summary: t.overview ?? "",
    director: t.director,
    language: t.language,
    poster: posterFor(t),
    backdrop: t.backdropUrl,
    logo: t.logoUrl,
    rating: t.rating,
    ratingSource: t.ratingSource,
    source: t.sourceName,
    sourceUrl: t.sourceUrl,
    order: t.sortOrder,
    playable,
    url: `/title/${t.slug}`,
  };
}
