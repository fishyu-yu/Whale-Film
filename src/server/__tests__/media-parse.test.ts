import { describe, expect, it } from "vitest";
import { findMatch, normalizeTitle, parseMediaPath, slugify, type MatchCandidate } from "../media-parse";

describe("parseMediaPath", () => {
  it("parses a movie with year without mistaking the year for an episode", () => {
    expect(parseMediaPath("Movies/Big Buck Bunny (2008)/Big.Buck.Bunny.2008.480p.webm")).toMatchObject({
      kind: "movie",
      title: "Big Buck Bunny",
      year: 2008,
    });
  });

  it("parses SxxEyy episodes", () => {
    expect(parseMediaPath("Shows/Caminandes/Season 01/Caminandes.S01E02.Gran.Dillama.480p.webm")).toMatchObject({
      kind: "episode",
      title: "Caminandes",
      season: 1,
      episode: 2,
    });
  });

  it("parses episodes that also carry a year", () => {
    expect(parseMediaPath("Some.Show.2019.S02E03.1080p.mkv")).toMatchObject({ kind: "episode", season: 2, episode: 3 });
  });

  it("falls back to a 'Name (Year)' parent folder", () => {
    expect(parseMediaPath("Movies/Sintel (2010)/movie.mp4")).toMatchObject({
      kind: "movie",
      title: "Sintel",
      year: 2010,
    });
  });

  it("reports unknown files instead of guessing", () => {
    expect(parseMediaPath("Test/Mux.HLS.Test.Stream.m3u8").kind).toBe("unknown");
  });
});

describe("normalizeTitle / slugify", () => {
  it("ignores case, accents and punctuation", () => {
    expect(normalizeTitle("Amélie: Le Fabuleux Destin!")).toBe(normalizeTitle("amelie le fabuleux destin"));
  });
  it("keeps CJK characters", () => {
    expect(slugify("钢铁之泪 2012")).toBe("钢铁之泪-2012");
  });
});

describe("findMatch", () => {
  const candidates: MatchCandidate[] = [
    { id: "bbb", name: "大雄兔", originalName: "Big Buck Bunny", year: 2008, type: "MOVIE" },
    { id: "remake", name: "Dune", year: 2021, type: "MOVIE" },
    { id: "show", name: "Caminandes", year: 2013, type: "SERIES" },
  ];

  it("matches on original name and year", () => {
    expect(findMatch({ kind: "movie", title: "Big Buck Bunny", year: 2008 }, candidates)?.id).toBe("bbb");
  });
  it("does not match a movie with a different year", () => {
    expect(findMatch({ kind: "movie", title: "Dune", year: 1984 }, candidates)).toBeNull();
  });
  it("matches episodes only to series", () => {
    expect(findMatch({ kind: "episode", title: "Caminandes", season: 1, episode: 1 }, candidates)?.id).toBe("show");
    expect(findMatch({ kind: "episode", title: "Big Buck Bunny", season: 1, episode: 1 }, candidates)).toBeNull();
  });
});
