// Playback selection and error codes. Framework-agnostic (Prisma injected).
//
// Order of checks for a playback request:
//   published title → playback rights → sources the viewer is authorised to
//   use (own PRIVATE + shared GLOBAL, filtered by the database query) →
//   chosen or best playable source → browser-compatible format.
// See src/server/cloud/source-resolver.ts.
import type { PrismaClient } from "@/generated/prisma/client";
import { browserSupport, type BrowserSupport } from "./browser-support";
import { visibleSourceWhere } from "./cloud/access";
import { resolveSources } from "./cloud/source-resolver";

export { browserSupport, type BrowserSupport };

// Names follow the integration contract. Older names are kept for the player
// and the stored PlaybackSession.errorCode values: AUTHORIZATION_REQUIRED
// (= AUTH_REQUIRED), PLAYBACK_URL_EXPIRED (= PLAYBACK_EXPIRED),
// PROVIDER_UNAVAILABLE (= source or provider currently down).
export const PLAYBACK_ERRORS = {
  MEDIA_NOT_FOUND: { status: 404, message: "该作品暂时没有可播放的文件。" },
  PROVIDER_UNAVAILABLE: { status: 503, message: "媒体来源暂时不可用，请稍后重试。" },
  AUTHORIZATION_REQUIRED: { status: 401, message: "需要授权后才能播放。" },
  PLAYBACK_UNSUPPORTED: { status: 415, message: "该文件格式无法在浏览器中播放。" },
  PLAYBACK_URL_EXPIRED: { status: 401, message: "播放地址已过期，正在重新获取。" },
  CONTENT_RIGHTS_RESTRICTED: { status: 451, message: "该作品当前不在播放授权范围内。" },
  SOURCE_UNAVAILABLE: { status: 409, message: "所选播放源当前不可用。" },
  SOURCE_FORBIDDEN: { status: 403, message: "你没有使用该播放源的权限。" },
  PROVIDER_UNSUPPORTED: { status: 501, message: "该来源的提供方不支持在线播放。" },
} as const;
export type PlaybackErrorCode = keyof typeof PLAYBACK_ERRORS;

export const isPlaybackErrorCode = (v: unknown): v is PlaybackErrorCode =>
  typeof v === "string" && v in PLAYBACK_ERRORS;

type SelectInput = {
  titleId: string;
  episodeId?: string | null;
  /** The viewer. Without one only shared GLOBAL sources are considered. */
  userId?: string | null;
  /** A source the viewer picked explicitly (a MediaFile id from the source list). */
  fileId?: string | null;
};

export type PlaybackSelection =
  | {
      ok: true;
      title: { id: string; type: "MOVIE" | "SERIES" };
      file: { id: string; fileKey: string; mimeType: string | null; path: string; sourceId: string };
      support: BrowserSupport;
    }
  | { ok: false; code: PlaybackErrorCode; titleExists: boolean; detail?: string };

export async function selectPlayback(db: PrismaClient, input: SelectInput): Promise<PlaybackSelection> {
  const resolved = await resolveSources(db, input);
  if (!resolved.title) return { ok: false, code: "MEDIA_NOT_FOUND", titleExists: false };
  const { title } = resolved;
  if (title.rightsRestricted) return { ok: false, code: "CONTENT_RIGHTS_RESTRICTED", titleExists: true };
  if (title.type === "SERIES" && !input.episodeId) return { ok: false, code: "MEDIA_NOT_FOUND", titleExists: true };

  const { sources } = resolved;
  const present = sources.filter((s) => s.reason !== "FILE_MISSING");
  if (present.length === 0) {
    return {
      ok: false,
      code: "MEDIA_NOT_FOUND",
      titleExists: true,
      detail: sources.length ? "关联的文件当前不可用" : "未关联文件",
    };
  }

  let chosen = present.find((s) => s.playable);
  if (input.fileId) {
    const asked = sources.find((s) => s.fileId === input.fileId);
    // Not in the viewer's authorised list: same answer whether it exists or not.
    if (!asked) return { ok: false, code: "SOURCE_FORBIDDEN", titleExists: true };
    if (!asked.playable) {
      return { ok: false, code: "SOURCE_UNAVAILABLE", titleExists: true, detail: asked.reasonMessage ?? undefined };
    }
    chosen = asked;
  }

  if (!chosen) {
    const reasons = new Set(present.map((s) => s.reason));
    if (reasons.has("FORMAT_UNSUPPORTED")) return { ok: false, code: "PLAYBACK_UNSUPPORTED", titleExists: true };
    if (reasons.has("AUTHORIZATION_REQUIRED")) {
      return { ok: false, code: "AUTHORIZATION_REQUIRED", titleExists: true, detail: "媒体来源尚未获得官方授权" };
    }
    if (reasons.has("PROVIDER_UNSUPPORTED") && !reasons.has("SOURCE_DISABLED") && !reasons.has("SOURCE_DISCONNECTED")) {
      return { ok: false, code: "PROVIDER_UNSUPPORTED", titleExists: true };
    }
    return { ok: false, code: "PROVIDER_UNAVAILABLE", titleExists: true };
  }

  // Defence in depth: load the file through the same authorisation filter.
  const file = await db.mediaFile.findFirst({
    where: { id: chosen.fileId, source: visibleSourceWhere(input.userId) },
    select: { id: true, fileKey: true, mimeType: true, path: true, sourceId: true },
  });
  if (!file) return { ok: false, code: "SOURCE_FORBIDDEN", titleExists: true };
  return { ok: true, title: { id: title.id, type: title.type }, file, support: chosen.support };
}

/** Maps a provider error code at stream time to a playback error code. */
export function playbackCodeForProviderError(code: string): PlaybackErrorCode {
  switch (code) {
    case "NOT_FOUND":
      return "MEDIA_NOT_FOUND";
    case "UNSUPPORTED":
      return "PLAYBACK_UNSUPPORTED";
    case "AUTH":
    case "AUTHORIZATION_REQUIRED":
      return "AUTHORIZATION_REQUIRED";
    default:
      return "PROVIDER_UNAVAILABLE";
  }
}
