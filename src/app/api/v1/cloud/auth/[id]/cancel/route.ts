import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { cancelAuth } from "@/server/cloud/auth-session";

export async function POST(request: Request, ctx: RouteContext<"/api/v1/cloud/auth/[id]/cancel">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ session: await cancelAuth(db, actor, id) }));
}
