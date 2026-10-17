import { normalizeTitle, slugify } from "../media-parse";
import { DEMO_FACTS, DEMO_TITLES, type DemoTitle } from "./open-movies-catalog";
import { MetadataError, type MetadataProvider, type MetadataRef, type MetadataTitle, type SearchResult } from "./types";

// Offline metadata provider for the Blender open movies used by the demo media
// source. The descriptions are CineFlow's own; the films are CC-licensed. It
// lets the whole import → match → publish → play chain run, and be tested,
// without any third-party metadata licence.

const LANG = "zh-CN";

const refOf = (t: DemoTitle): MetadataRef => ({
  kind: t.type === "MOVIE" ? "movie" : "tv",
  id: slugify(t.originalName ?? t.name),
});

const find = (ref: MetadataRef) => DEMO_TITLES.find((t) => refOf(t).id === ref.id && refOf(t).kind === ref.kind);

function toResult(t: DemoTitle): SearchResult {
  return {
    ref: refOf(t),
    name: t.name,
    originalName: t.originalName ?? null,
    year: t.year,
    overview: t.overview,
    posterUrl: null,
    rating: null,
    voteCount: null,
    genres: t.genres,
  };
}

export const openMoviesProvider: MetadataProvider = {
  id: "open-movies",
  displayName: "开放电影资料（Blender）",
  providesImages: false,
  attribution: {
    name: "Blender Foundation open movies",
    url: "https://studio.blender.org/films/",
    notice: "开放电影资料由 CineFlow 编写，影片版权归 Blender Foundation 及各作者所有，按知识共享许可使用。",
  },
  status: () => ({ state: "READY", message: "内置资料，无需外部授权。" }),

  async search(q) {
    let rows = DEMO_TITLES;
    if (q.id) rows = rows.filter((t) => refOf(t).id === q.id);
    else {
      const key = normalizeTitle(q.query ?? "");
      if (!key) return { results: [], page: 1, totalPages: 0, totalResults: 0 };
      rows = rows.filter(
        (t) => normalizeTitle(t.name).includes(key) || normalizeTitle(t.originalName ?? "").includes(key),
      );
    }
    if (q.kind === "movie") rows = rows.filter((t) => t.type === "MOVIE");
    if (q.kind === "tv") rows = rows.filter((t) => t.type === "SERIES");
    if (q.year) rows = rows.filter((t) => t.year === q.year);
    return { results: rows.map(toResult), page: 1, totalPages: 1, totalResults: rows.length };
  },

  async getTitle(ref): Promise<MetadataTitle> {
    const t = find(ref);
    if (!t) throw new MetadataError(`Unknown open movie: ${ref.kind}:${ref.id}`, "NOT_FOUND");
    const facts = DEMO_FACTS[t.originalName ?? t.name];
    const seasons = [...new Set((t.episodes ?? []).map((e) => e.season))].sort((a, b) => a - b);
    return {
      provider: "open-movies",
      ref,
      requestedLanguage: LANG,
      name: { value: t.name, language: LANG },
      originalName: t.originalName ?? t.name,
      overview: { value: t.overview, language: LANG },
      originalOverview: null,
      year: t.year,
      releaseDate: null,
      genres: t.genres,
      countries: facts?.countries ?? t.countries ?? [],
      originalLanguage: facts?.language ?? t.language ?? null,
      originalLanguageCode: null,
      runtimeMin: t.runtimeMin ?? null,
      rating: null,
      voteCount: null,
      director: facts?.director ?? t.director ?? null,
      cast: [],
      posterUrl: null,
      backdropUrl: null,
      externalIds: {},
      sourceName: "Blender Foundation",
      sourceUrl: "https://studio.blender.org/films/",
      seasons: seasons.map((n) => ({
        number: n,
        name: null,
        overview: null,
        airDate: null,
        episodeCount: t.episodes!.filter((e) => e.season === n).length,
        posterUrl: null,
        providerId: null,
      })),
    };
  },

  async getSeason(ref, number) {
    const t = find(ref);
    const eps = t?.episodes?.filter((e) => e.season === number) ?? [];
    if (!t || eps.length === 0) throw new MetadataError(`No season ${number} for ${ref.id}`, "NOT_FOUND");
    return {
      number,
      name: { value: null, language: null },
      overview: { value: null, language: null },
      airDate: null,
      posterUrl: null,
      providerId: null,
      episodes: eps.map((e) => ({
        number: e.number,
        name: { value: e.name, language: LANG },
        overview: e.overview ? { value: e.overview, language: LANG } : { value: null, language: null },
        airDate: null,
        runtimeMin: null,
        stillUrl: null,
        providerId: null,
      })),
    };
  },
};
