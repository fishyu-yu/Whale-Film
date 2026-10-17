import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { isCompleted } from "@/server/progress";
import { getUser } from "@/server/session";
import { visibleTitleWhere } from "@/server/title-access";

const body = z.object({
  titleId: z.string().min(1),
  episodeId: z.string().min(1).nullish(),
  positionSec: z
    .number()
    .min(0)
    .max(60 * 60 * 24),
  durationSec: z
    .number()
    .min(0)
    .max(60 * 60 * 24)
    .nullish(),
});

// Saves watch progress. Called periodically by the player and via
// navigator.sendBeacon when the page is hidden.
export async function POST(request: Request) {
  const user = await getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const text = await request.text();
  const parsed = body.safeParse(
    (() => {
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })(),
  );
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  const { titleId, episodeId, positionSec, durationSec } = parsed.data;

  const title = await db.title.findFirst({
    where: { AND: [{ id: titleId }, visibleTitleWhere(user.id)] },
    select: { id: true },
  });
  if (!title) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (episodeId) {
    const ep = await db.episode.findFirst({ where: { id: episodeId, season: { titleId } }, select: { id: true } });
    if (!ep) return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const position = Math.floor(positionSec);
  const duration = durationSec ? Math.floor(durationSec) : null;
  const completed = isCompleted(position, duration);
  const mediaKey = episodeId ?? "movie";

  await db.watchProgress.upsert({
    where: { userId_titleId_mediaKey: { userId: user.id, titleId, mediaKey } },
    create: {
      userId: user.id,
      titleId,
      episodeId: episodeId ?? null,
      mediaKey,
      positionSec: position,
      durationSec: duration,
      completed,
    },
    update: { positionSec: position, durationSec: duration, completed },
  });
  return new NextResponse(null, { status: 204 });
}
