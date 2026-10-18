// Playback selection and error codes. Framework-agnostic (Prisma injected).
//
// Order of checks for a playback request:
//   signed-in user → published title → playback rights → mapped media →
//   available file → enabled source whose provider supports browser playback →
//   browser-compatible format.
import type { PrismaClient } from "@/generated/prisma/client";
import { getProviderDefinition } from "./providers/registry";
import { mimeFromName } from "./providers/types";

export const PLAYBACK_ERRORS = {
  MEDIA_NOT_FOUND: { status: 404, message: "该作品暂时没有可播放的文件。" },
  PROVIDER_UNAVAILABLE: { status: 503, message: "媒体来源暂时不可用，请稍后重试。" },
  AUTHORIZATION_REQUIRED: { status: 401, message: "需要授权后才能播放。" },
  PLAYBACK_UNSUPPORTED: { status: 415, message: "该文件格式无法在浏览器中播放。" },
  PLAYBACK_URL_EXPIRED: { status: 401, message: "播放地址已过期，正在重新获取。" },
  CONTENT_RIGHTS_RESTRICTED: { status: 451, message: "该作品当前不在播放授权范围内。" },
} as const;
export type PlaybackErrorCode = keyof typeof PLAYBACK_ERRORS;

export const isPlaybackErrorCode = (v: unknown): v is PlaybackErrorCode =>
  typeof v === "string" && v in PLAYBACK_ERRORS;

/** How well browsers handle a format. "maybe": some browsers / codecs only. */
export type BrowserSupport = "native" | "hls" | "maybe" | "unsupported";

export function browserSupport(mimeType: string | null | undefined, path: string): BrowserSupport {
  const mime = mimeType ?? mimeFromName(path) ?? "";
  if (/mpegurl/i.test(mime)) return "hls";
  if (mime === "video/mp4" || mime === "video/webm") return "native";
  if (mime === "video/x-matroska" || mime === "video/quicktime") return "maybe";
  return "unsupported";
}

const SUPPORT_RANK: Record<BrowserSupport, number> = { native: 0, hls: 0, maybe: 1, unsupported: 2 };

type SelectInput = {
  titleId: string;
  episodeId?: string | null;
  /** A source the viewer picked; used first when it is still playable. */
  fileId?: string | null;
  now?: Date;
};

/** One playable source of a title / episode, as offered in the player's source switcher. */
export type SourceOption = { fileId: string; label: string; provider: string; support: BrowserSupport };

export type PlaybackSelection =
  | {
      ok: true;
      title: { id: string; type: "MOVIE" | "SERIES" };
      file: { id: string; fileKey: string; mimeType: string | null; path: string; sourceId: string };
      support: BrowserSupport;
      /** Every playable source in priority order (the chosen one first). */
      sources: SourceOption[];
    }
  | { ok: false; code: PlaybackErrorCode; titleExists: boolean; detail?: string };

const BLOCKED_SOURCE = ["UNSUPPORTED", "AUTHORIZATION_REQUIRED", "DISCONNECTED"];

export async function selectPlayback(db: PrismaClient, input: SelectInput): Promise<PlaybackSelection> {
  const now = input.now ?? new Date();
  const title = await db.title.findFirst({
    where: { id: input.titleId, status: "PUBLISHED" },
    select: { id: true, type: true, rightsStatus: true, rightsExpiresAt: true },
  });
  if (!title) return { ok: false, code: "MEDIA_NOT_FOUND", titleExists: false };
  if (title.rightsStatus === "RESTRICTED" || (title.rightsExpiresAt && title.rightsExpiresAt <= now)) {
    return { ok: false, code: "CONTENT_RIGHTS_RESTRICTED", titleExists: true };
  }
  if (title.type === "SERIES" && !input.episodeId) return { ok: false, code: "MEDIA_NOT_FOUND", titleExists: true };

  const files = await db.mediaFile.findMany({
    where: { titleId: title.id, episodeId: title.type === "SERIES" ? input.episodeId : null },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    include: { source: { select: { id: true, name: true, provider: true, enabled: true, status: true } } },
  });
  const present = files.filter((f) => !f.missing);
  if (present.length === 0) {
    return {
      ok: false,
      code: "MEDIA_NOT_FOUND",
      titleExists: true,
      detail: files.length ? "关联的文件当前不可用" : "未关联文件",
    };
  }

  const usable = present.filter((f) => {
    if (!f.source.enabled || BLOCKED_SOURCE.includes(f.source.status)) return false;
    try {
      const caps = getProviderDefinition(f.source.provider).capabilities;
      return caps.supported && caps.playback;
    } catch {
      return false;
    }
  });
  if (usable.length === 0) {
    const needsAuth = present.some((f) => {
      try {
        return (
          f.source.status === "AUTHORIZATION_REQUIRED" ||
          !!getProviderDefinition(f.source.provider).capabilities.authorizationRequired
        );
      } catch {
        return false;
      }
    });
    return needsAuth
      ? { ok: false, code: "AUTHORIZATION_REQUIRED", titleExists: true, detail: "媒体来源尚未获得官方授权" }
      : { ok: false, code: "PROVIDER_UNAVAILABLE", titleExists: true };
  }

  // Admin priority decides among equally compatible files; risky containers go last.
  const ranked = usable
    .map((f, i) => ({ f, i, support: browserSupport(f.mimeType, f.path) }))
    .filter((x) => x.support !== "unsupported")
    .sort((a, b) => SUPPORT_RANK[a.support] - SUPPORT_RANK[b.support] || a.i - b.i);
  if (ranked.length === 0) return { ok: false, code: "PLAYBACK_UNSUPPORTED", titleExists: true };

  const chosen = input.fileId ? ranked.findIndex((x) => x.f.id === input.fileId) : -1;
  const order = chosen > 0 ? [ranked[chosen], ...ranked.filter((_, i) => i !== chosen)] : ranked;
  const { f, support } = order[0];
  return {
    ok: true,
    title: { id: title.id, type: title.type },
    file: { id: f.id, fileKey: f.fileKey, mimeType: f.mimeType, path: f.path, sourceId: f.sourceId },
    support,
    sources: order.map((x) => ({
      fileId: x.f.id,
      label: sourceLabel(x.f.source, x.f.name),
      provider: x.f.source.provider,
      support: x.support,
    })),
  };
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

/** Short, user-facing name of a source: TVBox shows "站点 · 线路 · 集", others the source name. */
export function sourceLabel(source: { name: string; provider: string }, fileName: string): string {
  if (source.provider === "tvbox") return `${source.name.split(" · ").pop()} · ${fileName}`;
  return source.name;
}
