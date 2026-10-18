import { filenameParse, type ParsedFilename, type ParsedShow } from "@ctrl/video-filename-parser";

// Release-name parsing is delegated to @ctrl/video-filename-parser (MIT).
// This module adapts its output to CineFlow's movie/episode model, adds basic
// Chinese naming conventions (第1季 第2集, EP02, 【字幕组】) and a confidence
// value. Anything below REVIEW_THRESHOLD must go to manual review.

type Common = {
  title: string;
  year?: number;
  /** e.g. "1080p", "2160p" */
  resolution?: string;
  /** File extension without the dot, e.g. "mkv". */
  container?: string;
  /** 0..1, how sure the parser is about kind, title and numbers. */
  confidence?: number;
};

export type ParsedMedia =
  | (Common & { kind: "movie" })
  | (Common & { kind: "episode"; season: number; episode: number })
  | (Common & { kind: "unknown" });

/** Parses below this confidence are never matched automatically. */
export const REVIEW_THRESHOLD = 0.8;

const EXT = /\.(mp4|m4v|webm|mkv|mov|m3u8|avi|ts|flv|wmv|rmvb)$/i;
// S01E02, s1e2, 1x02, S01.E02
const EPISODE_MARKER = /(^|[^a-z0-9])(s\d{1,3}[ ._-]?e\d{1,4}|\d{1,2}x\d{2,3})([^a-z0-9]|$)/i;
const CJK = /[㐀-鿿]/;
const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const NUM = "(\\d{1,4}|[零〇一二两三四五六七八九十百]{1,5})";
const CN_SEASON = new RegExp(`第\\s*${NUM}\\s*季`);
const CN_EPISODE = new RegExp(`第\\s*${NUM}\\s*[集话話回]`);
const EP_TOKEN = /(?:^|[^a-z0-9])(?:ep?|episode)[ ._-]?(\d{1,4})(?:[^a-z0-9]|$)/i;
// "[Group] Title - 02 [1080p]" (common for anime releases)
const DASH_EPISODE = /\s-\s(\d{1,3})(?:v\d)?(?=\s*(?:[[(【]|$))/;
const GROUP_PREFIX = /^\s*[[【]/;
const SEASON_FOLDER = /^(?:season|s)[ ._-]?(\d{1,3})$/i;
const RESOLUTION =
  /(?:^|[^a-z0-9])(2160|1440|1080|720|576|480|360)[pi](?:[^a-z0-9]|$)|(?:^|[^a-z0-9])(4k|uhd)(?:[^a-z0-9]|$)/i;
const YEAR = /(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)/;

// Folder names that carry no title: containers such as "Shows" or "电视剧".
const GENERIC_FOLDER =
  /^(?:movies?|films?|tv|shows?|series|anime|videos?|media|downloads?|电影|电视剧|剧集|动漫|动画|番剧|综艺|纪录片|我的资源)$/i;
// "特别篇", "Specials", "OVA": season 0 (extras), not part of a numbered season.
// Season folders without a number ("最终季"): which season is unknown, so leave the file for review.
const UNNUMBERED_SEASON = /^(?:最终季|最后一季|最终章|完结篇|final[ ._-]?season)$/i;
const SPECIAL_FOLDER = /^(?:特别篇|特典|番外篇?|specials?|extras?|sp|ova|oad)$/i;
const SPECIAL_FILE = /^(?:sp|spe|sps|ova|oad)[ ._-]?(\d{1,3})$/i;
const FILE_EPISODE: RegExp[] = [
  /^(?:e|ep|se|episode)[ ._-]?(\d{1,4})$/i,
  /^第\s*(\d{1,4}|[零〇一二两三四五六七八九十百]{1,5})\s*[集话話回]$/,
  /^(\d{1,3})$/,
];

/**
 * "全职高手/第一季/S01E01.mp4": the file name has an episode number but no show
 * name, so the show comes from the nearest folder that is not a season,
 * specials or generic container folder, and the season from a season folder.
 */
function parseFromFolders(base: string, folders: string[]): ParsedMedia | null {
  const name = base.trim();
  let season: number | null = null;
  let episode: number | null = null;
  const se = /^s(\d{1,3})[ ._-]?e(\d{1,4})$/i.exec(name) ?? /^(\d{1,2})x(\d{2,3})$/i.exec(name);
  const special = SPECIAL_FILE.exec(name);
  if (se) {
    season = Number(se[1]);
    episode = Number(se[2]);
  } else if (special) {
    season = 0;
    episode = Number(special[1]);
  } else {
    for (const re of FILE_EPISODE) {
      const m = re.exec(name);
      if (m) {
        episode = parseNumber(m[1]);
        break;
      }
    }
  }
  if (episode == null) return null;

  let showFolder: string | undefined;
  let folderSeason: number | null = null;
  for (const f of [...folders].reverse()) {
    const sn = SEASON_FOLDER.exec(f)?.[1] ?? CN_SEASON.exec(f)?.[1];
    if (sn) {
      folderSeason ??= parseNumber(sn);
    } else if (UNNUMBERED_SEASON.test(f)) {
      return null;
    } else if (SPECIAL_FOLDER.test(f)) {
      folderSeason ??= 0;
    } else if (!GENERIC_FOLDER.test(f)) {
      showFolder = f;
      break;
    }
  }
  if (!showFolder) return null;
  const title = cleanTitle(showFolder.replace(/[(（]\d{4}[)）]/, " "));
  if (!title) return null;
  const year = /[(（]((?:19|20)\d{2})[)）]/.exec(showFolder)?.[1];
  return {
    kind: "episode",
    title,
    year: year ? Number(year) : undefined,
    season: season ?? folderSeason ?? 1,
    episode,
    confidence: 0.85,
  };
}

/** Chinese or Arabic numeral → number ("十二" → 12, "3" → 3). */
export function parseNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) current = CN_DIGITS[ch];
    else if (ch === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else return null;
  }
  return total + current;
}

function resolutionOf(s: string): string | undefined {
  const m = RESOLUTION.exec(s);
  if (!m) return undefined;
  return m[1] ? `${m[1]}p` : "2160p";
}

/** Strips brackets, release tags and separators from a raw title fragment. */
function cleanTitle(s: string): string {
  return s
    .replace(/[[【(（][^\]】)）]*[\]】)）]/g, " ")
    .replace(/[._]+/g, " ")
    .replace(/[\s([（【-]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Chinese / fansub style names the release parser does not handle. */
function parseCjk(base: string, folders: string[]): ParsedMedia | null {
  const se = CN_SEASON.exec(base);
  const ep = CN_EPISODE.exec(base);
  const epToken = ep ? null : EP_TOKEN.exec(base);
  const dash = ep || epToken || !GROUP_PREFIX.test(base) ? null : DASH_EPISODE.exec(base);
  const episodeMatch = ep ?? epToken ?? dash;
  const year = YEAR.exec(base)?.[1];

  if (episodeMatch) {
    const episode = parseNumber(episodeMatch[1]);
    const folderSeason = folders.map((f) => SEASON_FOLDER.exec(f)?.[1] ?? CN_SEASON.exec(f)?.[1]).find(Boolean);
    const season = se ? parseNumber(se[1]) : folderSeason ? parseNumber(folderSeason) : 1;
    const cut = Math.min(...[se?.index, episodeMatch.index].filter((i): i is number => i != null));
    let title = cleanTitle(base.slice(0, cut).replace(YEAR, " "));
    // "Show/第1季/第01集.mp4": take the show name from the folders.
    if (!title) {
      const showFolder = folders.filter((f) => !SEASON_FOLDER.test(f) && !CN_SEASON.test(f)).pop();
      title = showFolder ? cleanTitle(showFolder.replace(/\(\d{4}\)/, "")) : "";
    }
    if (!title || episode == null || season == null) return null;
    return {
      kind: "episode",
      title,
      year: year ? Number(year) : undefined,
      season,
      episode,
      confidence: ep || epToken ? 0.85 : 0.6,
    };
  }

  if (CJK.test(base) && year) {
    const title = cleanTitle(base.slice(0, base.indexOf(year)));
    if (title) return { kind: "movie", title, year: Number(year), confidence: 0.85 };
  }
  return null;
}

export function parseMediaPath(path: string): ParsedMedia {
  const parts = path.split("/");
  const fileName = parts.pop() ?? path;
  const container = EXT.exec(fileName)?.[1].toLowerCase();
  const base = fileName.replace(EXT, "");
  const extra = { resolution: resolutionOf(base), container };

  // The parser must be told whether a name is TV; with the hint on it reads a
  // plain year ("Movie.2008") as S20E08. Only use it for explicit markers.
  const tv = EPISODE_MARKER.test(base) ? filenameParse(base, true) : null;
  if (tv && isShow(tv) && tv.seasons?.length && tv.episodeNumbers?.length && tv.title) {
    // The release parser splits CJK titles poorly ("三体.S01E01" → "三"); use
    // everything before the marker instead.
    const marker = EPISODE_MARKER.exec(base)!;
    const cjkTitle = CJK.test(base)
      ? cleanTitle(base.slice(0, marker.index + marker[1].length).replace(YEAR, " "))
      : "";
    return {
      kind: "episode",
      title: cjkTitle || tv.title.trim(),
      year: toYear(tv.year),
      season: tv.seasons[0],
      episode: tv.episodeNumbers[0],
      ...extra,
      confidence: 0.95,
    };
  }

  const cjk = parseCjk(base, parts);
  if (cjk) return { ...cjk, ...extra };

  const fromFolders = parseFromFolders(base, parts);
  if (fromFolders) return { ...fromFolders, ...extra };

  const movie = filenameParse(base, false);
  if (movie.title && movie.year) {
    return { kind: "movie", title: movie.title.trim(), year: toYear(movie.year), ...extra, confidence: 0.9 };
  }

  // Fall back to the parent folder, e.g. "Movies/Sintel (2010)/sintel.webm".
  const folder = parts[parts.length - 1];
  const folderMatch = folder?.match(/^(.+?)\s*[(（](\d{4})[)）]$/);
  if (folderMatch) {
    return { kind: "movie", title: folderMatch[1].trim(), year: Number(folderMatch[2]), ...extra, confidence: 0.85 };
  }

  return {
    kind: "unknown",
    title: cleanTitle(movie.title || base),
    ...extra,
    confidence: 0,
  };
}

/** Confidence of a stored parse (rows written before confidence existed count as reliable). */
export function confidenceOf(p: ParsedMedia): number {
  if (p.kind === "unknown") return 0;
  return p.confidence ?? 0.9;
}

function isShow(p: ParsedFilename): p is ParsedShow {
  return "isTv" in p && p.isTv === true;
}

function toYear(y: string | number | null | undefined): number | undefined {
  const n = Number(y);
  return Number.isInteger(n) && n > 1880 && n < 2200 ? n : undefined;
}

/** Lower-case, accent- and punctuation-insensitive key for title comparison. */
export function normalizeTitle(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function slugify(s: string): string {
  const slug = normalizeTitle(s).replace(/\s+/g, "-");
  return slug || "title";
}

// ---------------------------------------------------------------- scoring

export type MatchCandidate = {
  id: string;
  name: string;
  originalName?: string | null;
  year?: number | null;
  type: "MOVIE" | "SERIES";
};

function bigrams(s: string): string[] {
  const t = s.replace(/\s+/g, "");
  if (t.length < 2) return [t];
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/** Sørensen–Dice similarity of character bigrams (works for CJK and Latin). */
export function similarity(a: string, b: string): number {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = bigrams(x);
  const B = bigrams(y);
  const counts = new Map<string, number>();
  for (const g of A) counts.set(g, (counts.get(g) ?? 0) + 1);
  let hits = 0;
  for (const g of B) {
    const n = counts.get(g) ?? 0;
    if (n > 0) {
      hits++;
      counts.set(g, n - 1);
    }
  }
  return (2 * hits) / (A.length + B.length);
}

/**
 * Match score 0..1 between a parsed file and a title: 80% name similarity
 * (best of name / original name), 20% year agreement. Movies whose years are
 * more than one apart are usually different films (remakes) and are halved.
 */
export function scoreCandidate(
  parsed: ParsedMedia,
  c: { name: string; originalName?: string | null; year?: number | null; type: "MOVIE" | "SERIES" },
): number {
  if (parsed.kind === "unknown") return 0;
  if (c.type !== (parsed.kind === "movie" ? "MOVIE" : "SERIES")) return 0;
  const name = Math.max(
    similarity(parsed.title, c.name),
    c.originalName ? similarity(parsed.title, c.originalName) : 0,
  );
  let year = 0.5;
  let penalty = 1;
  if (parsed.year && c.year) {
    const diff = Math.abs(parsed.year - c.year);
    year = diff === 0 ? 1 : diff === 1 ? 0.6 : 0;
    if (diff > 1 && parsed.kind === "movie") penalty = 0.5;
  }
  return Math.round((0.8 * name + 0.2 * year) * penalty * 1000) / 1000;
}

export type ScoredCandidate<T> = T & { score: number };

export function rankCandidates<T extends MatchCandidate>(parsed: ParsedMedia, candidates: T[], take = 5) {
  return candidates
    .map((c) => ({ ...c, score: scoreCandidate(parsed, c) }))
    .filter((c) => c.score > 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, take);
}

/** Score required for automatic mapping to an existing catalog title. */
export const AUTO_MATCH_SCORE = 0.9;

/**
 * The single catalog title a file can be mapped to without review, or null.
 * Requires a confident parse, a high score and a clear winner.
 */
export function findMatch<T extends MatchCandidate>(parsed: ParsedMedia, candidates: T[]): ScoredCandidate<T> | null {
  if (confidenceOf(parsed) < REVIEW_THRESHOLD) return null;
  const [best, second] = rankCandidates(parsed, candidates, 2);
  if (!best || best.score < AUTO_MATCH_SCORE) return null;
  if (second && second.score > best.score - 0.1) return null;
  return best;
}
