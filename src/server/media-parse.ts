import { filenameParse, type ParsedFilename, type ParsedShow } from "@ctrl/video-filename-parser";

// Release-name parsing is delegated to @ctrl/video-filename-parser (MIT).
// This module only adapts its output to CineFlow's movie/episode model.

export type ParsedMedia =
  | { kind: "movie"; title: string; year?: number; resolution?: string }
  | { kind: "episode"; title: string; year?: number; season: number; episode: number; resolution?: string }
  | { kind: "unknown"; title: string };

const EXT = /\.(mp4|m4v|webm|mkv|mov|m3u8|avi|ts)$/i;
// S01E02, s1e2, 1x02, S01.E02
const EPISODE_MARKER = /(^|[^a-z0-9])(s\d{1,3}[ ._-]?e\d{1,4}|\d{1,2}x\d{2,3})([^a-z0-9]|$)/i;

export function parseMediaPath(path: string): ParsedMedia {
  const fileName = path.split("/").pop() ?? path;
  const base = fileName.replace(EXT, "");

  // The parser must be told whether a name is TV; with the hint on it reads a
  // plain year ("Movie.2008") as S20E08. Only use it for explicit markers.
  const tv = EPISODE_MARKER.test(base) ? filenameParse(base, true) : null;
  if (tv && isShow(tv) && tv.seasons?.length && tv.episodeNumbers?.length && tv.title) {
    return {
      kind: "episode",
      title: tv.title.trim(),
      year: toYear(tv.year),
      season: tv.seasons[0],
      episode: tv.episodeNumbers[0],
      resolution: tv.resolution,
    };
  }

  const movie = filenameParse(base, false);
  if (movie.title && movie.year) {
    return { kind: "movie", title: movie.title.trim(), year: toYear(movie.year), resolution: movie.resolution };
  }

  // Fall back to the parent folder, e.g. "Movies/Sintel (2010)/sintel.webm".
  const folder = path.split("/").slice(-2, -1)[0];
  const folderMatch = folder?.match(/^(.+?)\s*\((\d{4})\)$/);
  if (folderMatch) return { kind: "movie", title: folderMatch[1].trim(), year: Number(folderMatch[2]) };

  return { kind: "unknown", title: (movie.title || base).replace(/[._]+/g, " ").trim() };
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

export type MatchCandidate = {
  id: string;
  name: string;
  originalName?: string | null;
  year?: number | null;
  type: "MOVIE" | "SERIES";
};

/** Picks the best catalog title for a parsed file, or null. */
export function findMatch(parsed: ParsedMedia, candidates: MatchCandidate[]): MatchCandidate | null {
  if (parsed.kind === "unknown") return null;
  const wantType = parsed.kind === "movie" ? "MOVIE" : "SERIES";
  const key = normalizeTitle(parsed.title);
  const sameName = candidates.filter(
    (c) =>
      c.type === wantType &&
      (normalizeTitle(c.name) === key || (c.originalName && normalizeTitle(c.originalName) === key)),
  );
  if (sameName.length === 0) return null;
  if (parsed.year) {
    const exact = sameName.find((c) => c.year === parsed.year);
    if (exact) return exact;
    // A year mismatch on movies usually means a different film (remakes).
    if (parsed.kind === "movie") return sameName.find((c) => c.year == null) ?? null;
  }
  return sameName[0];
}
