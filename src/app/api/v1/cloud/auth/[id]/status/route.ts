import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { getAuthStatus } from "@/server/cloud/auth-session";

// Poll while the QR dialog is open. Only the user who started the session can read it.
export async function GET(request: Request, ctx: RouteContext<"/api/v1/cloud/auth/[id]/status">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ session: await getAuthStatus(db, actor, id) }));
}
