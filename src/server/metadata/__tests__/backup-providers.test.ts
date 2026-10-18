import { describe, expect, it } from "vitest";
import { pickConfident } from "../../auto-import";
import { createOmdbProvider } from "../omdb";
import { isUsable } from "../types";
import { createTvmazeProvider } from "../tvmaze";
import { createWikidataProvider } from "../wikidata";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

// Routes by URL substring; the first matching key wins.
const mockFetch = (routes: Record<string, unknown | (() => Response)>) => {
  const calls: string[] = [];
  const fn = async (input: string) => {
    calls.push(input);
    for (const [k, v] of Object.entries(routes)) {
      if (input.includes(k)) return typeof v === "function" ? (v as () => Response)() : json(v);
    }
    return json({}, 404);
  };
  return { fn, calls };
};

describe("TVmaze", () => {
  const show = {
    id: 82,
    name: "Game of Thrones",
    language: "English",
    premiered: "2011-04-17",
    genres: ["Drama", "Fantasy"],
    rating: { average: 9.2 },
    summary: "<p>Nine noble families &amp; a throne.</p>",
    image: { medium: "https://img/m.jpg", original: "https://img/o.jpg" },
    network: { country: { name: "United States" } },
    externals: { imdb: "tt0944947" },
    url: "https://www.tvmaze.com/shows/82",
    _embedded: {
      cast: [{ person: { name: "Emilia Clarke" }, character: { name: "Daenerys" } }],
      seasons: [
        { id: 1, number: 1, episodeOrder: 10, premiereDate: "2011-04-17" },
        { id: 9, number: 0 },
      ],
    },
  };

  it("searches series, filters by year and ignores movies", async () => {
    const { fn } = mockFetch({ "/search/shows": [{ score: 1, show }] });
    const p = createTvmazeProvider({ enabled: true, fetch: fn, sleep: async () => {} });
    const page = await p.search({ query: "game of thrones", kind: "tv", year: 2011 });
    expect(page.results[0]).toMatchObject({
      ref: { kind: "tv", id: "82" },
      year: 2011,
      overview: "Nine noble families & a throne.",
    });
    expect((await p.search({ query: "x", year: 1999 })).results).toHaveLength(0);
    expect((await p.search({ query: "x", kind: "movie" })).results).toHaveLength(0);
  });

  it("maps a show, its seasons and episodes", async () => {
    const { fn } = mockFetch({
      "/shows/82/seasons": [{ id: 1, number: 1, name: "" }],
      "/seasons/1/episodes": [{ number: 1, name: "Winter Is Coming", airdate: "2011-04-17", runtime: 62 }],
      "/shows/82": show,
    });
    const p = createTvmazeProvider({ enabled: true, fetch: fn, sleep: async () => {} });
    const t = await p.getTitle({ kind: "tv", id: "82" });
    expect(t).toMatchObject({
      provider: "tvmaze",
      year: 2011,
      rating: 9.2,
      countries: ["United States"],
      externalIds: { imdb: "tt0944947" },
    });
    expect(t.seasons).toHaveLength(1); // specials (season 0) are skipped
    expect(t.cast[0]).toMatchObject({ name: "Emilia Clarke", character: "Daenerys" });
    const s = await p.getSeason({ kind: "tv", id: "82" }, 1);
    expect(s.episodes[0]).toMatchObject({ number: 1, runtimeMin: 62 });
    await expect(p.getSeason({ kind: "tv", id: "82" }, 7)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports disabled state and maps HTTP errors", async () => {
    expect(isUsable(createTvmazeProvider({ enabled: false }).status())).toBe(false);
    const { fn } = mockFetch({ "/search/shows": () => json({}, 429) });
    await expect(
      createTvmazeProvider({ enabled: true, fetch: fn, sleep: async () => {} }).search({ query: "x" }),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });
});

describe("Wikidata", () => {
  const claim = (id: string) => ({ mainsnak: { datavalue: { value: { id } } } });
  const text = (v: string) => ({ mainsnak: { datavalue: { value: v } } });
  const film = {
    id: "Q13417189",
    labels: { "zh-cn": { value: "星际穿越" }, en: { value: "Interstellar" } },
    descriptions: { "zh-cn": { value: "2014年电影" } },
    claims: {
      P31: [claim("Q11424")],
      P577: [{ mainsnak: { datavalue: { value: { time: "+2014-11-05T00:00:00Z" } } } }],
      P57: [claim("Q25191")],
      P345: [text("tt0816692")],
      P3383: [text("Interstellar poster.jpg")],
    },
    sitelinks: {},
  };
  const person = { id: "Q25191", labels: { en: { value: "Christopher Nolan" } } };
  const other = { id: "Q1", labels: { en: { value: "Universe" } }, claims: { P31: [claim("Q99")] } };
  const route = async (url: string) => {
    if (url.includes("wbsearchentities")) return json({ search: [{ id: "Q13417189" }, { id: "Q1" }] });
    if (url.includes("ids=Q25191")) return json({ entities: { Q25191: person } });
    if (url.includes("ids=Q13417189&")) return json({ entities: { Q13417189: film } });
    if (url.includes("wbgetentities")) return json({ entities: { Q13417189: film, Q1: other } });
    return json({}, 404);
  };

  it("keeps only films and series, with Chinese labels and a poster", async () => {
    const p = createWikidataProvider({ enabled: true, fetch: route, sleep: async () => {} });
    const page = await p.search({ query: "星际穿越", kind: "movie" });
    expect(page.results).toHaveLength(1);
    expect(page.results[0]).toMatchObject({ ref: { kind: "movie", id: "Q13417189" }, name: "星际穿越", year: 2014 });
    expect(page.results[0].posterUrl).toContain("Special:FilePath/Interstellar%20poster.jpg");
    expect((await p.search({ query: "x", kind: "tv" })).results).toHaveLength(0);
  });

  it("maps a title with director and external ids; seasons are unavailable", async () => {
    const p = createWikidataProvider({ enabled: true, fetch: route, sleep: async () => {} });
    const t = await p.getTitle({ kind: "movie", id: "Q13417189" });
    expect(t).toMatchObject({
      provider: "wikidata",
      year: 2014,
      director: "Christopher Nolan",
      externalIds: { imdb: "tt0816692" },
    });
    await expect(p.getSeason({ kind: "tv", id: "Q1" }, 1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("OMDb", () => {
  it("needs an API key", async () => {
    const p = createOmdbProvider({ enabled: true });
    expect(p.status().state).toBe("NOT_CONFIGURED");
    await expect(p.search({ query: "x" })).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("searches, maps and handles API errors", async () => {
    const { fn, calls } = mockFetch({
      "s=inception": {
        Response: "True",
        totalResults: "1",
        Search: [{ Title: "Inception", Year: "2010", imdbID: "tt1375666", Type: "movie", Poster: "N/A" }],
      },
      "i=tt1375666": {
        Response: "True",
        Title: "Inception",
        Year: "2010",
        Runtime: "148 min",
        Genre: "Action, Sci-Fi",
        Director: "Christopher Nolan",
        Actors: "Leonardo DiCaprio",
        Plot: "Dreams.",
        imdbRating: "8.8",
        imdbVotes: "2,300,000",
        Type: "movie",
      },
      "s=nothing": { Response: "False", Error: "Movie not found!" },
      "s=bad": { Response: "False", Error: "Invalid API key!" },
    });
    const p = createOmdbProvider({ enabled: true, apiKey: "k", fetch: fn, sleep: async () => {} });
    const page = await p.search({ query: "inception", kind: "movie" });
    expect(page.results[0]).toMatchObject({ ref: { kind: "movie", id: "tt1375666" }, year: 2010, posterUrl: null });
    expect(calls[0]).toContain("apikey=k");
    const t = await p.getTitle({ kind: "movie", id: "tt1375666" });
    expect(t).toMatchObject({
      runtimeMin: 148,
      rating: 8.8,
      voteCount: 2300000,
      genres: ["Action", "Sci-Fi"],
      director: "Christopher Nolan",
    });
    expect((await p.search({ query: "nothing" })).results).toHaveLength(0);
    await expect(p.search({ query: "bad" })).rejects.toMatchObject({ code: "AUTH" });
  });
});

describe("automatic matching", () => {
  const cand = (score: number) => ({
    provider: "x",
    ref: { kind: "movie" as const, id: String(score) },
    name: "n",
    originalName: null,
    year: null,
    posterUrl: null,
    score,
  });

  it("only picks a single clearly-best, high-scoring candidate", () => {
    expect(pickConfident([cand(0.95), cand(0.6)])?.score).toBe(0.95);
    expect(pickConfident([cand(0.95), cand(0.92)])).toBeNull(); // ambiguous
    expect(pickConfident([cand(0.85)])).toBeNull(); // below the auto threshold
    expect(pickConfident([])).toBeNull();
  });
});
