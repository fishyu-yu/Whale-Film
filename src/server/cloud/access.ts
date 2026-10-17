// Who may see, use and manage a media source. Pure functions, no I/O.
//
// GLOBAL sources are run by administrators and may serve the whole site (when
// sharedPlayback is on). PRIVATE sources belong to exactly one user: nobody
// else can list, scan, play or manage them, administrators included. Every
// query that reads sources or files must start from `visibleSourceWhere`, so
// the filter is applied by the database and not after the fact.
import type { Prisma } from "@/generated/prisma/client";

export type CloudScopeName = "GLOBAL" | "PRIVATE";

export type SourceAccessFields = {
  scope: CloudScopeName;
  ownerUserId: string | null;
  sharedPlayback?: boolean;
};

export type Actor = { id: string; role?: string | null };

export const isAdminRole = (role: string | null | undefined) => !!role?.split(",").includes("admin");

/** Source statuses that can never serve playback. */
export const BLOCKED_SOURCE_STATUS = ["UNSUPPORTED", "AUTHORIZATION_REQUIRED", "DISCONNECTED"] as const;

/**
 * Sources the viewer is authorised to use: GLOBAL ones cleared for shared
 * playback plus the viewer's own PRIVATE ones. Whether they are currently
 * working (enabled, connected, file present) is a separate question.
 */
export function visibleSourceWhere(userId: string | null | undefined): Prisma.MediaSourceWhereInput {
  const options: Prisma.MediaSourceWhereInput[] = [{ scope: "GLOBAL", sharedPlayback: true }];
  if (userId) options.push({ scope: "PRIVATE", ownerUserId: userId });
  return { OR: options };
}

/** Authorised and working right now: also enabled and not blocked. */
export function playableSourceWhere(userId: string | null | undefined): Prisma.MediaSourceWhereInput {
  return { AND: [visibleSourceWhere(userId), { enabled: true, status: { notIn: [...BLOCKED_SOURCE_STATUS] } }] };
}

/** Where fragment for files of the sources the viewer may use. */
export function visibleFileWhere(userId: string | null | undefined): Prisma.MediaFileWhereInput {
  return { source: visibleSourceWhere(userId) };
}

/** Administrator views (file index, review queue, source list) only ever cover GLOBAL sources. */
export const GLOBAL_ONLY = { scope: "GLOBAL" } as const satisfies Prisma.MediaSourceWhereInput;

/** Can this actor use the source as a playback source for themselves? */
export function canUseSource(source: SourceAccessFields, userId: string | null | undefined): boolean {
  if (source.scope === "PRIVATE") return !!userId && source.ownerUserId === userId;
  return source.sharedPlayback !== false;
}

/**
 * Manage = rename, sync, pick folders, disconnect. PRIVATE sources: owner
 * only (administrators have no implicit access). GLOBAL: administrators.
 */
export function canManageSource(source: SourceAccessFields, actor: Actor): boolean {
  if (source.scope === "PRIVATE") return source.ownerUserId === actor.id;
  return isAdminRole(actor.role);
}

/** Administrators may see status and job diagnostics of PRIVATE sources, never files or credentials. */
export function canSeeDiagnostics(source: SourceAccessFields, actor: Actor): boolean {
  return canManageSource(source, actor) || isAdminRole(actor.role);
}

/** Only administrators create GLOBAL connections. Everybody else creates PRIVATE ones for themselves. */
export function canCreateScope(scope: CloudScopeName, actor: Actor): boolean {
  return scope === "PRIVATE" || isAdminRole(actor.role);
}

/** Shared reasons shown for a source a viewer cannot play from. */
export type UnavailableReason =
  | "FILE_MISSING"
  | "SOURCE_DISABLED"
  | "SOURCE_DISCONNECTED"
  | "AUTHORIZATION_REQUIRED"
  | "SHARING_NOT_ALLOWED"
  | "PROVIDER_UNSUPPORTED"
  | "FORMAT_UNSUPPORTED";

export const UNAVAILABLE_MESSAGES: Record<UnavailableReason, string> = {
  FILE_MISSING: "文件在网盘中已不存在或已失效",
  SOURCE_DISABLED: "该来源已停用",
  SOURCE_DISCONNECTED: "该网盘账户已断开连接",
  AUTHORIZATION_REQUIRED: "该来源尚未获得官方授权，或授权已失效",
  SHARING_NOT_ALLOWED: "该来源未获准向其他用户共享播放",
  PROVIDER_UNSUPPORTED: "该来源的提供方不支持在线播放",
  FORMAT_UNSUPPORTED: "该文件格式无法在浏览器中播放",
};
