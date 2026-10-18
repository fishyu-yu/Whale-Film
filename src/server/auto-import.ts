// Automatic matching against online metadata.
//
// After the catalog pass (autoMatchSource) some files still have no title. For
// each group of such files (same work), the providers are tried in priority
// order (TMDB, then the free backups, then offline sets): the first provider
// that returns one clear, high-scoring candidate is imported as a DRAFT title
// and the files are mapped to it (AUTO_MATCHED). Nothing is published, and
// unclear matches stay in the manual review queue.
// Framework-agnostic: the Prisma client and providers are injected.
import type { PrismaClient } from "@/generated/prisma/client";
import { importTitle } from "./metadata/import";
import { isUsable, kindToTitleType, type MetadataProvider } from "./metadata/types";
import { AUTO_MATCH_SCORE, confidenceOf, REVIEW_THRESHOLD } from "./media-parse";
import { findMetadataCandidates, groupKey, mapToTitle, parsedOf, type MetadataCandidate } from "./matching";

export type AutoImportResult = { groups: number; titles: number; files: number; failed: number };

/** One candidate that is clearly better than the rest, or null (the group goes to review). */
export function pickConfident(candidates: MetadataCandidate[]): MetadataCandidate | null {
  const [best, second] = [...candidates].sort((a, b) => b.score - a.score);
  if (!best || best.score < AUTO_MATCH_SCORE) return null;
  if (second && second.score > best.score - 0.1) return null;
  return best;
}

export async function autoImportFromMetadata(
  db: PrismaClient,
  sourceId: string,
  providers: MetadataProvider[],
  opts: { maxGroups?: number } = {},
): Promise<AutoImportResult> {
  const result: AutoImportResult = { groups: 0, titles: 0, files: 0, failed: 0 };
  const usable = providers.filter((p) => isUsable(p.status()));
  if (usable.length === 0) return result;

  const files = await db.mediaFile.findMany({
    where: { sourceId, missing: false, titleId: null, matchStatus: { not: "IGNORED" } },
    orderBy: { path: "asc" },
  });
  const groups = new Map<string, typeof files>();
  for (const f of files) {
    const parsed = parsedOf(f);
    if (parsed.kind === "unknown" || confidenceOf(parsed) < REVIEW_THRESHOLD) continue;
    const key = groupKey(parsed);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }

  for (const group of [...groups.values()].slice(0, opts.maxGroups ?? 60)) {
    result.groups++;
    const ids = group.map((f) => f.id);
    let done = false;
    for (const provider of usable) {
      let pick: MetadataCandidate | null = null;
      try {
        pick = pickConfident(await findMetadataCandidates(db, provider, ids));
      } catch {
        continue; // provider down or rate limited: try the next one
      }
      if (!pick) continue;
      try {
        const { titleId, created } = await importTitle(db, provider, pick.ref, { images: false, seasons: true });
        const title = await db.title.findUniqueOrThrow({ where: { id: titleId }, select: { id: true, type: true } });
        if (title.type !== kindToTitleType(pick.ref.kind)) continue;
        let mapped = 0;
        for (const f of group) {
          try {
            await mapToTitle(db, f.id, title, parsedOf(f), "AUTO_MATCHED", pick.score);
            mapped++;
          } catch {
            // e.g. a series file without season/episode numbers: leave it for review
          }
        }
        if (mapped > 0) {
          result.files += mapped;
          if (created) result.titles++;
          done = true;
          break;
        }
      } catch {
        result.failed++;
      }
    }
    if (!done) await db.mediaFile.updateMany({ where: { id: { in: ids } }, data: { matchStatus: "NEEDS_REVIEW" } });
  }
  return result;
}
