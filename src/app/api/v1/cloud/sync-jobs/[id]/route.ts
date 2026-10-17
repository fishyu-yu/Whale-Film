import { after } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { cancelSyncJob, getSyncJob, resumeSyncJob, runQueuedSync } from "@/server/cloud/sync-queue";

type Ctx = RouteContext<"/api/v1/cloud/sync-jobs/[id]">;

export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ job: await getSyncJob(db, actor, id) }));
}

const action = z.object({ action: z.enum(["resume", "cancel"]) }).strict();

// resume: continue a failed job from its checkpoint. cancel: stop a job that has not started.
export async function POST(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const { action: what } = await body(request, action);
    if (what === "cancel") return json({ job: await cancelSyncJob(db, actor, id) });
    const job = await resumeSyncJob(db, actor, id);
    after(() => runQueuedSync(db, job.id));
    return json({ job }, 202);
  });
}
