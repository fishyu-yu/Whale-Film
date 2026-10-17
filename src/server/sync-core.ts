// Media index synchronisation.
// Framework-agnostic (takes the Prisma client as a parameter) so the seed
// script, the cron route and integration tests can run it outside Next.js.
//
// - pages through provider.listFiles() and commits each page, storing the
//   cursor so a failed or interrupted job resumes where it stopped;
// - retries a failing page with backoff before giving up;
// - de-duplicates on (sourceId, fileKey);
// - after a complete pass, files not seen are marked missing (UNAVAILABLE).
//   Titles, episodes and file mappings are never deleted.
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { isExcluded } from "./cloud/folders-core";
import { autoMatchSource } from "./matching";
import { parseMediaPath } from "./media-parse";
import { isRetryable, ProviderError, type MediaProvider } from "./providers/types";
import { uniqueSlug } from "./slug";

export { autoMatchSource, uniqueSlug };

/** "2160p" → 2160 (the file-name parser already reports 4K / UHD as "2160p"). */
export function heightOf(resolution: string | undefined): number | null {
  const m = /^(\d{3,4})p$/i.exec(resolution ?? "");
  return m ? Number(m[1]) : null;
}

/** Cursor with sync folders: "<folder index>|<provider cursor>". Without folders it is the raw provider cursor. */
export function encodeCursor(rootIndex: number, cursor: string | undefined) {
  return cursor ? `${rootIndex}|${cursor}` : undefined;
}
export function decodeCursor(raw: string | null | undefined): { rootIndex: number; cursor: string | undefined } {
  const m = raw ? /^(\d+)\|([\s\S]*)$/.exec(raw) : null;
  return m ? { rootIndex: Number(m[1]), cursor: m[2] } : { rootIndex: 0, cursor: undefined };
}

export type SyncStats = { filesSeen: number; filesAdded: number; filesMissing: number; filesMatched: number };

export type SyncOptions = {
  pageSize?: number;
  /** Attempts per page before the job fails (and can be resumed). */
  maxPageAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type SyncLogEntry = { at: string; level: "info" | "warn" | "error"; message: string };

const MAX_LOG = 200;
/** A RUNNING job without a heartbeat for this long is considered interrupted. */
export const STALE_AFTER_MS = 10 * 60 * 1000;

export async function runSyncJob(
  db: PrismaClient,
  jobId: string,
  provider: MediaProvider,
  opts: SyncOptions = {},
): Promise<SyncStats> {
  const pageSize = opts.pageSize ?? 500;
  const maxAttempts = opts.maxPageAttempts ?? 3;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  const queued = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
  const resuming = !!queued.cursor && !!queued.scanStartedAt;
  const scanStartedAt = resuming ? queued.scanStartedAt! : new Date();
  const log: SyncLogEntry[] = Array.isArray(queued.log) ? (queued.log as SyncLogEntry[]) : [];
  const note = (level: SyncLogEntry["level"], message: string) => {
    log.push({ at: new Date().toISOString(), level, message });
    if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  };
  const stats: SyncStats = resuming
    ? { filesSeen: queued.filesSeen, filesAdded: queued.filesAdded, filesMissing: 0, filesMatched: 0 }
    : { filesSeen: 0, filesAdded: 0, filesMissing: 0, filesMatched: 0 };
  note("info", resuming ? `从断点继续（第 ${queued.attempts + 1} 次尝试）` : "开始同步");

  const job = await db.syncJob.update({
    where: { id: jobId },
    data: {
      status: "RUNNING",
      startedAt: queued.startedAt ?? new Date(),
      finishedAt: null,
      error: null,
      scanStartedAt,
      heartbeatAt: new Date(),
      attempts: { increment: 1 },
      log: log as Prisma.InputJsonValue,
    },
  });
  // Selected sync folders (none = the whole source root, as before).
  const roots = await db.cloudSyncRoot.findMany({
    where: { sourceId: job.sourceId, enabled: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const plan = roots.length ? roots : [null];
  const resumed = roots.length ? decodeCursor(job.cursor) : { rootIndex: 0, cursor: job.cursor ?? undefined };
  let rootIndex = Math.min(resumed.rootIndex, plan.length - 1);
  let cursor = resumed.cursor;
  const stored = () => (roots.length ? encodeCursor(rootIndex, cursor) : cursor);

  try {
    const caps = provider.getCapabilities();
    if (!caps.supported || !caps.listFiles) {
      throw new ProviderError(
        caps.note ?? "该提供方不支持列出文件",
        caps.authorizationRequired ? "AUTHORIZATION_REQUIRED" : "UNSUPPORTED",
      );
    }

    let pages = 0;
    for (; rootIndex < plan.length; rootIndex++) {
      const root = plan[rootIndex];
      do {
        let page;
        for (let attempt = 1; ; attempt++) {
          try {
            page = await provider.listFiles({
              path: root?.folderPath || undefined,
              recursive: root ? root.recursive : true,
              cursor,
              pageSize,
            });
            break;
          } catch (err) {
            if (!isRetryable(err) || attempt >= maxAttempts) throw err;
            note("warn", `第 ${pages + 1} 页读取失败，${attempt} 秒后重试：${(err as Error).message}`);
            await sleep(1000 * attempt);
          }
        }

        const now = new Date();
        const files = root ? page.files.filter((f) => !isExcluded(f.path, root.excludes)) : page.files;
        for (const f of files) {
          const parsed = parseMediaPath(f.path);
          const data = {
            name: f.name,
            path: f.path,
            size: f.size != null ? BigInt(f.size) : null,
            mimeType: f.mimeType ?? null,
            folderId: f.folderId ?? null,
            modifiedAt: f.modifiedAt ?? null,
            parsed: parsed as unknown as Prisma.InputJsonValue,
            resolutionHeight: heightOf(parsed.resolution),
            missing: false,
            lastSeenAt: now,
          };
          const existing = await db.mediaFile.findUnique({
            where: { sourceId_fileKey: { sourceId: job.sourceId, fileKey: f.key } },
            select: { id: true, missing: true },
          });
          if (existing) {
            if (existing.missing) note("info", `文件恢复可用：${f.path}`);
            await db.mediaFile.update({ where: { id: existing.id }, data });
          } else {
            await db.mediaFile.create({ data: { ...data, sourceId: job.sourceId, fileKey: f.key } });
            stats.filesAdded++;
          }
        }
        stats.filesSeen += files.length;
        pages++;
        cursor = page.nextCursor ?? undefined;
        // Checkpoint after every committed page.
        await db.syncJob.update({
          where: { id: jobId },
          data: {
            cursor: stored() ?? null,
            heartbeatAt: new Date(),
            filesSeen: stats.filesSeen,
            filesAdded: stats.filesAdded,
            log: log as Prisma.InputJsonValue,
          },
        });
      } while (cursor);
      if (root) await db.cloudSyncRoot.update({ where: { id: root.id }, data: { lastSyncedAt: new Date() } });
    }
    note("info", `列举完成：${pages} 页，${stats.filesSeen} 个文件，新增 ${stats.filesAdded}`);

    // Only a complete pass can prove a file is gone.
    const missing = await db.mediaFile.updateMany({
      where: { sourceId: job.sourceId, lastSeenAt: { lt: scanStartedAt }, missing: false },
      data: { missing: true },
    });
    stats.filesMissing = missing.count;
    if (missing.count) note("warn", `${missing.count} 个文件已不存在，标记为不可用（作品与关联保留）`);

    if (job.autoMatch) {
      stats.filesMatched = await autoMatchSource(db, job.sourceId);
      note("info", `自动匹配 ${stats.filesMatched} 个文件，其余进入人工审核`);
    }

    await db.syncJob.update({
      where: { id: jobId },
      data: {
        status: "SUCCEEDED",
        finishedAt: new Date(),
        cursor: null,
        heartbeatAt: new Date(),
        ...stats,
        log: log as Prisma.InputJsonValue,
      },
    });
    await db.mediaSource.update({
      where: { id: job.sourceId },
      data: { lastSyncedAt: new Date(), status: "CONNECTED", statusMessage: null },
    });
    return stats;
  } catch (err) {
    const message = (err as Error).message;
    note("error", `同步失败：${message}${cursor ? "（可从断点继续）" : ""}`);
    await db.syncJob.update({
      where: { id: jobId },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        error: message,
        cursor: stored() ?? null,
        ...stats,
        log: log as Prisma.InputJsonValue,
      },
    });
    if (err instanceof ProviderError && ["AUTH", "AUTHORIZATION_REQUIRED", "UNSUPPORTED"].includes(err.code)) {
      await db.mediaSource.update({
        where: { id: job.sourceId },
        data: {
          status: err.code === "AUTH" ? "ERROR" : err.code === "UNSUPPORTED" ? "UNSUPPORTED" : "AUTHORIZATION_REQUIRED",
          statusMessage: message,
        },
      });
    }
    throw err;
  } finally {
    await provider.disconnect();
  }
}

/** Marks RUNNING/QUEUED jobs whose process died as FAILED so they can be resumed. */
export async function failStaleJobs(db: PrismaClient, sourceId?: string, now = new Date()) {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  const res = await db.syncJob.updateMany({
    where: {
      ...(sourceId ? { sourceId } : {}),
      status: { in: ["RUNNING", "QUEUED"] },
      OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null, createdAt: { lt: cutoff } }],
    },
    data: { status: "FAILED", finishedAt: now, error: "任务中断（进程重启或超时），可从断点继续" },
  });
  return res.count;
}

/** Sources whose scheduled sync is due. */
export async function dueSources(db: PrismaClient, now = new Date()) {
  const sources = await db.mediaSource.findMany({
    where: {
      enabled: true,
      syncIntervalMin: { not: null, gt: 0 },
      status: { notIn: ["UNSUPPORTED", "AUTHORIZATION_REQUIRED", "DISCONNECTED"] },
      syncJobs: { none: { status: { in: ["QUEUED", "RUNNING"] } } },
    },
  });
  return sources.filter(
    (s) => !s.lastSyncedAt || s.lastSyncedAt.getTime() + s.syncIntervalMin! * 60_000 <= now.getTime(),
  );
}
