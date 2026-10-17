import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { body, json, run } from "@/server/cloud/api";
import { confirmOwnMatch } from "@/server/cloud/media-review";

const input = z
  .object({
    fileIds: z.array(z.string().min(1).max(60)).min(1).max(200),
    titleId: z.string().min(1).max(60),
    episodeId: z.string().min(1).max(60).nullish(),
  })
  .strict();

// Links the caller's files to a published title (and an existing episode for series).
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const data = await body(request, input);
    const linked = await confirmOwnMatch(db, actor, data);
    await audit(actor.id, "cloud.match.confirm", "Title", data.titleId, { files: linked });
    return json({ linked });
  });
}
