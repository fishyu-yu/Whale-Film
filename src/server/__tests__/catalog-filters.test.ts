import { describe, expect, it } from "vitest";
import {
  buildFacets,
  buildTitleWhere,
  channelOf,
  filtersToQuery,
  firstSortedIds,
  parseFilters,
  posterFor,
  relatedTitles,
  sortTitles,
  toCatalogItem,
} from "../catalog-filters";

describe("channelOf", () => {
  it("maps type and anime flag to the 映集 channels", () => {
    expect(channelOf({ type: "MOVIE", isAnime: false })).toBe("movie");
    expect(channelOf({ type: "SERIES", isAnime: false })).toBe("tv");
    expect(channelOf({ type: "MOVIE", isAnime: true })).toBe("anime");
    expect(channelOf({ type: "SERIES", isAnime: true })).toBe("anime");
  });
});

describe("parseFilters / filtersToQuery", () => {
  it("accepts the original URL parameters and drops invalid ones", () => {
    expect(parseFilters({ channel: "tv", year: "2010", sort: "newest", q: " 诺兰 " })).toEqual({
      q: "诺兰",
      channel: "tv",
      genre: undefined,
      region: undefined,
      yearBefore: 2010,
      language: undefined,
      sort: "newest",
    });
    const bad = parseFilters({ channel: "radio", year: "99", sort: "random" });
    expect(bad.channel).toBeUndefined();
    expect(bad.yearBefore).toBeUndefined();
    expect(bad.sort).toBe("curated");
  });

  it("round-trips and omits defaults", () => {
    const f = parseFilters({ channel: "anime", region: "日本" });
    expect(filtersToQuery(f)).toBe("?channel=anime&region=%E6%97%A5%E6%9C%AC");
    expect(filtersToQuery(f, { channel: undefined, region: undefined })).toBe("");
    expect(filtersToQuery({}, { sort: "curated" })).toBe("");
  });
});

describe("buildTitleWhere", () => {
  it("always restricts to published titles and ANDs every search word", () => {
    const where = buildTitleWhere({ q: "克里斯托弗 2014", yearBefore: 2020 });
    const and = where.AND as object[];
    expect(and[0]).toEqual({ status: "PUBLISHED" });
    expect(and).toContainEqual({ year: { lt: 2020 } });
    // two words -> two OR clauses; the year word also matches the year column
    const ors = and.filter((c) => "OR" in c) as { OR: object[] }[];
    expect(ors).toHaveLength(2);
    expect(ors[1].OR).toContainEqual({ year: 2014 });
  });
});

describe("sortTitles", () => {
  const list = [
    { name: "盗梦空间", year: 2010, sortOrder: 2 },
    { name: "星际穿越", year: 2014, sortOrder: 0 },
    { name: "阿凡达", year: null, sortOrder: 1 },
  ];
  it("sorts curated, newest, oldest and by title", () => {
    expect(sortTitles(list).map((t) => t.name)).toEqual(["星际穿越", "阿凡达", "盗梦空间"]);
    expect(sortTitles(list, "newest").map((t) => t.year)).toEqual([2014, 2010, null]);
    expect(sortTitles(list, "oldest").map((t) => t.year)).toEqual([null, 2010, 2014]);
    expect(sortTitles(list, "title")[0].name).toBe("阿凡达");
  });
});

describe("firstSortedIds", () => {
  it("sorts by title in zh-CN order before limiting", () => {
    const keys = [
      { id: "z", name: "星际穿越", year: 2014, sortOrder: 0 },
      { id: "d", name: "盗梦空间", year: 2010, sortOrder: 1 },
      { id: "a", name: "阿凡达", year: 2009, sortOrder: 2 },
    ];
    expect(firstSortedIds(keys, "title", 2)).toEqual(["a", "d"]);
    expect(firstSortedIds(keys, "curated", 1)).toEqual(["z"]);
  });
});

describe("buildFacets", () => {
  it("puts the original frontend's priority regions and languages first", () => {
    const f = buildFacets([
      { genres: ["科幻"], countries: ["英国", "美国"], language: "英语" },
      { genres: ["动画"], countries: ["日本"], language: "日语" },
      { genres: ["剧情"], countries: ["中国大陆"], language: "普通话" },
    ]);
    expect(f.regions).toEqual(["中国大陆", "美国", "日本", "英国"]);
    expect(f.languages).toEqual(["普通话", "英语", "日语"]);
    expect(f.genres).toEqual(["科幻", "动画", "剧情"]);
  });
});

describe("relatedTitles", () => {
  it("ranks shared genres and gives the same director a bonus", () => {
    const base = { id: "a", genres: ["科幻", "冒险"], director: "诺兰" };
    const pool = [
      { id: "b", genres: ["科幻"], director: null },
      { id: "c", genres: ["剧情"], director: "诺兰" },
      { id: "d", genres: ["科幻", "冒险"], director: null },
      { id: "a", genres: ["科幻"], director: "诺兰" },
    ];
    // c and d tie (rank 2); ties keep pool order, as in the original app.js.
    expect(relatedTitles(base, pool, 3).map((t) => t.id)).toEqual(["c", "d", "b"]);
  });
});

describe("toCatalogItem", () => {
  it("produces the original catalog.json item shape", () => {
    const item = toCatalogItem(
      {
        id: "cuid1",
        slug: "interstellar-2014",
        externalId: "movie:157336",
        type: "MOVIE",
        isAnime: false,
        name: "星际穿越",
        originalName: "Interstellar",
        year: 2014,
        countries: ["美国", "英国"],
        genres: ["科幻"],
        runtimeMin: 169,
        overview: "…",
        director: "克里斯托弗·诺兰",
        language: "英语",
        posterUrl: "/media/tt0816692-poster.jpg",
        backdropUrl: null,
        logoUrl: null,
        rating: null,
        ratingSource: null,
        sourceName: "Wikipedia",
        sourceUrl: "https://en.wikipedia.org/wiki/Interstellar_(film)",
        sortOrder: 0,
      },
      false,
    );
    expect(item).toMatchObject({
      id: "movie:157336",
      type: "movie",
      channel: "movie",
      title: "星际穿越",
      runtime: 169,
      order: 0,
      playable: false,
      url: "/title/interstellar-2014",
    });
  });

  it("falls back to a generated poster", () => {
    expect(posterFor({ slug: "a b", posterUrl: null })).toBe("/api/poster/a%20b");
  });
});
