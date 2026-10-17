import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { listOwnPrivateTitles } from "@/server/cloud/private-titles";

// The caller's own private titles.
export async function GET(request: Request) {
  return run(request, async (actor) => json({ titles: await listOwnPrivateTitles(db, actor) }));
}
