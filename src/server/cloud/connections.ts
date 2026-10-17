// Connection lifecycle and views. Framework-agnostic (Prisma injected).
//
// Views are explicit whitelists: `secrets`, `config` and provider state are
// never selected, so no API response can carry a credential.
import type { CloudScope, Prisma, PrismaClient } from "@/generated/prisma/client";
import { decryptJson } from "../crypto";
import { getProviderDefinition } from "../providers/registry";
import { canManageSource, isAdminRole, type Actor } from "./access";
import { AUTH_PROVIDERS } from "./auth-provider";
import { toHealthView, type HealthView } from "./health";
import { CloudError } from "./errors";

type Db = PrismaClient;

export const connectionSelect = {
  id: true,
  name: true,
  provider: true,
  scope: true,
  ownerUserId: true,
  status: true,
  statusMessage: true,
  enabled: true,
  providerAccountId: true,
  lastValidatedAt: true,
  lastSyncedAt: true,
  syncIntervalMin: true,
  sharedPlayback: true,
  priority: true,
  credentialExpiresAt: true,
  health: true,
  healthCheckedAt: true,
  healthMessage: true,
  createdAt: true,
  _count: { select: { files: { where: { missing: false } }, syncRoots: true } },
} satisfies Prisma.MediaSourceSelect;

type Row = Prisma.MediaSourceGetPayload<{ select: typeof connectionSelect }>;

export type ConnectionView = {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  scope: CloudScope;
  /** True for the development-only mock account: not a real drive. */
  simulated: boolean;
  status: Row["status"];
  statusMessage: string | null;
  enabled: boolean;
  providerAccountId: string | null;
  lastValidatedAt: string | null;
  lastSyncedAt: string | null;
  syncIntervalMin: number | null;
  sharedPlayback: boolean;
  priority: number;
  credentialExpiresAt: string | null;
  /** Latest periodic probe; shown to the owner (and administrators for GLOBAL sources) only. */
  health: HealthView;
  createdAt: string;
  fileCount: number;
  syncRootCount: number;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toConnectionView(row: Row): ConnectionView {
  let providerName = row.provider;
  try {
    providerName = getProviderDefinition(row.provider).displayName;
  } catch {
    // unknown provider id: show it as is
  }
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    providerName,
    scope: row.scope,
    simulated: row.provider === "mock-cloud",
    status: row.status,
    statusMessage: row.statusMessage,
    enabled: row.enabled,
    providerAccountId: row.providerAccountId,
    lastValidatedAt: iso(row.lastValidatedAt),
    lastSyncedAt: iso(row.lastSyncedAt),
    syncIntervalMin: row.syncIntervalMin,
    sharedPlayback: row.sharedPlayback,
    priority: row.priority,
    credentialExpiresAt: iso(row.credentialExpiresAt),
    health: toHealthView(row),
    createdAt: row.createdAt.toISOString(),
    fileCount: row._count.files,
    syncRootCount: row._count.syncRoots,
  };
}

/** The actor's own PRIVATE connections, or all GLOBAL ones (administrators). */
export async function listConnections(db: Db, actor: Actor, scope: CloudScope): Promise<ConnectionView[]> {
  if (scope === "GLOBAL" && !isAdminRole(actor.role)) throw new CloudError("FORBIDDEN", "需要管理员权限。");
  const rows = await db.mediaSource.findMany({
    where: scope === "PRIVATE" ? { scope, ownerUserId: actor.id } : { scope },
    select: connectionSelect,
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(toConnectionView);
}

type Manageable = {
  id: string;
  scope: CloudScope;
  ownerUserId: string | null;
  provider: string;
  sharedPlayback: boolean;
};

/**
 * Loads a source the actor may manage. Somebody else's PRIVATE source is
 * reported as missing, so ids cannot be probed; administrators have no
 * implicit access to it either.
 */
export async function loadManageable(db: Db, actor: Actor, id: string): Promise<Manageable> {
  const row = await db.mediaSource.findUnique({
    where: { id },
    select: { id: true, scope: true, ownerUserId: true, provider: true, sharedPlayback: true },
  });
  if (!row) throw new CloudError("NOT_FOUND", "连接不存在。");
  if (!canManageSource(row, actor)) {
    throw row.scope === "PRIVATE"
      ? new CloudError("NOT_FOUND", "连接不存在。")
      : new CloudError("FORBIDDEN", "需要管理员权限。");
  }
  return row;
}

export async function getConnection(db: Db, actor: Actor, id: string): Promise<ConnectionView> {
  await loadManageable(db, actor, id);
  const row = await db.mediaSource.findUniqueOrThrow({ where: { id }, select: connectionSelect });
  return toConnectionView(row);
}

export type ConnectionPatch = {
  name?: string;
  enabled?: boolean;
  syncIntervalMin?: number | null;
  /** GLOBAL only. */
  sharedPlayback?: boolean;
  /** GLOBAL only. */
  priority?: number;
};

export async function updateConnection(db: Db, actor: Actor, id: string, patch: ConnectionPatch) {
  const source = await loadManageable(db, actor, id);
  if (source.scope === "PRIVATE" && (patch.sharedPlayback !== undefined || patch.priority !== undefined)) {
    // A private account can never be shared, and cannot be promoted to GLOBAL.
    throw new CloudError("FORBIDDEN", "个人云盘账户不能共享给其他用户。");
  }
  const name = patch.name?.trim();
  if (patch.name !== undefined && (!name || name.length > 80)) {
    throw new CloudError("BAD_REQUEST", "名称需要 1–80 个字符。");
  }
  await db.mediaSource.update({
    where: { id },
    data: {
      ...(name ? { name } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.syncIntervalMin !== undefined ? { syncIntervalMin: patch.syncIntervalMin } : {}),
      ...(patch.sharedPlayback !== undefined ? { sharedPlayback: patch.sharedPlayback } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    },
  });
  return getConnection(db, actor, id);
}

/**
 * Removes a connection: playback authorisations are revoked first, the
 * credential is revoked at the provider where supported, and the source row
 * (credential, file index, sync folders) is deleted. Titles, favourites and
 * watch progress are untouched.
 */
export async function disconnectConnection(db: Db, actor: Actor, id: string) {
  await loadManageable(db, actor, id);
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id }, select: { provider: true, secrets: true } });

  const revoked = await db.playbackSession.updateMany({
    where: { sourceId: id, status: "ACTIVE" },
    data: { status: "REVOKED" },
  });

  const auth = AUTH_PROVIDERS.find((p) => p.mediaProvider === source.provider);
  if (auth?.revoke && source.secrets) {
    try {
      await auth.revoke(decryptJson(source.secrets));
    } catch {
      // Best effort: the credential is deleted below either way.
    }
  }

  await db.mediaSource.delete({ where: { id } });
  return { revokedPlaybackSessions: revoked.count };
}

/**
 * What an administrator may see about somebody else's PRIVATE connection:
 * status and job outcome only. No name, account id, file names or credentials.
 */
export async function privateDiagnostics(db: Db, actor: Actor) {
  if (!isAdminRole(actor.role)) throw new CloudError("FORBIDDEN", "需要管理员权限。");
  const rows = await db.mediaSource.findMany({
    where: { scope: "PRIVATE" },
    select: {
      id: true,
      provider: true,
      status: true,
      statusMessage: true,
      health: true,
      healthCheckedAt: true,
      lastSyncedAt: true,
      createdAt: true,
      _count: { select: { files: { where: { missing: false } } } },
      syncJobs: { take: 1, orderBy: { createdAt: "desc" }, select: { status: true, error: true, createdAt: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    status: r.status,
    statusMessage: r.statusMessage,
    // Level and time only: the probe's detail may quote the owner's file names.
    health: r.health,
    healthCheckedAt: iso(r.healthCheckedAt),
    lastSyncedAt: iso(r.lastSyncedAt),
    createdAt: r.createdAt.toISOString(),
    fileCount: r._count.files,
    lastJob: r.syncJobs[0]
      ? { status: r.syncJobs[0].status, error: r.syncJobs[0].error, at: r.syncJobs[0].createdAt.toISOString() }
      : null,
  }));
}
