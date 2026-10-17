import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { searchTitleCandidates } from "@/server/cloud/media-review";

const input = z.object({ fileId: z.string().min(1).max(60), query: z.string().max(100).optional() }).strict();

// Candidate published titles for one of the caller's files (by its parsed name or a typed query).
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const { fileId, query } = await body(request, input);
    return json({ candidates: await searchTitleCandidates(db, actor, fileId, query) });
  });
}
