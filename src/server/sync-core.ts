// Media index synchronisation and automatic matching.
// Framework-agnostic (takes the Prisma client as a parameter) so the seed
// script and integration tests can run it outside Next.js.
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { findMatch, parseMediaPath, slugify, type MatchCandidate, type ParsedMedia } from "./media-parse";
import type { MediaProvider } from "./providers/types";

export type SyncStats = { filesSeen: number; filesAdded: number; filesMissing: number; filesMatched: number };

export async function runSyncJob(db: PrismaClient, jobId: string, provider: MediaProvider): Promise<SyncStats> {
  const job = await db.syncJob.update({
    where: { id: jobId },
    data: { status: "RUNNING", startedAt: new Date() },
  });
  const stats: SyncStats = { filesSeen: 0, filesAdded: 0, filesMissing: 0, filesMatched: 0 };

  try {
    const files = await provider.listFiles({ recursive: true });
    const now = new Date();
    stats.filesSeen = files.length;

    for (const f of files) {
      const parsed = parseMediaPath(f.path);
      const existing = await db.mediaFile.findUnique({
        where: { sourceId_fileKey: { sourceId: job.sourceId, fileKey: f.key } },
        select: { id: true },
      });
      const data = {
        name: f.name,
        path: f.path,
        size: f.size != null ? BigInt(f.size) : null,
        mimeType: f.mimeType ?? null,
        parsed: parsed as unknown as Prisma.InputJsonValue,
        missing: false,
        lastSeenAt: now,
      };
      if (existing) {
        await db.mediaFile.update({ where: { id: existing.id }, data });
      } else {
        await db.mediaFile.create({ data: { ...data, sourceId: job.sourceId, fileKey: f.key } });
        stats.filesAdded++;
      }
    }

    const missing = await db.mediaFile.updateMany({
      where: { sourceId: job.sourceId, lastSeenAt: { lt: now }, missing: false },
      data: { missing: true },
    });
    stats.filesMissing = missing.count;

    if (job.autoMatch) stats.filesMatched = await autoMatchSource(db, job.sourceId);

    await db.syncJob.update({
      where: { id: jobId },
      data: { status: "SUCCEEDED", finishedAt: new Date(), ...stats },
    });
    await db.mediaSource.update({ where: { id: job.sourceId }, data: { lastSyncedAt: new Date() } });
    return stats;
  } catch (err) {
    await db.syncJob.update({
      where: { id: jobId },
      data: { status: "FAILED", finishedAt: new Date(), error: (err as Error).message, ...stats },
    });
    throw err;
  } finally {
    await provider.disconnect();
  }
}

/**
 * Maps every unmapped, present file of a source to a catalog item.
 * Unknown titles are created as DRAFT so nothing is published automatically.
 * Returns the number of files that were mapped.
 */
export async function autoMatchSource(db: PrismaClient, sourceId: string): Promise<number> {
  const files = await db.mediaFile.findMany({
    where: { sourceId, missing: false, titleId: null, episodeId: null },
    orderBy: { path: "asc" },
  });
  if (files.length === 0) return 0;

  const titles = await db.title.findMany({
    select: { id: true, name: true, originalName: true, year: true, type: true },
  });
  const candidates: MatchCandidate[] = [...titles];
  let matched = 0;

  for (const file of files) {
    const parsed = (file.parsed as ParsedMedia | null) ?? parseMediaPath(file.path);
    if (parsed.kind === "unknown") continue;

    let title = findMatch(parsed, candidates);
    if (!title) {
      const created = await db.title.create({
        data: {
          slug: await uniqueSlug(db, parsed.year ? `${parsed.title} ${parsed.year}` : parsed.title),
          type: parsed.kind === "movie" ? "MOVIE" : "SERIES",
          name: parsed.title,
          year: parsed.year ?? null,
          status: "DRAFT",
          metadataSource: "FILENAME",
          metadataRef: file.path,
        },
        select: { id: true, name: true, originalName: true, year: true, type: true },
      });
      candidates.push(created);
      title = created;
    }

    if (parsed.kind === "movie") {
      await db.mediaFile.update({ where: { id: file.id }, data: { titleId: title.id } });
    } else {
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
      await db.mediaFile.update({ where: { id: file.id }, data: { titleId: title.id, episodeId: episode.id } });
    }
    matched++;
  }
  return matched;
}

export async function uniqueSlug(db: PrismaClient, base: string): Promise<string> {
  const root = slugify(base);
  let slug = root;
  for (let i = 2; await db.title.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${root}-${i}`;
  return slug;
}
