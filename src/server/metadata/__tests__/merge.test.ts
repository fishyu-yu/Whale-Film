import { describe, expect, it } from "vitest";
import {
  addOverrides,
  buildSnapshot,
  editedFields,
  episodeSource,
  mergeEpisode,
  mergeTitle,
  sourceValues,
} from "../merge";
import { openMoviesProvider } from "../open-movies";
import type { MetadataTitle } from "../types";

const meta: MetadataTitle = {
  provider: "tmdb",
  ref: { kind: "movie", id: "101" },
  requestedLanguage: "zh-CN",
  name: { value: "港口灯火", language: "zh-CN" },
  originalName: "Harbour Lights",
  overview: { value: null, language: null },
  originalOverview: null,
  year: 2021,
  releaseDate: "2021-05-04",
  genres: ["剧情"],
  countries: ["英国"],
  originalLanguage: "英语",
  originalLanguageCode: "en",
  runtimeMin: 118,
  rating: 7.5,
  voteCount: 10,
  director: "Director One",
  cast: [],
  posterUrl: "https://image.tmdb.org/t/p/w500/p.jpg",
  backdropUrl: null,
  externalIds: {},
  sourceName: "TMDB",
  sourceUrl: "https://www.themoviedb.org/movie/101",
  seasons: [],
};

describe("mergeTitle (field-level override policy)", () => {
  const current = {
    name: "管理员改的名字",
    overview: "管理员写的简介",
    year: 2020,
    genres: [] as string[],
    posterUrl: null,
  };

  it("never overwrites overridden fields", () => {
    const r = mergeTitle(current, sourceValues(meta), ["name"], { images: false });
    expect(r.data.name).toBeUndefined();
    expect(r.skippedOverrides).toContain("name");
  });

  it("never replaces existing data with an empty source value", () => {
    const r = mergeTitle(current, sourceValues(meta), [], { images: false });
    expect(r.data).not.toHaveProperty("overview");
    expect(r.data.year).toBe(2021);
    expect(r.data.genres).toEqual(["剧情"]);
  });

  it("only applies artwork when provider images were allowed", () => {
    expect(mergeTitle(current, sourceValues(meta), [], { images: false }).data).not.toHaveProperty("posterUrl");
    expect(mergeTitle(current, sourceValues(meta), [], { images: true }).data.posterUrl).toBe(meta.posterUrl);
  });

  it("is a no-op when values already match", () => {
    const applied = mergeTitle({}, sourceValues(meta), [], { images: true }).data;
    expect(mergeTitle(applied, sourceValues(meta), [], { images: true }).changed).toEqual([]);
  });

  it("detects administrator edits as overrides", () => {
    const before = { name: "港口灯火", overview: null, genres: ["剧情"] };
    const after = { name: "港口灯火 ", overview: "新简介", genres: ["剧情", "爱情"] };
    expect(editedFields(before, after)).toEqual(["overview", "genres"]);
    expect(addOverrides(["name"], ["overview", "name"])).toEqual(["name", "overview"]);
  });

  it("records where localized values came from in the snapshot", () => {
    const s = buildSnapshot(meta, false, new Date("2026-01-01T00:00:00Z"));
    expect(s).toMatchObject({ _provider: "tmdb", _ref: "movie:101", _images: false, name: "港口灯火" });
    expect(s._languages).toEqual({ name: "zh-CN", overview: null });
  });
});

describe("episode merge", () => {
  it("keeps edited episode titles and fills empty ones", () => {
    const src = episodeSource(
      {
        number: 1,
        name: { value: "启航", language: "zh-CN" },
        overview: { value: "第一晚。", language: "zh-CN" },
        airDate: "2019-01-01",
        runtimeMin: 44,
        stillUrl: "https://image.tmdb.org/t/p/w300/e.jpg",
        providerId: 1,
      },
      false,
    );
    expect(src.stillUrl).toBeNull();
    const data = mergeEpisode({ name: "我的标题", overview: null }, src, ["name"]);
    expect(data).toEqual({ overview: "第一晚。", airDate: new Date("2019-01-01"), runtimeMin: 44 });
  });
});

describe("open-movies provider", () => {
  it("searches the bundled catalog by Chinese or original name", async () => {
    const r = await openMoviesProvider.search({ query: "sintel" });
    expect(r.results[0]).toMatchObject({ ref: { kind: "movie", id: "sintel" }, name: "辛特尔", year: 2010 });
    expect((await openMoviesProvider.search({ query: "辛特尔", kind: "tv" })).results).toHaveLength(0);
  });

  it("returns series with seasons and episodes", async () => {
    const t = await openMoviesProvider.getTitle({ kind: "tv", id: "caminandes" });
    expect(t.seasons).toEqual([expect.objectContaining({ number: 1, episodeCount: 3 })]);
    const s = await openMoviesProvider.getSeason({ kind: "tv", id: "caminandes" }, 1);
    expect(s.episodes.map((e) => e.name.value)).toEqual(["Llama Drama", "Gran Dillama", "Llamigos"]);
  });
});
