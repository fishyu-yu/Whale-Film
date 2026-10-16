import "server-only";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { logger } from "@/lib/logger";

export async function audit(
  actorId: string | null,
  action: string,
  entityType: string,
  entityId?: string | null,
  details?: Prisma.InputJsonValue,
) {
  try {
    await db.auditLog.create({ data: { actorId, action, entityType, entityId: entityId ?? null, details } });
  } catch (err) {
    // Auditing must never break the operation being audited.
    logger.error({ err, action, entityType, entityId }, "failed to write audit log");
  }
}
