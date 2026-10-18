import { describe, expect, it } from "vitest";
import {
  confidenceOf,
  findMatch,
  normalizeTitle,
  parseMediaPath,
  parseNumber,
  rankCandidates,
  REVIEW_THRESHOLD,
  scoreCandidate,
  similarity,
  slugify,
  type MatchCandidate,
} from "../media-parse";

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

describe("parseMediaPath: formats from the integration brief", () => {
  it.each([
    [
      "Movie.Name.2024.1080p.mp4",
      { kind: "movie", title: "Movie Name", year: 2024, resolution: "1080p", container: "mp4" },
    ],
    [
      "Movie.Name.2024.2160p.mkv",
      { kind: "movie", title: "Movie Name", year: 2024, resolution: "2160p", container: "mkv" },
    ],
    ["Series.Name.S01E01.mp4", { kind: "episode", title: "Series Name", season: 1, episode: 1, container: "mp4" }],
    [
      "Series.Name.S01E02.1080p.mkv",
      { kind: "episode", title: "Series Name", season: 1, episode: 2, resolution: "1080p", container: "mkv" },
    ],
  ])("%s", (path, expected) => {
    const p = parseMediaPath(path);
    expect(p).toMatchObject(expected);
    expect(confidenceOf(p)).toBeGreaterThanOrEqual(REVIEW_THRESHOLD);
  });
});

describe("parseMediaPath: show name only in the folders", () => {
  it.each([
    ["全职高手/第一季/S01E01.mp4", { kind: "episode", title: "全职高手", season: 1, episode: 1 }],
    ["全职高手/第三季/S03E17.mkv", { kind: "episode", title: "全职高手", season: 3, episode: 17 }],
    ["全职高手/特别篇/SPE02.mp4", { kind: "episode", title: "全职高手", season: 0, episode: 2 }],
    ["番剧/某动画 (2019)/Season 2/05.mkv", { kind: "episode", title: "某动画", year: 2019, season: 2, episode: 5 }],
    ["Shows/Some Show/Season 01/E07.mp4", { kind: "episode", title: "Some Show", season: 1, episode: 7 }],
    ["你的名字/S01E01.mkv", { kind: "episode", title: "你的名字", season: 1, episode: 1 }],
    ["再见18班/SE02.mkv", { kind: "episode", title: "再见18班", season: 1, episode: 2 }],
  ])("%s", (path, expected) => {
    const p = parseMediaPath(path);
    expect(p).toMatchObject(expected);
    expect(confidenceOf(p)).toBeGreaterThanOrEqual(REVIEW_THRESHOLD);
  });

  it("stays unknown without a usable folder or episode number", () => {
    expect(parseMediaPath("S01E01.mp4").kind).toBe("unknown");
    expect(parseMediaPath("进击的巨人/最终季/S01E01.mp4").kind).toBe("unknown"); // season number unknown
    expect(parseMediaPath("Shows/S01E01.mp4").kind).toBe("unknown"); // only a generic folder
    expect(parseMediaPath("Some Show/extras.mp4").kind).toBe("unknown");
  });
});

describe("parseMediaPath: Chinese names", () => {
  it.each([
    ["流浪地球.2019.1080p.mp4", { kind: "movie", title: "流浪地球", year: 2019, resolution: "1080p" }],
    ["流浪地球2 (2023).mkv", { kind: "movie", title: "流浪地球2", year: 2023 }],
    ["三体.S01E01.mp4", { kind: "episode", title: "三体", season: 1, episode: 1 }],
    ["某剧 第二季 第10集.mkv", { kind: "episode", title: "某剧", season: 2, episode: 10 }],
    ["三体/第1季/第01集.mp4", { kind: "episode", title: "三体", season: 1, episode: 1 }],
    ["Shows/狂飙/Season 02/狂飙 第十二集.mp4", { kind: "episode", title: "狂飙", season: 2, episode: 12 }],
    ["【字幕组】某动画 第三话【1080P】.mp4", { kind: "episode", title: "某动画", season: 1, episode: 3 }],
  ])("%s", (path, expected) => {
    expect(parseMediaPath(path)).toMatchObject(expected);
  });

  it("marks ambiguous fansub numbering for review", () => {
    const p = parseMediaPath("[字幕组] 某动画 - 02 [1080P].mkv");
    expect(p).toMatchObject({ kind: "episode", title: "某动画", episode: 2 });
    expect(confidenceOf(p)).toBeLessThan(REVIEW_THRESHOLD);
  });

  it("does not read a trailing year as an episode", () => {
    expect(parseMediaPath("Some Movie - 2019.mp4")).toMatchObject({ kind: "movie", year: 2019 });
  });

  it("keeps the title of unknown files for manual search", () => {
    expect(parseMediaPath("流浪地球.mp4")).toMatchObject({ kind: "unknown", title: "流浪地球", confidence: 0 });
  });

  it("converts Chinese numerals", () => {
    expect([
      parseNumber("十"),
      parseNumber("十二"),
      parseNumber("二十三"),
      parseNumber("一百零五"),
      parseNumber("x"),
    ]).toEqual([10, 12, 23, 105, null]);
  });
});

describe("scoring", () => {
  it("scores exact name + year highest and penalises remakes", () => {
    const movie = { kind: "movie" as const, title: "Dune", year: 2021, confidence: 0.9 };
    expect(scoreCandidate(movie, { name: "沙丘", originalName: "Dune", year: 2021, type: "MOVIE" })).toBe(1);
    expect(scoreCandidate(movie, { name: "Dune", year: 1984, type: "MOVIE" })).toBeLessThan(0.5);
    expect(scoreCandidate(movie, { name: "Dune", year: 2021, type: "SERIES" })).toBe(0);
  });

  it("gives partial credit to similar Chinese names", () => {
    expect(similarity("流浪地球2", "流浪地球")).toBeGreaterThan(0.8);
    expect(similarity("三体", "流浪地球")).toBe(0);
  });

  it("refuses to auto-match low-confidence parses or close runners-up", () => {
    const low = { kind: "episode" as const, title: "某动画", season: 1, episode: 2, confidence: 0.6 };
    expect(findMatch(low, [{ id: "a", name: "某动画", type: "SERIES" }])).toBeNull();
    const twins: MatchCandidate[] = [
      { id: "a", name: "Heat", year: 1995, type: "MOVIE" },
      { id: "b", name: "Heat", year: 1995, type: "MOVIE" },
    ];
    expect(findMatch({ kind: "movie", title: "Heat", year: 1995 }, twins)).toBeNull();
    expect(rankCandidates({ kind: "movie", title: "Heat", year: 1995 }, twins)).toHaveLength(2);
  });
});
