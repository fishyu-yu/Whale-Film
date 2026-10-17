import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { getEntitlement, refreshEntitlement } from "@/server/cloud/entitlements";

type Ctx = RouteContext<"/api/v1/cloud/connections/[id]/entitlements">;

// Membership and quota of this account as last read from the provider's official API.
// Providers without one report UNSUPPORTED ("无法验证"); nothing is guessed.
export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ entitlement: await getEntitlement(db, actor, id) }));
}

export async function POST(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ entitlement: await refreshEntitlement(db, actor, id) }));
}
