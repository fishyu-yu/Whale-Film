import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { browseFolders } from "@/server/cloud/folders";

// Sub-folders of ?parent= (default root), optionally filtered by ?q=.
export async function GET(request: Request, ctx: RouteContext<"/api/v1/cloud/connections/[id]/folders">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const sp = new URL(request.url).searchParams;
    const folders = await browseFolders(db, actor, id, {
      parentPath: sp.get("parent") ?? "",
      query: sp.get("q") ?? undefined,
    });
    return json({ folders });
  });
}
