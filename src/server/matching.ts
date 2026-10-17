// File → catalog matching and the manual review workflow.
//
//   MediaFile ─parse→ ParsedMedia ─score→ catalog / metadata candidates
//            ─review→ Movie title, or Series → Season → Episode
//
// Only a confident parse with a clear, high-scoring catalog match is mapped
// automatically (AUTO_MATCHED); everything else waits in NEEDS_REVIEW. No
// title is ever created or published without an administrator.
// Framework-agnostic: the Prisma client is injected.
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { importTitle } from "./metadata/import";
import { kindToTitleType, type MetadataProvider, type MetadataRef, type SearchResult } from "./metadata/types";
import {
  findMatch,
  normalizeTitle,
  parseMediaPath,
  rankCandidates,
  scoreCandidate,
  type MatchCandidate,
  type ParsedMedia,
} from "./media-parse";
import { uniqueSlug } from "./slug";

type Db = PrismaClient;

export type CatalogCandidate = MatchCandidate & { score: number };
export type MetadataCandidate = {
  provider: string;
  ref: MetadataRef;
  name: string;
  originalName: string | null;
  year: number | null;
  posterUrl: string | null;
  score: number;
};
export type StoredCandidates = { catalog: CatalogCandidate[]; metadata?: MetadataCandidate[]; searchedAt?: string };

const json = (v: unknown) => v as Prisma.InputJsonValue;

export function parsedOf(file: { parsed: unknown; path: string }): ParsedMedia {
  return (file.parsed as ParsedMedia | null) ?? parseMediaPath(file.path);
}

/** Groups files that describe the same work, e.g. all episodes of one series. */
export function groupKey(p: ParsedMedia): string {
  const kind = p.kind === "episode" ? "tv" : p.kind;
  return `${kind}|${normalizeTitle(p.title)}|${p.kind === "movie" && p.year ? p.year : ""}`;
}

/**
 * Titles a source's files may be matched to. GLOBAL sources see the whole
 * administrator catalog (drafts included) but never somebody's private title.
 * PRIVATE sources see published titles plus their owner's own private titles:
 * a user's drive must not touch drafts, and automatic matching never creates
 * titles.
 */
async function catalogPool(db: Db, scope: "GLOBAL" | "PRIVATE", ownerUserId: string | null) {
  return db.title.findMany({
    where:
      scope === "PRIVATE"
        ? { OR: [{ status: "PUBLISHED" }, ...(ownerUserId ? [{ status: "PRIVATE" as const, ownerUserId }] : [])] }
        : { ownerUserId: null },
    select: { id: true, name: true, originalName: true, year: true, type: true },
  });
}

/** Maps a file to a movie, or to the parsed season/episode of a series (created if missing). */
export async function mapToTitle(
  db: Db,
  fileId: string,
  title: { id: string; type: "MOVIE" | "SERIES" },
  parsed: ParsedMedia,
  status: "AUTO_MATCHED" | "CONFIRMED",
  score: number | null,
  /** false: only map to seasons / episodes that already exist (user drives must not add catalog rows). */
  create = true,
) {
  if (title.type === "MOVIE") {
    await db.mediaFile.update({
      where: { id: fileId },
      data: { titleId: title.id, episodeId: null, matchStatus: status, matchScore: score },
    });
    return;
  }
  if (parsed.kind !== "episode") throw new Error("该文件没有识别出季 / 集号，请在文件索引中手动选择具体剧集");
  if (!create) {
    const existing = await db.episode.findFirst({
      where: { number: parsed.episode, season: { titleId: title.id, number: parsed.season } },
      select: { id: true },
    });
    if (!existing) throw new Error("该剧集尚未收录，无法关联");
    await db.mediaFile.update({
      where: { id: fileId },
      data: { titleId: title.id, episodeId: existing.id, matchStatus: status, matchScore: score },
    });
    return;
  }
  const season = await db.season.upsert({
    where: { titleId_number: { titleId: title.id, number: parsed.season } },
    create: { titleId: title.id, number: parsed.season },
    update: {},
  });
  const episode = await db.episode.upsert({
    where: { seasonId_number: { seasonId: season.id, number: parsed.episode } },
    create: { seasonId: season.id, number: parsed.episode },
    update: {},
  });
  await db.mediaFile.update({
    where: { id: fileId },
    data: { titleId: title.id, episodeId: episode.id, matchStatus: status, matchScore: score },
  });
}

/**
 * Scores every unmapped, present file of a source against the catalog.
 * Returns the number of files mapped automatically.
 */
export async function autoMatchSource(db: Db, sourceId: string): Promise<number> {
  const source = await db.mediaSource.findUniqueOrThrow({
    where: { id: sourceId },
    select: { scope: true, ownerUserId: true },
  });
  const files = await db.mediaFile.findMany({
    // Includes files orphaned when their title or episode was deleted (status kept, mapping null).
    where: { sourceId, missing: false, titleId: null, matchStatus: { not: "IGNORED" } },
    orderBy: { path: "asc" },
  });
  if (files.length === 0) return 0;
  const pool = await catalogPool(db, source.scope, source.ownerUserId);
  const create = source.scope === "GLOBAL";
  let matched = 0;

  for (const file of files) {
    const parsed = parsedOf(file);
    const previous = (file.matchCandidates as StoredCandidates | null) ?? null;
    const catalog = parsed.kind === "unknown" ? [] : rankCandidates(parsed, pool);
    const best = findMatch(parsed, pool);
    const mapped =
      best &&
      (await mapToTitle(db, file.id, best, parsed, "AUTO_MATCHED", best.score, create).then(
        () => true,
        // A private file for an episode the catalog does not have: leave it for review.
        () => false,
      ));
    if (best && mapped) {
      await db.mediaFile.update({
        where: { id: file.id },
        data: { matchCandidates: json({ ...previous, catalog }) },
      });
      matched++;
    } else {
      await db.mediaFile.update({
        where: { id: file.id },
        data: {
          matchStatus: "NEEDS_REVIEW",
          matchScore: catalog[0]?.score ?? 0,
          matchCandidates: json({ ...previous, catalog }),
        },
      });
    }
  }
  return matched;
}

// ---------------------------------------------------------------- review actions

async function reviewFiles(db: Db, fileIds: string[]) {
  const files = await db.mediaFile.findMany({ where: { id: { in: fileIds } } });
  if (files.length === 0) throw new Error("没有可处理的文件");
  return files;
}

/** Administrator confirms that the files belong to an existing title. */
export async function confirmMatch(db: Db, fileIds: string[], titleId: string) {
  // Administrator path: a user's private title is not part of this catalog.
  const title = await db.title.findUniqueOrThrow({
    where: { id: titleId, ownerUserId: null },
    select: { id: true, type: true },
  });
  const files = await reviewFiles(db, fileIds);
  for (const f of files) {
    await mapToTitle(db, f.id, title, parsedOf(f), "CONFIRMED", f.matchScore);
  }
  return files.length;
}

/** Imports a metadata record as a DRAFT title (or reuses the linked one) and maps the files to it. */
export async function importAndMatch(
  db: Db,
  provider: MetadataProvider,
  ref: MetadataRef,
  fileIds: string[],
  opts: { images: boolean },
) {
  const { titleId, created } = await importTitle(db, provider, ref, { images: opts.images, seasons: true });
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId }, select: { type: true } });
  if (title.type !== kindToTitleType(ref.kind)) throw new Error("元数据类型与文件类型不一致");
  await confirmMatch(db, fileIds, titleId);
  return { titleId, created };
}

/** Creates an empty DRAFT title from the parsed filename and maps the files (no metadata provider). */
export async function createDraftAndMatch(db: Db, fileIds: string[]) {
  const files = await reviewFiles(db, fileIds);
  const parsed = parsedOf(files[0]);
  if (parsed.kind === "unknown" || !parsed.title) throw new Error("无法从文件名识别作品，请手动新建作品后再关联");
  const created = await db.title.create({
    data: {
      slug: await uniqueSlug(db, parsed.year ? `${parsed.title} ${parsed.year}` : parsed.title),
      type: parsed.kind === "movie" ? "MOVIE" : "SERIES",
      name: parsed.title,
      year: parsed.year ?? null,
      status: "DRAFT",
      metadataSource: "FILENAME",
      metadataRef: files[0].path,
    },
    select: { id: true },
  });
  await confirmMatch(db, fileIds, created.id);
  return created.id;
}

export async function ignoreFiles(db: Db, fileIds: string[]) {
  const res = await db.mediaFile.updateMany({
    where: { id: { in: fileIds }, titleId: null },
    data: { matchStatus: "IGNORED" },
  });
  return res.count;
}

export async function reopenFiles(db: Db, fileIds: string[]) {
  await db.mediaFile.updateMany({
    where: { id: { in: fileIds }, titleId: null },
    data: { matchStatus: "NEEDS_REVIEW" },
  });
}

/** Searches a metadata provider for the group's parsed title and stores scored candidates on the files. */
export async function findMetadataCandidates(
  db: Db,
  provider: MetadataProvider,
  fileIds: string[],
  query?: { query?: string; year?: number },
): Promise<MetadataCandidate[]> {
  const files = await reviewFiles(db, fileIds);
  const parsed = parsedOf(files[0]);
  const kind = parsed.kind === "episode" ? "tv" : parsed.kind === "movie" ? "movie" : "all";
  const q = query?.query?.trim() || parsed.title;
  const year = query?.year ?? (parsed.kind === "movie" ? parsed.year : undefined);
  let page = await provider.search({ query: q, kind, year });
  // A wrong year in the filename should not hide the right work.
  if (page.results.length === 0 && year) page = await provider.search({ query: q, kind });

  const asParsed: ParsedMedia =
    parsed.kind === "unknown" ? { kind: "movie", title: q, year, confidence: 0.5 } : { ...parsed, title: q };
  const scored = page.results.slice(0, 10).map((r: SearchResult) => {
    const type = kindToTitleType(r.ref.kind);
    const p: ParsedMedia =
      asParsed.kind === "movie" && type === "SERIES"
        ? { kind: "episode", title: q, season: 1, episode: 1, confidence: 0.5 }
        : asParsed;
    return {
      provider: provider.id,
      ref: r.ref,
      name: r.name,
      originalName: r.originalName,
      year: r.year,
      posterUrl: r.posterUrl,
      score: scoreCandidate(p, { name: r.name, originalName: r.originalName, year: r.year, type }),
    } satisfies MetadataCandidate;
  });
  scored.sort((a, b) => b.score - a.score);
  const metadata = scored.slice(0, 6);
  for (const f of files) {
    const prev = (f.matchCandidates as StoredCandidates | null) ?? { catalog: [] };
    await db.mediaFile.update({
      where: { id: f.id },
      data: { matchCandidates: json({ ...prev, metadata, searchedAt: new Date().toISOString() }) },
    });
  }
  return metadata;
}
