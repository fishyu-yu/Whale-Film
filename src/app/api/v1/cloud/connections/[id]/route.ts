import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { body, json, run } from "@/server/cloud/api";
import { disconnectConnection, getConnection, updateConnection } from "@/server/cloud/connections";

const patch = z
  .object({
    name: z.string().min(1).max(80),
    enabled: z.boolean(),
    syncIntervalMin: z
      .number()
      .int()
      .min(5)
      .max(7 * 24 * 60)
      .nullable(),
    sharedPlayback: z.boolean(),
    priority: z.number().int().min(-1000).max(1000),
  })
  .partial()
  .strict();

type Ctx = RouteContext<"/api/v1/cloud/connections/[id]">;

export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ connection: await getConnection(db, actor, id) }));
}

export async function PATCH(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const data = await body(request, patch);
    const connection = await updateConnection(db, actor, id, data);
    await audit(actor.id, "cloud.connection.update", "MediaSource", id, { fields: Object.keys(data) });
    return json({ connection });
  });
}

// Disconnect: revokes playback sessions, deletes the credential and file index.
export async function DELETE(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const result = await disconnectConnection(db, actor, id);
    await audit(actor.id, "cloud.connection.disconnect", "MediaSource", id, result);
    return json({ ok: true, ...result });
  });
}
