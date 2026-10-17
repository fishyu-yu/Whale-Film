import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { body, json, run } from "@/server/cloud/api";
import { startAuth } from "@/server/cloud/auth-session";

const start = z
  .object({ provider: z.string().min(1).max(40), scope: z.enum(["PRIVATE", "GLOBAL"]).default("PRIVATE") })
  .strict();

// Starts a QR authorisation. The owner is the signed-in user; GLOBAL needs an administrator.
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const input = await body(request, start);
    const session = await startAuth(db, actor, input);
    await audit(actor.id, "cloud.auth.start", "CloudAuthSession", session.id, {
      provider: session.provider,
      scope: session.scope,
      status: session.status,
    });
    return json({ session }, 201);
  });
}
