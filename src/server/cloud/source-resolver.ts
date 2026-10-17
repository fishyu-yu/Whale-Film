// SourceResolver: which media files may this viewer play for a title / episode?
//
// Authorisation comes first and is done by the database query: only the
// viewer's own PRIVATE sources and GLOBAL sources cleared for shared playback
// are ever loaded. Everything after that (missing files, disabled or
// disconnected sources, unsupported formats) only decides *playable* and the
// reason shown, never *visible*. Another user's files cannot appear here.
// Framework-agnostic: the Prisma client is injected.
import type { PrismaClient, SourceHealth } from "@/generated/prisma/client";
import { browserSupport, SUPPORT_RANK, type BrowserSupport } from "../browser-support";
import { getProviderDefinition } from "../providers/registry";
import { visibleTitleWhere } from "../title-access";
import { BLOCKED_SOURCE_STATUS, UNAVAILABLE_MESSAGES, visibleSourceWhere, type UnavailableReason } from "./access";

export type SourceKind = "own" | "global";

export type ResolvedSource = {
  fileId: string;
  sourceId: string;
  kind: SourceKind;
  /** Shown in the source menu, e.g. "我的云盘 · 测试模拟账户" or "全局媒体源". */
  label: string;
  provider: string;
  /** Detected from the file name; the provider's real stream may differ. */
  resolutionHeight: number | null;
  resolutionLabel: string | null;
  container: string | null;
  support: BrowserSupport;
  playable: boolean;
  reason: UnavailableReason | null;
  reasonMessage: string | null;
  /** The viewer's remembered choice for this title. */
  preferred: boolean;
  /** Latest periodic probe of the source (informational; see ./health.ts). */
  health: SourceHealth;
  healthCheckedAt: string | null;
};

export type ResolvedSources =
  | { title: null }
  | {
      title: { id: string; type: "MOVIE" | "SERIES"; rightsRestricted: boolean };
      sources: ResolvedSource[];
    };

export const resolutionLabel = (height: number | null) => (height ? (height >= 2160 ? "4K" : `${height}p`) : null);

/** Pure ranking, exported for tests: playable first, then not-DOWN, preferred, own before global, then quality. */
export function rankSources<T extends ResolvedSource & { sourcePriority: number; filePriority: number }>(
  list: T[],
): T[] {
  return list
    .map((s, i) => ({ s, i }))
    .sort((a, b) => {
      const x = a.s;
      const y = b.s;
      return (
        Number(y.playable) - Number(x.playable) ||
        // Only a source that failed its probes is demoted; UNKNOWN / DEGRADED keep their place.
        Number(x.health === "DOWN") - Number(y.health === "DOWN") ||
        Number(y.preferred) - Number(x.preferred) ||
        (x.kind === y.kind ? 0 : x.kind === "own" ? -1 : 1) ||
        SUPPORT_RANK[x.support] - SUPPORT_RANK[y.support] ||
        (y.resolutionHeight ?? 0) - (x.resolutionHeight ?? 0) ||
        x.sourcePriority - y.sourcePriority ||
        x.filePriority - y.filePriority ||
        a.i - b.i
      );
    })
    .map((x) => x.s);
}

export async function resolveSources(
  db: PrismaClient,
  input: { userId?: string | null; titleId: string; episodeId?: string | null },
): Promise<ResolvedSources> {
  const title = await db.title.findFirst({
    // A private title resolves only for its owner.
    where: { AND: [{ id: input.titleId }, visibleTitleWhere(input.userId)] },
    select: { id: true, type: true, rightsStatus: true, rightsExpiresAt: true },
  });
  if (!title) return { title: null };
  const rightsRestricted =
    title.rightsStatus === "RESTRICTED" || (!!title.rightsExpiresAt && title.rightsExpiresAt <= new Date());
  const base = { id: title.id, type: title.type, rightsRestricted };
  if (title.type === "SERIES" && !input.episodeId) return { title: base, sources: [] };

  const userId = input.userId ?? null;
  const files = await db.mediaFile.findMany({
    where: {
      titleId: title.id,
      episodeId: title.type === "SERIES" ? input.episodeId : null,
      // Authorisation lives in the query: no other user's PRIVATE file is ever loaded.
      source: visibleSourceWhere(userId),
    },
    include: {
      source: {
        select: {
          id: true,
          name: true,
          provider: true,
          scope: true,
          enabled: true,
          status: true,
          priority: true,
          health: true,
          healthCheckedAt: true,
          preferences: userId ? { where: { userId, titleId: title.id }, select: { sourceId: true } } : false,
        },
      },
    },
  });

  const resolved = files.map((f) => {
    const own = f.source.scope === "PRIVATE";
    const support = browserSupport(f.mimeType, f.path);
    let reason: UnavailableReason | null = null;
    if (f.missing) reason = "FILE_MISSING";
    else if (!f.source.enabled) reason = "SOURCE_DISABLED";
    else if (f.source.status === "DISCONNECTED") reason = "SOURCE_DISCONNECTED";
    else if (BLOCKED_SOURCE_STATUS.includes(f.source.status as (typeof BLOCKED_SOURCE_STATUS)[number])) {
      reason = "AUTHORIZATION_REQUIRED";
    } else {
      try {
        const caps = getProviderDefinition(f.source.provider).capabilities;
        if (caps.authorizationRequired) reason = "AUTHORIZATION_REQUIRED";
        else if (!caps.supported || !caps.playback) reason = "PROVIDER_UNSUPPORTED";
      } catch {
        reason = "PROVIDER_UNSUPPORTED";
      }
    }
    if (!reason && support === "unsupported") reason = "FORMAT_UNSUPPORTED";

    const height = f.resolutionHeight;
    const entry: ResolvedSource & { sourcePriority: number; filePriority: number } = {
      fileId: f.id,
      sourceId: f.source.id,
      kind: own ? "own" : "global",
      label: own ? `我的云盘 · ${f.source.name}` : "全局媒体源",
      provider: f.source.provider,
      resolutionHeight: height,
      resolutionLabel: resolutionLabel(height),
      container: f.path.split(".").pop()?.toLowerCase() ?? null,
      support,
      playable: reason === null,
      reason,
      reasonMessage: reason ? UNAVAILABLE_MESSAGES[reason] : null,
      preferred: Array.isArray(f.source.preferences) && f.source.preferences.length > 0,
      health: f.source.health,
      healthCheckedAt: f.source.healthCheckedAt ? f.source.healthCheckedAt.toISOString() : null,
      sourcePriority: f.source.priority,
      filePriority: f.priority,
    };
    return entry;
  });

  const ranked = rankSources(resolved).map((s) => {
    const { ...rest } = s as ResolvedSource & { sourcePriority?: number; filePriority?: number };
    delete rest.sourcePriority;
    delete rest.filePriority;
    return rest as ResolvedSource;
  });
  return { title: base, sources: ranked };
}

/** What the API returns: no source id and no provider id, only what the source menu needs. */
export type PublicSource = Omit<ResolvedSource, "sourceId" | "provider">;

export function toPublicSource(s: ResolvedSource): PublicSource {
  const { sourceId, provider, ...rest } = s;
  void sourceId;
  void provider;
  return rest;
}
