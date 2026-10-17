import "server-only";
import { db } from "@/lib/db";
import { signPlaybackToken } from "./crypto";
import { selectPlayback, type BrowserSupport, type PlaybackErrorCode } from "./playback-core";

export const PLAYBACK_TTL_SEC = Number(process.env.PLAYBACK_TOKEN_TTL_SEC ?? 4 * 60 * 60);

export type PlaybackGrant = {
  /** Same-origin stream URL carrying a signed token. */
  url: string;
  mimeType: string;
  expiresAt: string;
  fileId: string;
  sessionId: string;
  support: BrowserSupport;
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
  opts: { fileId?: string | null; previousSessionId?: string | null } = {},
): Promise<PlaybackResult> {
  const selection = await selectPlayback(db, { titleId, episodeId, userId, fileId: opts.fileId });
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
      // Source switch: link to the session it replaces and revoke that one.
      previousSessionId: opts.previousSessionId ?? null,
    },
    select: { id: true },
  });
  if (opts.fileId) {
    // A deliberate choice is remembered as a ranking hint for this title.
    await db.playbackSourcePreference
      .upsert({
        where: { userId_titleId: { userId, titleId } },
        create: { userId, titleId, sourceId: selection.file.sourceId },
        update: { sourceId: selection.file.sourceId },
      })
      .catch(() => {});
  }
  if (opts.previousSessionId) {
    await db.playbackSession
      .updateMany({ where: { id: opts.previousSessionId, userId, status: "ACTIVE" }, data: { status: "REVOKED" } })
      .catch(() => {});
  }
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
    },
  };
}
