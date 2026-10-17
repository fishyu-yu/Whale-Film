import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { removeSyncRoot, updateSyncRoot } from "@/server/cloud/folders";

const patch = z
  .object({
    recursive: z.boolean(),
    enabled: z.boolean(),
    excludes: z.array(z.string().max(200)).max(50),
  })
  .partial()
  .strict();

type Ctx = RouteContext<"/api/v1/cloud/connections/[id]/sync-roots/[rootId]">;

export async function PATCH(request: Request, ctx: Ctx) {
  const { id, rootId } = await ctx.params;
  return run(request, async (actor) => {
    const data = await body(request, patch);
    return json({ syncRoot: await updateSyncRoot(db, actor, id, rootId, data) });
  });
}

export async function DELETE(request: Request, ctx: Ctx) {
  const { id, rootId } = await ctx.params;
  return run(request, async (actor) => {
    await removeSyncRoot(db, actor, id, rootId);
    return json({ ok: true });
  });
}
