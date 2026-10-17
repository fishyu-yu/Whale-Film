import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { json, run } from "@/server/cloud/api";
import { deleteOwnPrivateTitle } from "@/server/cloud/private-titles";

// Deletes one of the caller's private titles; its files return to the review queue.
export async function DELETE(request: Request, ctx: RouteContext<"/api/v1/cloud/private-titles/[id]">) {
  return run(request, async (actor) => {
    const { id } = await ctx.params;
    await deleteOwnPrivateTitle(db, actor, id);
    await audit(actor.id, "cloud.title.private.delete", "Title", id);
    return json({ ok: true });
  });
}
