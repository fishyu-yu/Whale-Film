import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { resolveSources, toPublicSource } from "@/server/cloud/source-resolver";

// Playback sources the caller may use for a title (movie), already filtered to their own drives
// and shared global sources. Series: use /api/v1/episodes/<id>/sources.
export async function GET(request: Request, ctx: RouteContext<"/api/v1/titles/[id]/sources">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const r = await resolveSources(db, { userId: actor.id, titleId: id });
    if (!r.title) return json({ error: "MEDIA_NOT_FOUND", message: "作品不存在。" }, 404);
    return json({ sources: r.sources.map(toPublicSource), rightsRestricted: r.title.rightsRestricted });
  });
}
