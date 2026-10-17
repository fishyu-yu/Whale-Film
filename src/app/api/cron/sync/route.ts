import { timingSafeEqual } from "node:crypto";
import { NextResponse, after } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { runScheduledHealthChecks } from "@/server/cloud/health-runner";
import { providerFor } from "@/server/sources";
import { dueSources, failStaleJobs, runSyncJob } from "@/server/sync-core";

// Scheduled media sync. Call from any external scheduler (system cron,
// Kubernetes CronJob, a CI schedule), e.g. every 10 minutes:
//   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/sync
// Each source syncs when its "syncIntervalMin" has elapsed. No extra service.
// The same call also runs the source health probe for sources not checked within
// HEALTH_CHECK_INTERVAL_MIN (default 30) minutes, at most HEALTH_CHECK_BATCH (20)
// per call; a source that cannot be reached is recorded, never retried in a loop.

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(request: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "cron_disabled" }, { status: 503 });
  if (!authorised(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const stale = await failStaleJobs(db);
  const sources = await dueSources(db);
  const jobs: { id: string; sourceId: string }[] = [];
  for (const s of sources) {
    jobs.push(await db.syncJob.create({ data: { sourceId: s.id, trigger: "schedule", autoMatch: true } }));
  }

  after(async () => {
    for (const job of jobs) {
      const source = sources.find((s) => s.id === job.sourceId)!;
      try {
        await runSyncJob(db, job.id, providerFor(source));
      } catch (err) {
        logger.warn({ err, jobId: job.id }, "scheduled sync failed");
      }
    }
    try {
      const health = await runScheduledHealthChecks();
      if (health.checked) logger.info(health, "scheduled health checks done");
    } catch (err) {
      logger.warn({ err }, "scheduled health checks failed");
    }
  });

  return NextResponse.json(
    { staleJobsFailed: stale, started: jobs.map((j) => ({ jobId: j.id, sourceId: j.sourceId })) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
