import { timingSafeEqual } from "node:crypto";
import { NextResponse, after } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { autoImportSource } from "@/server/metadata/auto";
import { providerFor } from "@/server/sources";
import { getTvboxSettings, runAutoPublishNow } from "@/server/tvbox/service";
import { dueConfigs, refreshConfig } from "@/server/tvbox/service-core";
import { dueSources, failStaleJobs, runSyncJob } from "@/server/sync-core";

// Scheduled media sync. Call from any external scheduler (system cron,
// Kubernetes CronJob, a CI schedule), e.g. every 10 minutes:
//   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/sync
// Each source syncs when its "syncIntervalMin" has elapsed; TVBox configs refresh when their interval
// (per config or the global TVBox setting) has elapsed. No extra service.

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
  const tvboxDue = await dueConfigs(db, await getTvboxSettings());
  const jobs: { id: string; sourceId: string }[] = [];
  for (const s of sources) {
    jobs.push(await db.syncJob.create({ data: { sourceId: s.id, trigger: "schedule", autoMatch: true } }));
  }

  after(async () => {
    // TVBox configs: a failed refresh keeps the last good version (see refreshConfig).
    for (const c of tvboxDue) {
      await refreshConfig(db, c.id).catch((err) => logger.warn({ err, configId: c.id }, "tvbox config refresh failed"));
    }
    // Auto-publish configs crawl on every cron call (bounded per run; finished runs are cheap: known titles are skipped).
    for (const c of await db.tvboxConfig.findMany({
      where: { enabled: true, autoPublish: true, scope: "GLOBAL" },
      select: { id: true },
    })) {
      await runAutoPublishNow(c.id).catch((err) => logger.warn({ err, configId: c.id }, "tvbox auto-publish failed"));
    }
    for (const job of jobs) {
      const source = sources.find((s) => s.id === job.sourceId)!;
      try {
        await runSyncJob(db, job.id, providerFor(source), { autoImport: autoImportSource });
      } catch (err) {
        logger.warn({ err, jobId: job.id }, "scheduled sync failed");
      }
    }
  });

  return NextResponse.json(
    {
      staleJobsFailed: stale,
      tvboxConfigsDue: tvboxDue.length,
      started: jobs.map((j) => ({ jobId: j.id, sourceId: j.sourceId })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
