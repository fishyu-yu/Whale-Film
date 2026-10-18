import "server-only";
import { db } from "@/lib/db";
import { signPlaybackToken } from "./crypto";
import { selectPlayback, type BrowserSupport, type PlaybackErrorCode, type SourceOption } from "./playback-core";

export const PLAYBACK_TTL_SEC = Number(process.env.PLAYBACK_TOKEN_TTL_SEC ?? 4 * 60 * 60);

export type PlaybackGrant = {
  url: string;
  mimeType: string;
  expiresAt: string;
  fileId: string;
  sessionId: string;
  support: BrowserSupport;
  /** Other playable sources of the same item, for the player's source switcher. */
  sources: SourceOption[];
};

export type PlaybackResult =
  { ok: true; grant: PlaybackGrant } | { ok: false; code: PlaybackErrorCode; detail?: string };

/**
 * Authorises playback of a published movie or episode for a signed-in user:
 * selects a playable file, records a PlaybackSession and returns a
 * short-lived, same-origin stream URL. The stream route then redirects to the
 * provider, so video bytes never pass through the application server.
 */
export async function grantPlayback(
  userId: string,
  titleId: string,
  episodeId?: string | null,
  fileId?: string | null,
): Promise<PlaybackResult> {
  const selection = await selectPlayback(db, { titleId, episodeId, fileId });
  const exp = Math.floor(Date.now() / 1000) + PLAYBACK_TTL_SEC;
  const expiresAt = new Date(exp * 1000);

  if (!selection.ok) {
    // Keep failed attempts for diagnostics in the admin UI.
    if (selection.titleExists) {
      await db.playbackSession
        .create({
          data: {
            userId,
            titleId,
            episodeId: episodeId ?? null,
            status: "FAILED",
            errorCode: selection.code,
            expiresAt: new Date(),
          },
        })
        .catch(() => {});
    }
    return { ok: false, code: selection.code, detail: selection.detail };
  }

  const session = await db.playbackSession.create({
    data: {
      userId,
      titleId,
      episodeId: selection.title.type === "SERIES" ? (episodeId ?? null) : null,
      mediaFileId: selection.file.id,
      sourceId: selection.file.sourceId,
      expiresAt,
    },
    select: { id: true },
  });
  const token = signPlaybackToken({ f: selection.file.id, u: userId, exp, s: session.id });
  return {
    ok: true,
    grant: {
      url: `/api/stream/${token}`,
      mimeType: selection.file.mimeType ?? "video/mp4",
      expiresAt: expiresAt.toISOString(),
      fileId: selection.file.id,
      sessionId: session.id,
      support: selection.support,
      sources: selection.sources,
    },
  };
}
