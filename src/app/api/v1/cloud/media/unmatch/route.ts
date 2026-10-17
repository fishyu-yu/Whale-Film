import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { ignoreOwn, unmatchOwn } from "@/server/cloud/media-review";

const input = z.object({ fileId: z.string().min(1).max(60), action: z.enum(["unmatch", "ignore"]) }).strict();

// Manual correction: drop a link (back to review) or ignore an unmatched file.
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const { fileId, action } = await body(request, input);
    if (action === "unmatch") await unmatchOwn(db, actor, fileId);
    else await ignoreOwn(db, actor, fileId);
    return json({ ok: true });
  });
}
