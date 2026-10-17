// Queues and runs a sync for a connection the actor manages. Framework-agnostic.
// The caller runs `runQueuedSync` after the response (Next.js `after()`), so a
// directory scan never blocks a page or API request.
import type { PrismaClient } from "@/generated/prisma/client";
import { type Actor } from "./access";
import { loadManageable } from "./connections";
import { CloudError } from "./errors";
import { providerForSource } from "./provider-factory";
import { failStaleJobs, runSyncJob } from "../sync-core";

type Db = PrismaClient;

export type SyncJobView = {
  id: string;
  sourceId: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED";
  trigger: string;
  filesSeen: number;
  filesAdded: number;
  filesMissing: number;
  filesMatched: number;
  error: string | null;
  resumable: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

type JobRow = {
  id: string;
  sourceId: string;
  status: SyncJobView["status"];
  trigger: string;
  filesSeen: number;
  filesAdded: number;
  filesMissing: number;
  filesMatched: number;
  error: string | null;
  cursor: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

export const toSyncJobView = (j: JobRow): SyncJobView => ({
  id: j.id,
  sourceId: j.sourceId,
  status: j.status,
  trigger: j.trigger,
  filesSeen: j.filesSeen,
  filesAdded: j.filesAdded,
  filesMissing: j.filesMissing,
  filesMatched: j.filesMatched,
  error: j.error,
  resumable: j.status === "FAILED" && !!j.cursor,
  createdAt: j.createdAt.toISOString(),
  startedAt: j.startedAt?.toISOString() ?? null,
  finishedAt: j.finishedAt?.toISOString() ?? null,
});

/** Creates a QUEUED job. Refuses while another job of the same connection is queued or running. */
export async function enqueueSync(db: Db, actor: Actor, sourceId: string, opts: { autoMatch?: boolean } = {}) {
  await loadManageable(db, actor, sourceId);
  await failStaleJobs(db, sourceId);
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  if (!source.enabled || ["DISCONNECTED", "UNSUPPORTED", "AUTHORIZATION_REQUIRED"].includes(source.status)) {
    throw new CloudError("CONFLICT", "该连接当前不可用，无法同步。");
  }
  const active = await db.syncJob.findFirst({
    where: { sourceId, status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (active) throw new CloudError("CONFLICT", "已有同步任务在进行。");
  const job = await db.syncJob.create({
    data: { sourceId, triggeredById: actor.id, autoMatch: opts.autoMatch ?? true },
  });
  return toSyncJobView(job);
}

/** Runs a queued job to completion. Failures are recorded on the job, never thrown to the request. */
export async function runQueuedSync(db: Db, jobId: string): Promise<void> {
  const job = await db.syncJob.findUnique({ where: { id: jobId }, include: { source: true } });
  // A job cancelled while waiting must not start.
  if (!job || job.status !== "QUEUED") return;
  try {
    await runSyncJob(db, jobId, providerForSource(job.source));
  } catch {
    // runSyncJob already stored the failure and the resume cursor.
  }
}

/** Status of one job of a connection the actor manages. */
export async function getSyncJob(db: Db, actor: Actor, jobId: string): Promise<SyncJobView> {
  const job = await db.syncJob.findUnique({ where: { id: jobId } });
  if (!job) throw new CloudError("NOT_FOUND", "同步任务不存在。");
  // Same ownership rule as the connection itself; someone else's job is "not found".
  await loadManageable(db, actor, job.sourceId).catch((e: unknown) => {
    if (e instanceof CloudError && e.code === "FORBIDDEN") throw e;
    throw new CloudError("NOT_FOUND", "同步任务不存在。");
  });
  return toSyncJobView(job);
}

export async function listSyncJobs(db: Db, actor: Actor, sourceId: string, take = 10): Promise<SyncJobView[]> {
  await loadManageable(db, actor, sourceId);
  const rows = await db.syncJob.findMany({ where: { sourceId }, orderBy: { createdAt: "desc" }, take });
  return rows.map(toSyncJobView);
}

/** Re-queues a failed job so it continues from its stored cursor. */
export async function resumeSyncJob(db: Db, actor: Actor, jobId: string): Promise<SyncJobView> {
  const job = await getSyncJob(db, actor, jobId);
  if (!job.resumable) throw new CloudError("CONFLICT", "该任务无法从断点继续。");
  const active = await db.syncJob.findFirst({
    where: { sourceId: job.sourceId, status: { in: ["QUEUED", "RUNNING"] } },
    select: { id: true },
  });
  if (active) throw new CloudError("CONFLICT", "已有同步任务在进行。");
  const updated = await db.syncJob.update({ where: { id: jobId }, data: { status: "QUEUED" } });
  return toSyncJobView(updated);
}

/** Cancels a job that has not started. A running scan finishes its current page and is not interruptible. */
export async function cancelSyncJob(db: Db, actor: Actor, jobId: string): Promise<SyncJobView> {
  await getSyncJob(db, actor, jobId);
  await db.syncJob.updateMany({
    where: { id: jobId, status: "QUEUED" },
    data: { status: "FAILED", finishedAt: new Date(), error: "已取消", cursor: null },
  });
  const job = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
  if (job.status === "RUNNING") throw new CloudError("CONFLICT", "任务已在运行，无法取消。");
  return toSyncJobView(job);
}
