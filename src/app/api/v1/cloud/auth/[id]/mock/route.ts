import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { mockPhoneStep } from "@/server/cloud/auth-session";

const step = z.object({ step: z.enum(["scan", "confirm"]) }).strict();

// Development only (CLOUD_MOCK_AUTH=true, never in production): plays the part of the phone
// scanning and confirming the simulated QR code. Answers 404 everywhere else.
export async function POST(request: Request, ctx: RouteContext<"/api/v1/cloud/auth/[id]/mock">) {
  const { id } = await ctx.params;
  return run(request, async (actor) => {
    const { step: s } = await body(request, step);
    return json({ session: await mockPhoneStep(db, actor, id, s) });
  });
}
