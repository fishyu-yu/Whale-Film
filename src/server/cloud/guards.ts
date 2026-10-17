// Guards for administrator code paths: they may only act on GLOBAL sources and
// on files of GLOBAL sources. A PRIVATE id is reported as missing.
import type { PrismaClient } from "@/generated/prisma/client";

export async function assertGlobalSource(db: PrismaClient, sourceId: string) {
  const found = await db.mediaSource.findFirst({ where: { id: sourceId, scope: "GLOBAL" }, select: { id: true } });
  if (!found) throw new Error("媒体来源不存在");
}

export async function assertGlobalFiles(db: PrismaClient, fileIds: string[]) {
  const unique = [...new Set(fileIds)];
  const count = await db.mediaFile.count({ where: { id: { in: unique }, source: { scope: "GLOBAL" } } });
  if (count !== unique.length) throw new Error("文件不存在");
}
