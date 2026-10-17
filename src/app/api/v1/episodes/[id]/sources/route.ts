import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { resolveSources, toPublicSource } from "@/server/cloud/source-resolver";

// Playback sources the caller may use for an episode.
export async function GET(request: Request, ctx: RouteContext<"/api/v1/episodes/[id]/sources">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const episode = await db.episode.findUnique({ where: { id }, select: { season: { select: { titleId: true } } } });
    if (!episode) return json({ error: "MEDIA_NOT_FOUND", message: "剧集不存在。" }, 404);
    const r = await resolveSources(db, { userId: actor.id, titleId: episode.season.titleId, episodeId: id });
    if (!r.title) return json({ error: "MEDIA_NOT_FOUND", message: "作品不存在。" }, 404);
    return json({ sources: r.sources.map(toPublicSource), rightsRestricted: r.title.rightsRestricted });
  });
}
