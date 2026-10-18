// TVBox resource -> Whale-Film Title -> TMDB (or backup metadata) matching.
// Reuses the filename matcher's scoring (media-parse.ts) and the metadata provider contract;
// no title is created or linked without an administrator's confirmation.
import type { PrismaClient } from "@/generated/prisma/client";
import { scoreCandidate, type ParsedMedia } from "../media-parse";
import { kindToTitleType, type MetadataProvider, type MetadataRef } from "../metadata/types";
import type { VodDetail, VodItem } from "./types";

export type ResourceKind = "movie" | "tv";

/** Movie unless the site says otherwise or the line has several differently-numbered episodes. */
export function guessKind(
  item: Pick<VodItem, "typeName" | "remarks">,
  detail?: Pick<VodDetail, "lines">,
): ResourceKind {
  const t = item.typeName;
  if (/电影|影片|剧场版|movie/i.test(t) && !/电视剧|连续剧/.test(t)) return "movie";
  if (/剧|动漫|动画|综艺|番|anime|series|tv/i.test(t)) return "tv";
  if (/第\s*\d+\s*[集话期]|更新至|全\s*\d+\s*集|EP\d+/i.test(item.remarks)) return "tv";
  const longest = Math.max(0, ...(detail?.lines ?? []).map((l) => l.episodes.length));
  return longest > 3 ? "tv" : "movie";
}

/** "名称 第二季", "名称(2020)", "名称[国语]" -> bare title. */
export function cleanName(name: string): string {
  return name
    .replace(/[\[(（【][^\])）】]*[\])）】]/g, " ")
    .replace(/第?\s*[0-9一二三四五六七八九十]+\s*[季部]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const parsedFor = (item: Pick<VodItem, "name" | "year">, kind: ResourceKind): ParsedMedia => {
  const year = /^\d{4}$/.test(item.year) ? Number(item.year) : undefined;
  const title = cleanName(item.name) || item.name;
  return kind === "movie"
    ? { kind: "movie", title, year, confidence: 1 }
    : { kind: "episode", title, season: 1, episode: 1, year, confidence: 1 };
};

export type CatalogMatch = {
  id: string;
  name: string;
  year: number | null;
  type: "MOVIE" | "SERIES";
  score: number;
  status: string;
};
export type MetadataMatch = {
  provider: string;
  ref: MetadataRef;
  name: string;
  originalName: string | null;
  year: number | null;
  posterUrl: string | null;
  score: number;
};
export type MatchSuggestions = {
  catalog: CatalogMatch[];
  metadata: MetadataMatch[];
  best: { kind: "catalog"; id: string } | { kind: "metadata"; provider: string; ref: MetadataRef } | null;
};

/** Score above which a candidate is pre-selected in the admin UI (never applied automatically). */
export const SUGGEST_SCORE = 0.85;

export async function suggestMatches(
  db: PrismaClient,
  providers: MetadataProvider[],
  item: Pick<VodItem, "name" | "year" | "typeName" | "remarks">,
  detail?: Pick<VodDetail, "lines">,
  query?: string,
): Promise<MatchSuggestions> {
  const kind = guessKind(item, detail);
  const parsed = parsedFor({ name: query?.trim() || item.name, year: item.year }, kind);
  const type = kindToTitleType(kind);

  const pool = await db.title.findMany({
    select: { id: true, name: true, originalName: true, year: true, type: true, status: true },
  });
  const catalog = pool
    .map((t) => ({
      id: t.id,
      name: t.name,
      year: t.year,
      type: t.type,
      status: t.status,
      score: scoreCandidate(parsed, t),
    }))
    .filter((c) => c.score > 0.5 && c.type === type)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const metadata: MetadataMatch[] = [];
  for (const provider of providers) {
    try {
      const year = parsed.kind === "movie" ? parsed.year : undefined;
      let page = await provider.search({ query: parsed.title, kind, year });
      if (page.results.length === 0 && year) page = await provider.search({ query: parsed.title, kind });
      for (const r of page.results.slice(0, 8)) {
        const t = kindToTitleType(r.ref.kind);
        if (t !== type) continue;
        metadata.push({
          provider: provider.id,
          ref: r.ref,
          name: r.name,
          originalName: r.originalName,
          year: r.year,
          posterUrl: r.posterUrl,
          score: scoreCandidate(parsed, { name: r.name, originalName: r.originalName, year: r.year, type: t }),
        });
      }
      // Providers are in priority order (TMDB first): stop at the first one that finds something good.
      if (metadata.some((m) => m.score >= SUGGEST_SCORE)) break;
    } catch {
      /* provider unavailable or not configured: try the next one */
    }
  }
  metadata.sort((a, b) => b.score - a.score);
  const top = metadata.slice(0, 6);

  const c0 = catalog[0];
  const m0 = top[0];
  const best =
    c0 && c0.score >= SUGGEST_SCORE && (!m0 || c0.score >= m0.score)
      ? ({ kind: "catalog", id: c0.id } as const)
      : m0 && m0.score >= SUGGEST_SCORE
        ? ({ kind: "metadata", provider: m0.provider, ref: m0.ref } as const)
        : null;
  return { catalog, metadata: top, best };
}
