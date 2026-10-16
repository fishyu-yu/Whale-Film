import "server-only";
import { db } from "@/lib/db";
import { signPlaybackToken } from "./crypto";

export const PLAYBACK_TTL_SEC = Number(process.env.PLAYBACK_TOKEN_TTL_SEC ?? 4 * 60 * 60);

export type PlaybackGrant = {
  url: string;
  mimeType: string;
  expiresAt: string;
  fileId: string;
};

/**
 * Authorises playback of a published movie or episode for a signed-in user
 * and returns a short-lived, same-origin stream URL. The stream route then
 * redirects to the provider, so video bytes never pass through CineFlow.
 */
export async function grantPlayback(
  userId: string,
  titleId: string,
  episodeId?: string | null,
): Promise<PlaybackGrant | null> {
  const title = await db.title.findFirst({
    where: { id: titleId, status: "PUBLISHED" },
    select: { id: true, type: true },
  });
  if (!title) return null;
  if (title.type === "SERIES" && !episodeId) return null;

  const file = await db.mediaFile.findFirst({
    where: {
      titleId,
      episodeId: title.type === "SERIES" ? episodeId : null,
      missing: false,
      source: { enabled: true },
    },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    select: { id: true, mimeType: true },
  });
  if (!file) return null;

  const exp = Math.floor(Date.now() / 1000) + PLAYBACK_TTL_SEC;
  const token = signPlaybackToken({ f: file.id, u: userId, exp });
  return {
    url: `/api/stream/${token}`,
    mimeType: file.mimeType ?? "video/mp4",
    expiresAt: new Date(exp * 1000).toISOString(),
    fileId: file.id,
  };
}
