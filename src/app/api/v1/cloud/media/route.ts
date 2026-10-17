import { z } from "zod";
import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { listOwnMedia } from "@/server/cloud/media-review";

const query = z.object({
  sourceId: z.string().min(1).max(60).optional(),
  status: z.enum(["UNMATCHED", "AUTO_MATCHED", "NEEDS_REVIEW", "CONFIRMED", "IGNORED"]).optional(),
  take: z.coerce.number().int().min(1).max(200).optional(),
  skip: z.coerce.number().int().min(0).max(100000).optional(),
});

// The caller's own indexed files and their match state. Never includes anybody else's files.
export async function GET(request: Request) {
  return run(request, async (actor) => {
    const sp = Object.fromEntries(new URL(request.url).searchParams);
    return json(await listOwnMedia(db, actor, query.parse(sp)));
  });
}
