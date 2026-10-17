import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { getOwnMedia } from "@/server/cloud/media-review";

export async function GET(request: Request, ctx: RouteContext<"/api/v1/cloud/media/[id]">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ media: await getOwnMedia(db, actor, id) }));
}
