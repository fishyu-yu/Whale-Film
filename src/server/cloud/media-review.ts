// A user's own indexed files and their match review. Framework-agnostic.
//
// Every query is limited to files of the actor's own PRIVATE sources by the
// database filter, so a file id from somebody else is simply not found.
// Users can link a file to an already published title (for series, to an
// already existing episode) or to one of their own private titles (see
// ./private-titles.ts). They never create or change published titles, and a
// private match never changes the global catalog.
import type { MatchStatus, Prisma, PrismaClient } from "@/generated/prisma/client";
import { buildTitleWhere } from "../catalog-filters";
import { mapToTitle, parsedOf, type StoredCandidates } from "../matching";
import { rankCandidates, similarity, type ParsedMedia } from "../media-parse";
import { matchableTitleWhere } from "../title-access";
import { type Actor } from "./access";
import { CloudError } from "./errors";

type Db = PrismaClient;

const ownFiles = (actor: Actor): Prisma.MediaFileWhereInput => ({
  source: { scope: "PRIVATE", ownerUserId: actor.id },
});

export type OwnMediaView = {
  id: string;
  sourceId: string;
  sourceName: string;
  name: string;
  path: string;
  sizeBytes: number | null;
  resolutionHeight: number | null;
  available: boolean;
  matchStatus: MatchStatus;
  matchScore: number | null;
  parsed: {
    kind: ParsedMedia["kind"];
    title: string;
    year: number | null;
    season: number | null;
    episode: number | null;
  };
  matched: {
    titleId: string;
    slug: string;
    name: string;
    year: number | null;
    posterUrl: string | null;
    episode: { id: string; season: number; number: number } | null;
  } | null;
  candidates: TitleCandidate[];
};

export type TitleCandidate = {
  titleId: string;
  slug: string;
  name: string;
  originalName: string | null;
  year: number | null;
  type: "MOVIE" | "SERIES";
  posterUrl: string | null;
  score: number;
};

const fileInclude = {
  source: { select: { name: true } },
  title: { select: { id: true, slug: true, name: true, year: true, posterUrl: true } },
  episode: { select: { id: true, number: true, season: { select: { number: true } } } },
} satisfies Prisma.MediaFileInclude;

type FileRow = Prisma.MediaFileGetPayload<{ include: typeof fileInclude }>;

async function candidatesFor(db: Db, actor: Actor, row: FileRow): Promise<TitleCandidate[]> {
  const stored = ((row.matchCandidates as StoredCandidates | null)?.catalog ?? []).slice(0, 5);
  if (stored.length === 0) return [];
  // Only published titles and the actor's own private titles may be offered, whatever an older scan stored.
  const titles = await db.title.findMany({
    where: { AND: [{ id: { in: stored.map((c) => c.id) } }, matchableTitleWhere(actor.id)] },
    select: { id: true, slug: true, name: true, originalName: true, year: true, type: true, posterUrl: true },
  });
  const byId = new Map(titles.map((t) => [t.id, t]));
  return stored.flatMap((c) => {
    const t = byId.get(c.id);
    return t
      ? [
          {
            titleId: t.id,
            slug: t.slug,
            name: t.name,
            originalName: t.originalName,
            year: t.year,
            type: t.type,
            posterUrl: t.posterUrl,
            score: c.score,
          },
        ]
      : [];
  });
}

async function toView(db: Db, actor: Actor, row: FileRow): Promise<OwnMediaView> {
  const parsed = parsedOf(row);
  return {
    id: row.id,
    sourceId: row.sourceId,
    sourceName: row.source.name,
    name: row.name,
    path: row.path,
    sizeBytes: row.size != null ? Number(row.size) : null,
    resolutionHeight: row.resolutionHeight,
    available: !row.missing,
    matchStatus: row.matchStatus,
    matchScore: row.matchScore,
    parsed: {
      kind: parsed.kind,
      title: parsed.title,
      year: parsed.year ?? null,
      season: parsed.kind === "episode" ? parsed.season : null,
      episode: parsed.kind === "episode" ? parsed.episode : null,
    },
    matched: row.title
      ? {
          titleId: row.title.id,
          slug: row.title.slug,
          name: row.title.name,
          year: row.title.year,
          posterUrl: row.title.posterUrl,
          episode: row.episode
            ? { id: row.episode.id, season: row.episode.season.number, number: row.episode.number }
            : null,
        }
      : null,
    candidates:
      row.matchStatus === "NEEDS_REVIEW" || row.matchStatus === "UNMATCHED" ? await candidatesFor(db, actor, row) : [],
  };
}

export async function listOwnMedia(
  db: Db,
  actor: Actor,
  opts: { sourceId?: string; status?: MatchStatus; take?: number; skip?: number } = {},
): Promise<{ items: OwnMediaView[]; total: number }> {
  const where: Prisma.MediaFileWhereInput = {
    AND: [
      ownFiles(actor),
      opts.sourceId ? { sourceId: opts.sourceId } : {},
      opts.status ? { matchStatus: opts.status } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    db.mediaFile.findMany({
      where,
      include: fileInclude,
      orderBy: [{ path: "asc" }, { id: "asc" }],
      take: Math.min(opts.take ?? 50, 200),
      skip: opts.skip ?? 0,
    }),
    db.mediaFile.count({ where }),
  ]);
  return { items: await Promise.all(rows.map((r) => toView(db, actor, r))), total };
}

async function ownFile(db: Db, actor: Actor, id: string): Promise<FileRow> {
  const row = await db.mediaFile.findFirst({ where: { id, ...ownFiles(actor) }, include: fileInclude });
  if (!row) throw new CloudError("NOT_FOUND", "文件不存在。");
  return row;
}

export async function getOwnMedia(db: Db, actor: Actor, id: string): Promise<OwnMediaView> {
  return toView(db, actor, await ownFile(db, actor, id));
}

/** Searches published titles and the actor's own private titles for a file, by the file's parsed name or a typed query. */
export async function searchTitleCandidates(
  db: Db,
  actor: Actor,
  fileId: string,
  query?: string,
): Promise<TitleCandidate[]> {
  const row = await ownFile(db, actor, fileId);
  const parsed = parsedOf(row);
  const q = (query ?? "").trim().slice(0, 100) || parsed.title;
  if (!q) return [];
  const pool = await db.title.findMany({
    where: buildTitleWhere({ q }, actor.id),
    select: { id: true, slug: true, name: true, originalName: true, year: true, type: true, posterUrl: true },
    take: 100,
  });
  const as: ParsedMedia =
    parsed.kind === "unknown"
      ? { kind: "movie", title: q, confidence: 0.5 }
      : { ...parsed, title: query?.trim() ? q : parsed.title };
  const ranked = rankCandidates(as, pool, 10);
  // A typed query can name either kind; fall back to plain name similarity when the type differs.
  const byId = new Map(ranked.map((r) => [r.id, r]));
  for (const t of pool) {
    if (!byId.has(t.id)) {
      const score = Math.max(similarity(q, t.name), t.originalName ? similarity(q, t.originalName) : 0) * 0.7;
      if (score > 0.3) byId.set(t.id, { ...t, score });
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map((t) => ({
      titleId: t.id,
      slug: t.slug,
      name: t.name,
      originalName: t.originalName,
      year: t.year,
      type: t.type,
      posterUrl: t.posterUrl,
      score: Math.round(t.score * 1000) / 1000,
    }));
}

/**
 * Links the actor's files to a published title. For series either an
 * existing episode is named, or the file name must carry season / episode
 * numbers that match an existing episode.
 */
export async function confirmOwnMatch(
  db: Db,
  actor: Actor,
  input: { fileIds: string[]; titleId: string; episodeId?: string | null },
): Promise<number> {
  const ids = [...new Set(input.fileIds)].slice(0, 200);
  if (ids.length === 0) throw new CloudError("BAD_REQUEST", "请选择文件。");
  const files = await db.mediaFile.findMany({ where: { id: { in: ids }, ...ownFiles(actor) } });
  // Any id that is not the actor's own makes the whole request fail: no partial leaks of what exists.
  if (files.length !== ids.length) throw new CloudError("NOT_FOUND", "文件不存在。");

  const title = await db.title.findFirst({
    where: { AND: [{ id: input.titleId }, matchableTitleWhere(actor.id)] },
    select: { id: true, type: true, status: true },
  });
  if (!title) throw new CloudError("NOT_FOUND", "作品不存在或未发布。");

  if (title.type === "SERIES" && input.episodeId) {
    if (files.length !== 1) throw new CloudError("BAD_REQUEST", "指定剧集时一次只能关联一个文件。");
    const episode = await db.episode.findFirst({
      where: { id: input.episodeId, season: { titleId: title.id } },
      select: { id: true },
    });
    if (!episode) throw new CloudError("NOT_FOUND", "剧集不存在。");
    await db.mediaFile.update({
      where: { id: files[0].id },
      data: { titleId: title.id, episodeId: episode.id, matchStatus: "CONFIRMED" },
    });
    return 1;
  }
  if (title.type === "MOVIE" && input.episodeId) throw new CloudError("BAD_REQUEST", "电影没有剧集。");

  for (const f of files) {
    try {
      // Published titles only accept existing episodes; the user's own private series may grow new ones.
      await mapToTitle(db, f.id, title, parsedOf(f), "CONFIRMED", f.matchScore, title.status === "PRIVATE");
    } catch (e) {
      throw new CloudError("BAD_REQUEST", (e as Error).message);
    }
  }
  return files.length;
}

/** Clears a link (manual correction) and puts the file back in the review queue. */
export async function unmatchOwn(db: Db, actor: Actor, fileId: string) {
  await ownFile(db, actor, fileId);
  await db.mediaFile.update({
    where: { id: fileId },
    data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW" },
  });
}

export async function ignoreOwn(db: Db, actor: Actor, fileId: string) {
  const file = await ownFile(db, actor, fileId);
  if (file.titleId) throw new CloudError("CONFLICT", "已关联的文件请先取消关联。");
  await db.mediaFile.update({ where: { id: fileId }, data: { matchStatus: "IGNORED" } });
}
