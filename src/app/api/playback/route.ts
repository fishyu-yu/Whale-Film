import { NextResponse } from "next/server";
import { z } from "zod";
import { grantPlayback } from "@/server/playback";
import { PLAYBACK_ERRORS, type PlaybackErrorCode } from "@/server/playback-core";
import { getUser } from "@/server/session";

const body = z.object({
  titleId: z.string().min(1),
  episodeId: z.string().min(1).nullish(),
  // A source chosen from GET /api/v1/titles/<id>/sources; checked against the viewer on the server.
  fileId: z.string().min(1).nullish(),
  // The session being replaced when the viewer switches source.
  previousSessionId: z.string().min(1).nullish(),
});

const noStore = { "Cache-Control": "no-store" };

function failure(code: PlaybackErrorCode, message?: string, status?: number) {
  return NextResponse.json(
    { error: code, message: message ?? PLAYBACK_ERRORS[code].message },
    { status: status ?? PLAYBACK_ERRORS[code].status, headers: noStore },
  );
}

// Creates a PlaybackSession and returns a short-lived stream URL, or a
// machine-readable error code with a Chinese message for the player.
export async function POST(request: Request) {
  const user = await getUser();
  if (!user) return failure("AUTHORIZATION_REQUIRED", "登录后才能播放。");
  if (user.banned) return failure("AUTHORIZATION_REQUIRED", "账号已被停用，无法播放。", 403);

  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400, headers: noStore });

  const result = await grantPlayback(user.id, parsed.data.titleId, parsed.data.episodeId, {
    fileId: parsed.data.fileId,
    previousSessionId: parsed.data.previousSessionId,
  });
  if (!result.ok) {
    const base = PLAYBACK_ERRORS[result.code].message;
    return failure(result.code, result.detail ? `${base}（${result.detail}）` : base);
  }
  return NextResponse.json(result.grant, { headers: noStore });
}
