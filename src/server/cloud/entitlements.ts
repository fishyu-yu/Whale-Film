// EntitlementService: plan, quota and officially allowed playback quality of a
// connected account.
//
// Only an official provider API can answer. A provider without one is stored
// as UNSUPPORTED and shown as "无法验证"; nothing is inferred from download
// speed, file sizes or unofficial endpoints. The plan (`tier`), the resolution
// the provider allows (`maxResolution`), a file's detected resolution and
// what the browser can decode are four separate facts and never mixed.
// A user's entitlement describes that user's own account only: an
// administrator's plan is never applied to anybody else.
import type { EntitlementStatus, PrismaClient } from "@/generated/prisma/client";
import { type Actor } from "./access";
import { loadManageable } from "./connections";
import { providerForSource } from "./provider-factory";

type Db = PrismaClient;

export type EntitlementView = {
  status: EntitlementStatus;
  /** Plan name when verified, otherwise "无法验证" / "未检查". */
  tierLabel: string;
  tier: string | null;
  expiresAt: string | null;
  capacityBytes: number | null;
  usedBytes: number | null;
  maxResolution: string | null;
  message: string | null;
  checkedAt: string | null;
};

const UNVERIFIABLE = "该提供方没有官方的会员信息接口，无法验证。";

type Row = {
  status: EntitlementStatus;
  tier: string | null;
  expiresAt: Date | null;
  capacityBytes: bigint | null;
  usedBytes: bigint | null;
  maxResolution: string | null;
  message: string | null;
  checkedAt: Date | null;
};

function toView(row: Row | null): EntitlementView {
  if (!row) {
    return {
      status: "UNVERIFIED",
      tierLabel: "未检查",
      tier: null,
      expiresAt: null,
      capacityBytes: null,
      usedBytes: null,
      maxResolution: null,
      message: null,
      checkedAt: null,
    };
  }
  return {
    status: row.status,
    tierLabel: row.status === "VERIFIED" ? (row.tier ?? "无法验证") : "无法验证",
    tier: row.status === "VERIFIED" ? row.tier : null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    capacityBytes: row.capacityBytes != null ? Number(row.capacityBytes) : null,
    usedBytes: row.usedBytes != null ? Number(row.usedBytes) : null,
    maxResolution: row.status === "VERIFIED" ? row.maxResolution : null,
    message: row.message,
    checkedAt: row.checkedAt?.toISOString() ?? null,
  };
}

export async function getEntitlement(db: Db, actor: Actor, sourceId: string): Promise<EntitlementView> {
  await loadManageable(db, actor, sourceId);
  return toView(await db.cloudEntitlement.findUnique({ where: { sourceId } }));
}

/** Asks the provider's official API (if it has one) and stores the answer. */
export async function refreshEntitlement(db: Db, actor: Actor, sourceId: string): Promise<EntitlementView> {
  await loadManageable(db, actor, sourceId);
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  const now = new Date();
  const reset = {
    tier: null,
    expiresAt: null,
    capacityBytes: null,
    usedBytes: null,
    maxResolution: null,
    checkedAt: now,
  };

  let data: Parameters<Db["cloudEntitlement"]["upsert"]>[0]["update"];
  try {
    const provider = providerForSource(source);
    if (!provider.getEntitlement) {
      data = { ...reset, status: "UNSUPPORTED", message: UNVERIFIABLE };
    } else {
      const e = await provider.getEntitlement();
      data = {
        status: "VERIFIED",
        tier: e.tier,
        expiresAt: e.expiresAt ?? null,
        capacityBytes: e.capacityBytes != null ? BigInt(e.capacityBytes) : null,
        usedBytes: e.usedBytes != null ? BigInt(e.usedBytes) : null,
        maxResolution: e.maxResolution ?? null,
        message: null,
        checkedAt: now,
      };
    }
    await provider.disconnect();
  } catch {
    data = { ...reset, status: "UNVERIFIED", message: "查询失败，稍后重试。" };
  }
  const row = await db.cloudEntitlement.upsert({
    where: { sourceId },
    create: { sourceId, ...(data as object) },
    update: data,
  });
  return toView(row);
}
