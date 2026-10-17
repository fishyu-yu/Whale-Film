import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { getConnection, loadManageable } from "@/server/cloud/connections";
import { probeable } from "@/server/cloud/health";
import { checkOneSource } from "@/server/cloud/health-runner";

const MIN_GAP_MS = 30_000;

// Runs a health probe now for a connection the caller manages (owner for PRIVATE,
// administrators for GLOBAL). Repeated calls within 30 s return the stored result.
export async function POST(request: Request, ctx: RouteContext<"/api/v1/cloud/connections/[id]/health">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const source = await loadManageable(db, actor, id);
    const row = await db.mediaSource.findUniqueOrThrow({
      where: { id },
      select: { healthCheckedAt: true, enabled: true },
    });
    const recent = row.healthCheckedAt && Date.now() - row.healthCheckedAt.getTime() < MIN_GAP_MS;
    if (row.enabled && probeable(source.provider) && !recent) await checkOneSource(id);
    return json({ connection: await getConnection(db, actor, id) });
  });
}
