import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { addSyncRoot, listSyncRoots } from "@/server/cloud/folders";

const add = z
  .object({
    folderPath: z.string().max(1024),
    recursive: z.boolean().optional(),
    excludes: z.array(z.string().max(200)).max(50).optional(),
  })
  .strict();

type Ctx = RouteContext<"/api/v1/cloud/connections/[id]/sync-roots">;

export async function GET(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => json({ syncRoots: await listSyncRoots(db, actor, id) }));
}

export async function POST(request: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const input = await body(request, add);
    return json({ syncRoot: await addSyncRoot(db, actor, id, input) }, 201);
  });
}
