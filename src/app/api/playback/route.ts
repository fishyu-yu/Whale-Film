import { NextResponse } from "next/server";
import { z } from "zod";
import { grantPlayback } from "@/server/playback";
import { getUser } from "@/server/session";

const body = z.object({ titleId: z.string().min(1), episodeId: z.string().min(1).nullish() });

export async function POST(request: Request) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.banned) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const grant = await grantPlayback(user.id, parsed.data.titleId, parsed.data.episodeId);
  if (!grant) return NextResponse.json({ error: "not_available" }, { status: 404 });
  return NextResponse.json(grant, { headers: { "Cache-Control": "no-store" } });
}
