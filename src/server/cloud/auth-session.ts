// QR authorisation sessions. Framework-agnostic (Prisma injected).
//
//   start ─► WAITING ─► SCANNED ─► CONFIRMING ─► SUCCESS
//               │          │           │
//               └──────────┴───────────┴─► EXPIRED | CANCELLED | FAILED
//   UNSUPPORTED: the provider has no official mechanism; nothing was started.
//
// Security properties (see tests/integration/cloud-isolation.test.ts):
//  - a session belongs to the user who started it; status / cancel / complete
//    look it up with that user id, so another user's id is simply "not found";
//  - the QR payload is random per session and never stored in plain text;
//  - sessions expire (checked on every read) and complete at most once: the
//    claim is an atomic conditional update, so a replay creates nothing;
//  - the ownership of the resulting connection comes from the session, never
//    from request data.

import type { CloudAuthStatus, CloudScope, Prisma, PrismaClient } from "@/generated/prisma/client";
import { decryptJson, encryptJson } from "../crypto";
import { canCreateScope } from "./access";
import { getAuthProvider, applyMockStep, type AuthPollResult, type MockStep } from "./auth-provider";
import { mockCloudEnabled } from "./mock-env";
import { CloudError } from "./errors";

type Db = PrismaClient;
type Actor = { id: string; role?: string | null };

const PENDING: CloudAuthStatus[] = ["WAITING", "SCANNED", "CONFIRMING"];
export const isTerminal = (s: CloudAuthStatus) => !PENDING.includes(s);

export type AuthSessionView = {
  id: string;
  provider: string;
  scope: CloudScope;
  status: CloudAuthStatus;
  expiresAt: string;
  message: string | null;
  connectionId: string | null;
  /** Present only on the response to `start`. */
  qrPayload?: string;
  /** True for the development-only mock flow. */
  simulated?: boolean;
};

type SessionRow = Prisma.CloudAuthSessionGetPayload<object>;

function view(row: SessionRow, extra: Partial<AuthSessionView> = {}): AuthSessionView {
  return {
    id: row.id,
    provider: row.provider,
    scope: row.scope,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    message: row.error,
    connectionId: row.sourceId,
    simulated: row.provider === "mock" ? true : undefined,
    ...extra,
  };
}

export async function startAuth(
  db: Db,
  actor: Actor,
  input: { provider: string; scope: CloudScope; now?: Date },
): Promise<AuthSessionView> {
  const now = input.now ?? new Date();
  if (!canCreateScope(input.scope, actor)) {
    throw new CloudError("FORBIDDEN", "只有管理员可以创建全局云盘连接。");
  }
  const provider = getAuthProvider(input.provider);
  if (!provider || (provider.id === "mock" && !mockCloudEnabled())) {
    throw new CloudError("NOT_FOUND", "未知的云盘提供方。");
  }

  const availability = provider.availability();
  if (!availability.available) {
    const row = await db.cloudAuthSession.create({
      data: {
        userId: actor.id,
        scope: input.scope,
        provider: provider.id,
        status: "UNSUPPORTED",
        error: availability.message,
        expiresAt: now,
      },
    });
    return view(row);
  }

  // One live QR code per user and provider: starting again replaces the old one.
  await db.cloudAuthSession.updateMany({
    where: { userId: actor.id, provider: provider.id, status: { in: PENDING } },
    data: { status: "CANCELLED", error: "已被新的二维码取代" },
  });

  const started = await provider.start();
  const row = await db.cloudAuthSession.create({
    data: {
      userId: actor.id,
      scope: input.scope,
      provider: provider.id,
      status: "WAITING",
      providerState: encryptJson(started.state),
      expiresAt: new Date(now.getTime() + started.ttlSec * 1000),
    },
  });
  return view(row, { qrPayload: started.qrPayload });
}

/** Loads a session that belongs to the actor; anybody else's id is indistinguishable from a missing one. */
async function ownSession(db: Db, actor: Actor, sessionId: string) {
  const row = await db.cloudAuthSession.findFirst({ where: { id: sessionId, userId: actor.id } });
  if (!row) throw new CloudError("NOT_FOUND", "授权会话不存在。");
  return row;
}

export async function getAuthStatus(
  db: Db,
  actor: Actor,
  sessionId: string,
  now = new Date(),
): Promise<AuthSessionView> {
  let row = await ownSession(db, actor, sessionId);
  if (isTerminal(row.status)) return view(row);

  if (row.expiresAt <= now) {
    await db.cloudAuthSession.updateMany({
      where: { id: row.id, status: { in: PENDING } },
      data: { status: "EXPIRED", error: "二维码已过期，请刷新" },
    });
    return view(await ownSession(db, actor, sessionId));
  }

  const provider = getAuthProvider(row.provider);
  if (!provider || !row.providerState) {
    return view(await fail(db, row.id, "授权提供方不可用"));
  }

  let result: AuthPollResult;
  try {
    result = await provider.poll(decryptJson(row.providerState));
  } catch {
    // Network or provider error: keep waiting; the QR code expires on its own.
    return view(row);
  }

  if (result.status === "SUCCESS") return view(await complete(db, row, result, now));
  if (result.status === "FAILED") return view(await fail(db, row.id, result.error));
  if (result.status === "EXPIRED" || result.status === "CANCELLED") {
    await db.cloudAuthSession.updateMany({
      where: { id: row.id, status: { in: PENDING } },
      data: { status: result.status },
    });
  } else if (result.status !== row.status) {
    await db.cloudAuthSession.updateMany({
      where: { id: row.id, status: { in: PENDING } },
      data: { status: result.status, scannedAt: row.scannedAt ?? new Date() },
    });
  }
  row = await ownSession(db, actor, sessionId);
  return view(row);
}

async function fail(db: Db, id: string, message: string) {
  await db.cloudAuthSession.updateMany({
    where: { id, status: { in: PENDING } },
    data: { status: "FAILED", error: message },
  });
  return db.cloudAuthSession.findUniqueOrThrow({ where: { id } });
}

export async function cancelAuth(db: Db, actor: Actor, sessionId: string): Promise<AuthSessionView> {
  const row = await ownSession(db, actor, sessionId);
  if (isTerminal(row.status)) return view(row);
  const provider = getAuthProvider(row.provider);
  if (provider?.cancel && row.providerState) {
    await provider.cancel(decryptJson(row.providerState)).catch(() => {});
  }
  await db.cloudAuthSession.updateMany({
    where: { id: row.id, status: { in: PENDING } },
    data: { status: "CANCELLED", error: null },
  });
  return view(await ownSession(db, actor, sessionId));
}

/**
 * Turns an authorised session into a connection, exactly once. The claim
 * (completedAt) is taken with a conditional update; a concurrent or replayed
 * completion finds nothing to claim and creates no second connection.
 */
async function complete(
  db: Db,
  row: SessionRow,
  result: Extract<AuthPollResult, { status: "SUCCESS" }>,
  now: Date,
): Promise<SessionRow> {
  const provider = getAuthProvider(row.provider)!;
  const claim = await db.cloudAuthSession.updateMany({
    where: { id: row.id, status: { in: PENDING }, completedAt: null, expiresAt: { gt: now } },
    data: { status: "CONFIRMING", completedAt: now },
  });
  if (claim.count === 0) return db.cloudAuthSession.findUniqueOrThrow({ where: { id: row.id } });

  const secrets = encryptJson(result.secrets);
  const ownerUserId = row.scope === "PRIVATE" ? row.userId : null;
  try {
    const sourceId = await db.$transaction(async (tx) => {
      // Re-authorising the same account replaces its credential instead of adding a duplicate.
      const existing = await tx.mediaSource.findFirst({
        where: {
          scope: row.scope,
          ownerUserId,
          provider: provider.mediaProvider,
          providerAccountId: result.account.id,
        },
        select: { id: true },
      });
      if (existing) {
        await tx.mediaSource.update({
          where: { id: existing.id },
          data: {
            secrets,
            credentialVersion: { increment: 1 },
            credentialExpiresAt: result.credentialExpiresAt ?? null,
            status: "CONNECTED",
            statusMessage: null,
            lastValidatedAt: now,
          },
        });
        return existing.id;
      }
      const created = await tx.mediaSource.create({
        data: {
          name: result.account.displayName,
          provider: provider.mediaProvider,
          scope: row.scope,
          ownerUserId,
          providerAccountId: result.account.id,
          secrets,
          credentialExpiresAt: result.credentialExpiresAt ?? null,
          status: "CONNECTED",
          lastValidatedAt: now,
          // An administrator's account never shares playback until the operator
          // has confirmed that the provider allows it.
          sharedPlayback: row.scope === "GLOBAL" ? false : true,
        },
        select: { id: true },
      });
      return created.id;
    });
    return await db.cloudAuthSession.update({
      where: { id: row.id },
      data: { status: "SUCCESS", sourceId, displayName: result.account.displayName, error: null },
    });
  } catch {
    return db.cloudAuthSession.update({
      where: { id: row.id },
      data: { status: "FAILED", error: "保存连接失败，请重试。" },
    });
  }
}

/**
 * Development only: advances the simulated phone of a mock session. Refused
 * unless the mock flow is enabled, and only for the session's owner.
 */
export async function mockPhoneStep(db: Db, actor: Actor, sessionId: string, step: MockStep): Promise<AuthSessionView> {
  if (!mockCloudEnabled()) throw new CloudError("NOT_FOUND", "未启用。");
  const row = await ownSession(db, actor, sessionId);
  if (row.provider !== "mock" || !row.providerState || isTerminal(row.status)) {
    throw new CloudError("CONFLICT", "该会话无法再模拟扫码。");
  }
  const state = applyMockStep(decryptJson(row.providerState), step);
  await db.cloudAuthSession.update({ where: { id: row.id }, data: { providerState: encryptJson(state) } });
  return getAuthStatus(db, actor, sessionId);
}
