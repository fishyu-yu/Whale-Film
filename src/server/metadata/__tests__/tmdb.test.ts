import { describe, expect, it, vi } from "vitest";
import { buildImageUrl, DEFAULT_IMAGE_CONFIG, pickSize, sizedImage } from "../images";
import { mergeTmdbConfig, tmdbConfigFromEnv } from "../registry";
import { createTmdbProvider, languageName, meaningful, pickTranslation, regionName, tmdbStatus } from "../tmdb";
import { createTmdbClient } from "../tmdb-client";
import { MetadataError } from "../types";
import { z } from "zod";

// Contract tests against recorded-shape TMDB v3 responses. The fixtures below
// are hand-written samples (fictional titles), not copies of TMDB data. No
// network access: fetch is injected.

type Route = (url: URL) => { status?: number; body?: unknown; headers?: Record<string, string> } | undefined;

function fakeFetch(route: Route) {
  const calls: URL[] = [];
  const fn = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    calls.push(url);
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    const r = route(url) ?? { status: 404, body: { status_message: "not found" } };
    return new Response(JSON.stringify(r.body ?? {}), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json", ...(r.headers ?? {}) },
    });
  });
  return { fn, calls };
}

const CONFIG = {
  images: {
    secure_base_url: "https://image.tmdb.org/t/p/",
    poster_sizes: ["w92", "w154", "w185", "w342", "w500", "w780", "original"],
    backdrop_sizes: ["w300", "w780", "w1280", "original"],
    profile_sizes: ["w45", "w185", "h632", "original"],
    still_sizes: ["w92", "w185", "w300", "original"],
  },
};

const MOVIE = {
  id: 101,
  title: "Harbour Lights",
  original_title: "Harbour Lights",
  overview: "",
  release_date: "2021-05-04",
  runtime: 118,
  genres: [{ id: 18, name: "剧情" }],
  production_countries: [{ iso_3166_1: "GB" }],
  original_language: "en",
  poster_path: "/poster101.jpg",
  backdrop_path: "/backdrop101.jpg",
  vote_average: 7.46,
  vote_count: 1234,
  credits: {
    cast: [
      { name: "Actor B", character: "Second", profile_path: null, order: 1 },
      { name: "Actor A", character: "Lead", profile_path: "/a.jpg", order: 0 },
    ],
    crew: [
      { name: "Director One", job: "Director" },
      { name: "Writer", job: "Screenplay" },
    ],
  },
  external_ids: { imdb_id: "tt0000101", wikidata_id: "Q1", facebook_id: null },
  translations: {
    translations: [
      { iso_639_1: "zh", iso_3166_1: "CN", data: { title: "港口灯火", overview: "" } },
      { iso_639_1: "en", iso_3166_1: "US", data: { title: "", overview: "A harbour town at night." } },
    ],
  },
};

const SHOW = {
  id: 202,
  name: "Night Ferry",
  original_name: "夜渡",
  overview: "夜里的渡轮。",
  first_air_date: "2019-01-01",
  episode_run_time: [45],
  genres: [{ id: 1, name: "剧情" }],
  origin_country: ["TW"],
  original_language: "zh",
  poster_path: null,
  backdrop_path: null,
  vote_average: 0,
  vote_count: 0,
  created_by: [{ name: "Creator" }],
  credits: { cast: [], crew: [] },
  external_ids: { tvdb_id: 999 },
  translations: {
    translations: [{ iso_639_1: "zh", iso_3166_1: "CN", data: { name: "夜渡", overview: "夜里的渡轮。" } }],
  },
  seasons: [
    { id: 1, season_number: 0, name: "特别篇", episode_count: 1 },
    {
      id: 2,
      season_number: 1,
      name: "第 1 季",
      overview: "",
      air_date: "2019-01-01",
      episode_count: 2,
      poster_path: "/s1.jpg",
    },
  ],
};

const SEASON_ZH = {
  id: 2,
  season_number: 1,
  name: "第 1 季",
  overview: "",
  air_date: "2019-01-01",
  poster_path: "/s1.jpg",
  episodes: [
    {
      id: 11,
      episode_number: 1,
      name: "启航",
      overview: "第一晚。",
      air_date: "2019-01-01",
      runtime: 44,
      still_path: "/e1.jpg",
    },
    {
      id: 12,
      episode_number: 2,
      name: "第 2 集",
      overview: "",
      air_date: "2019-01-08",
      runtime: null,
      still_path: null,
    },
  ],
};
const SEASON_EN = {
  ...SEASON_ZH,
  name: "Season 1",
  overview: "The first season.",
  episodes: [
    { ...SEASON_ZH.episodes[0], name: "Departure", overview: "The first night." },
    { ...SEASON_ZH.episodes[1], name: "Crossing", overview: "Fog on the river." },
  ],
};

function provider(route: Route, extra: Partial<Parameters<typeof createTmdbProvider>[0]> = {}) {
  const f = fakeFetch((url) => {
    if (url.pathname === "/3/configuration") return { body: CONFIG };
    if (url.pathname.startsWith("/3/genre/"))
      return {
        body: {
          genres: [
            { id: 18, name: "剧情" },
            { id: 35, name: "喜剧" },
          ],
        },
      };
    return route(url);
  });
  const p = createTmdbProvider({
    token: "test-token",
    language: "zh-CN",
    fallbackLanguages: ["en-US", "original"],
    commercialLicenseConfirmed: true,
    production: true,
    fetch: f.fn,
    sleep: async () => {},
    ...extra,
  });
  return { p, calls: f.calls };
}

describe("TMDB status and configuration", () => {
  it("reads server-side env with safe defaults", () => {
    const c = tmdbConfigFromEnv({ NODE_ENV: "production" } as NodeJS.ProcessEnv);
    expect(c).toMatchObject({ token: undefined, language: "zh-CN", fallbackLanguages: ["en-US", "original"] });
    expect(c.commercialLicenseConfirmed).toBe(false);
    const d = tmdbConfigFromEnv({
      TMDB_BEARER_TOKEN: " t ",
      TMDB_COMMERCIAL_LICENSE_CONFIRMED: "true",
      TMDB_FALLBACK_LANGUAGES: "zh-TW, en-US",
    } as unknown as NodeJS.ProcessEnv);
    expect(d).toMatchObject({ token: "t", commercialLicenseConfirmed: true, fallbackLanguages: ["zh-TW", "en-US"] });
  });

  it("lets settings saved in the admin console override the environment", () => {
    const env = tmdbConfigFromEnv({ TMDB_BEARER_TOKEN: "env", TMDB_LANGUAGE: "ja-JP" } as unknown as NodeJS.ProcessEnv);
    expect(mergeTmdbConfig(env, {})).toMatchObject({ token: "env", language: "ja-JP" });
    const merged = mergeTmdbConfig(env, {
      token: " db ",
      language: "zh-CN",
      fallbackLanguages: ["en-US"],
      commercialLicenseConfirmed: true,
    });
    expect(merged).toMatchObject({
      token: "db",
      language: "zh-CN",
      fallbackLanguages: ["en-US"],
      commercialLicenseConfirmed: true,
    });
    expect(mergeTmdbConfig(env, { commercialLicenseConfirmed: false }).commercialLicenseConfirmed).toBe(false);
  });

  it("blocks production calls until the commercial licence is confirmed", async () => {
    expect(tmdbStatus({ token: undefined, commercialLicenseConfirmed: false, production: true }).state).toBe(
      "NOT_CONFIGURED",
    );
    expect(tmdbStatus({ token: "x", commercialLicenseConfirmed: false, production: true }).state).toBe(
      "BLOCKED_BY_EXTERNAL_AUTHORIZATION",
    );
    expect(tmdbStatus({ token: "x", commercialLicenseConfirmed: false, production: false }).state).toBe("DEVELOPMENT");
    expect(tmdbStatus({ token: "x", commercialLicenseConfirmed: true, production: true }).state).toBe("READY");

    const { p, calls } = provider(() => undefined, { commercialLicenseConfirmed: false });
    await expect(p.search({ query: "x" })).rejects.toMatchObject({ code: "BLOCKED_BY_EXTERNAL_AUTHORIZATION" });
    expect(calls).toHaveLength(0);
  });
});

describe("TMDB search", () => {
  it("parses movie results with localized genres and list-size posters", async () => {
    const { p, calls } = provider((url) =>
      url.pathname === "/3/search/movie"
        ? {
            body: {
              page: 1,
              total_pages: 1,
              total_results: 1,
              results: [
                {
                  id: 101,
                  title: "港口灯火",
                  original_title: "Harbour Lights",
                  release_date: "2021-05-04",
                  poster_path: "/poster101.jpg",
                  vote_average: 7.46,
                  vote_count: 1234,
                  genre_ids: [18, 999],
                  overview: "",
                },
              ],
            },
          }
        : undefined,
    );
    const page = await p.search({ query: "港口", kind: "movie", year: 2021 });
    expect(page.results[0]).toEqual({
      ref: { kind: "movie", id: "101" },
      name: "港口灯火",
      originalName: "Harbour Lights",
      year: 2021,
      overview: null,
      posterUrl: "https://image.tmdb.org/t/p/w342/poster101.jpg",
      rating: 7.5,
      voteCount: 1234,
      genres: ["剧情"],
    });
    const search = calls.find((u) => u.pathname === "/3/search/movie")!;
    expect(search.searchParams.get("language")).toBe("zh-CN");
    expect(search.searchParams.get("year")).toBe("2021");
    expect(search.searchParams.get("include_adult")).toBe("false");
  });

  it("searches movies and series together and looks up ids per kind", async () => {
    const empty = { page: 1, total_pages: 1, total_results: 0, results: [] };
    const { p } = provider((url) => {
      if (url.pathname === "/3/search/movie") return { body: empty };
      if (url.pathname === "/3/search/tv")
        return {
          body: { ...empty, total_results: 1, results: [{ id: 202, name: "夜渡", first_air_date: "2019-01-01" }] },
        };
      if (url.pathname === "/3/movie/202") return { status: 404 };
      if (url.pathname === "/3/tv/202") return { body: SHOW };
    });
    const all = await p.search({ query: "夜渡" });
    expect(all.results.map((r) => r.ref)).toEqual([{ kind: "tv", id: "202" }]);
    const byId = await p.search({ id: "202" });
    expect(byId.results).toHaveLength(1);
    expect(byId.results[0]).toMatchObject({ ref: { kind: "tv", id: "202" }, name: "夜渡", year: 2019 });
    await expect(p.search({ id: "abc" })).rejects.toBeInstanceOf(MetadataError);
  });
});

describe("TMDB details and language fallback", () => {
  it("uses zh-CN when present and falls back per field without inventing translations", async () => {
    const { p } = provider((url) => (url.pathname === "/3/movie/101" ? { body: MOVIE } : undefined));
    const t = await p.getTitle({ kind: "movie", id: "101" });
    expect(t.name).toEqual({ value: "港口灯火", language: "zh-CN" });
    // No Chinese overview: English fallback, labelled as such.
    expect(t.overview).toEqual({ value: "A harbour town at night.", language: "en-US" });
    expect(t.originalName).toBe("Harbour Lights");
    expect(t.originalOverview).toBe("A harbour town at night.");
    expect(t).toMatchObject({
      year: 2021,
      runtimeMin: 118,
      genres: ["剧情"],
      countries: ["英国"],
      originalLanguage: "英语",
      rating: 7.5,
      voteCount: 1234,
      director: "Director One",
      posterUrl: "https://image.tmdb.org/t/p/w500/poster101.jpg",
      backdropUrl: "https://image.tmdb.org/t/p/w1280/backdrop101.jpg",
      externalIds: { imdb: "tt0000101", wikidata: "Q1" },
      sourceUrl: "https://www.themoviedb.org/movie/101",
    });
    expect(t.cast.map((c) => c.name)).toEqual(["Actor A", "Actor B"]);
    expect(t.cast[0].profileUrl).toBe("https://image.tmdb.org/t/p/w185/a.jpg");
  });

  it("returns null instead of a fake value when no language has text", () => {
    const tr = [{ iso_639_1: "zh", iso_3166_1: "CN", data: { overview: " " } }];
    expect(pickTranslation(tr, "overview", ["zh-CN", "en-US", "original"], "ja")).toEqual({
      value: null,
      language: null,
    });
    expect(pickTranslation(tr, "overview", ["zh"], "ja")).toEqual({ value: null, language: null });
  });

  it("maps series details, creators and seasons", async () => {
    const { p } = provider((url) => (url.pathname === "/3/tv/202" ? { body: SHOW } : undefined));
    const t = await p.getTitle({ kind: "tv", id: "202" });
    expect(t).toMatchObject({
      name: { value: "夜渡", language: "zh-CN" },
      originalName: "夜渡",
      runtimeMin: 45,
      director: "Creator",
      countries: ["台湾"],
      originalLanguage: "中文",
      rating: null,
      posterUrl: null,
      externalIds: { tvdb: "999" },
    });
    expect(t.seasons.map((s) => [s.number, s.name])).toEqual([
      [0, "特别篇"],
      [1, null], // "第 1 季" is TMDB's generated placeholder
    ]);
  });

  it("imports episode titles with per-field fallback and drops placeholders", async () => {
    const { p, calls } = provider((url) => {
      if (url.pathname !== "/3/tv/202/season/1") return undefined;
      return { body: url.searchParams.get("language") === "en-US" ? SEASON_EN : SEASON_ZH };
    });
    const s = await p.getSeason({ kind: "tv", id: "202" }, 1, { originalLanguage: "zh" });
    // "第 1 季" / "Season 1" are generated placeholders in every language.
    expect(s.name).toEqual({ value: null, language: null });
    expect(s.overview).toEqual({ value: "The first season.", language: "en-US" });
    expect(s.episodes[0]).toMatchObject({
      number: 1,
      name: { value: "启航", language: "zh-CN" },
      overview: { value: "第一晚。", language: "zh-CN" },
      runtimeMin: 44,
      stillUrl: "https://image.tmdb.org/t/p/w300/e1.jpg",
      providerId: 11,
    });
    expect(s.episodes[1].name).toEqual({ value: "Crossing", language: "en-US" });
    expect(s.episodes[1].overview).toEqual({ value: "Fog on the river.", language: "en-US" });
    const langs = calls.filter((u) => u.pathname === "/3/tv/202/season/1").map((u) => u.searchParams.get("language"));
    expect(langs).toEqual(["zh-CN", "en-US", "zh"]);
  });
});

describe("TMDB HTTP errors", () => {
  const schema = z.object({ ok: z.boolean() });

  it("maps 401 to AUTH without retrying", async () => {
    const f = fakeFetch(() => ({ status: 401 }));
    const c = createTmdbClient({ token: "test-token", fetch: f.fn, sleep: async () => {} });
    await expect(c.get("/x", {}, schema)).rejects.toMatchObject({ code: "AUTH", status: 401 });
    expect(f.calls).toHaveLength(1);
  });

  it("retries 429 using Retry-After, then reports RATE_LIMITED", async () => {
    const sleep = vi.fn(async () => {});
    const f = fakeFetch(() => ({ status: 429, headers: { "retry-after": "2" } }));
    const c = createTmdbClient({ token: "test-token", fetch: f.fn, sleep, maxRetries: 2 });
    await expect(c.get("/x", {}, schema)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(f.calls).toHaveLength(3);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("recovers from a transient 5xx and fails after repeated 5xx", async () => {
    let n = 0;
    const flaky = fakeFetch(() => (n++ === 0 ? { status: 503 } : { body: { ok: true } }));
    const c = createTmdbClient({ token: "test-token", fetch: flaky.fn, sleep: async () => {} });
    await expect(c.get("/x", {}, schema)).resolves.toEqual({ ok: true });

    const down = fakeFetch(() => ({ status: 502 }));
    const c2 = createTmdbClient({ token: "test-token", fetch: down.fn, sleep: async () => {} });
    await expect(c2.get("/x", {}, schema)).rejects.toMatchObject({ code: "UPSTREAM", status: 502 });
    expect(down.calls).toHaveLength(3);
  });

  it("rejects malformed responses", async () => {
    const f = fakeFetch(() => ({ body: { nope: 1 } }));
    const c = createTmdbClient({ token: "test-token", fetch: f.fn });
    await expect(c.get("/x", {}, schema)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("propagates 404 from details as NOT_FOUND", async () => {
    const { p } = provider(() => ({ status: 404 }));
    await expect(p.getTitle({ kind: "movie", id: "1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("images", () => {
  it("builds sized URLs from the configuration", () => {
    expect(buildImageUrl(DEFAULT_IMAGE_CONFIG, "poster", "/p.jpg")).toBe("https://image.tmdb.org/t/p/w500/p.jpg");
    expect(buildImageUrl(DEFAULT_IMAGE_CONFIG, "backdrop", "/b.jpg")).toBe("https://image.tmdb.org/t/p/w1280/b.jpg");
    expect(buildImageUrl(DEFAULT_IMAGE_CONFIG, "poster", null)).toBeNull();
    expect(buildImageUrl(DEFAULT_IMAGE_CONFIG, "poster", "relative.jpg")).toBeNull();
    expect(
      buildImageUrl({ ...DEFAULT_IMAGE_CONFIG, secureBaseUrl: "http://insecure/" }, "poster", "/p.jpg"),
    ).toBeNull();
  });

  it("never falls back to original when a smaller width exists", () => {
    expect(pickSize(["w92", "w300", "original"], "w500")).toBe("w300");
    expect(pickSize(["w780", "original"], "w500")).toBe("w780");
    expect(pickSize(["original"], "w500")).toBe("original");
  });

  it("rewrites TMDB URLs per display variant and leaves other URLs alone", () => {
    expect(sizedImage("https://image.tmdb.org/t/p/w500/p.jpg", "poster-list")).toBe(
      "https://image.tmdb.org/t/p/w342/p.jpg",
    );
    expect(sizedImage("https://image.tmdb.org/t/p/original/b.jpg", "backdrop")).toBe(
      "https://image.tmdb.org/t/p/w1280/b.jpg",
    );
    expect(sizedImage("/media/x.jpg", "poster-list")).toBe("/media/x.jpg");
    expect(sizedImage(null, "poster-list")).toBeNull();
  });
});

describe("helpers", () => {
  it("treats generated episode names as missing", () => {
    expect(meaningful("第 3 集")).toBeNull();
    expect(meaningful("Episode 12")).toBeNull();
    expect(meaningful("第三次")).toBe("第三次");
  });

  it("converts ISO codes with locale data", () => {
    expect(regionName("US", "zh-CN")).toBe("美国");
    expect(languageName("ja", "zh-CN")).toBe("日语");
    expect(languageName("xx", "zh-CN")).toBe("无对白");
  });
});
