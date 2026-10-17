import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { getConnection } from "@/server/cloud/connections";
import { listSyncJobs } from "@/server/cloud/sync-queue";

// Stored connection state plus the latest sync job. Does not call the provider.
export async function GET(request: Request, ctx: RouteContext<"/api/v1/cloud/connections/[id]/status">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const [connection, jobs] = await Promise.all([getConnection(db, actor, id), listSyncJobs(db, actor, id, 1)]);
    return json({ connection, latestJob: jobs[0] ?? null });
  });
}
