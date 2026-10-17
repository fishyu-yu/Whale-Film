import { after } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { json, run } from "@/server/cloud/api";
import { enqueueSync, runQueuedSync } from "@/server/cloud/sync-queue";

// Queues a sync and runs it after the response. Poll GET /api/v1/cloud/sync-jobs/<id>.
export async function POST(request: Request, ctx: RouteContext<"/api/v1/cloud/connections/[id]/sync">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const job = await enqueueSync(db, actor, id);
    await audit(actor.id, "cloud.sync.start", "MediaSource", id, { jobId: job.id });
    after(() => runQueuedSync(db, job.id));
    return json({ job }, 202);
  });
}
