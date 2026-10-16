"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { getUser } from "@/server/session";

export async function toggleFavorite(titleId: string): Promise<{ ok: boolean; favorite?: boolean; error?: string }> {
  const user = await getUser();
  if (!user) return { ok: false, error: "请先登录" };
  const id = z.string().min(1).parse(titleId);

  const title = await db.title.findFirst({ where: { id, status: "PUBLISHED" }, select: { id: true } });
  if (!title) return { ok: false, error: "作品不存在" };

  const key = { userId_titleId: { userId: user.id, titleId: id } };
  const existing = await db.favorite.findUnique({ where: key });
  if (existing) await db.favorite.delete({ where: key });
  else await db.favorite.create({ data: { userId: user.id, titleId: id } });
  refresh();
  return { ok: true, favorite: !existing };
}

export async function removeHistoryItem(progressId: string) {
  const user = await getUser();
  if (!user) return { ok: false };
  await db.watchProgress.deleteMany({ where: { id: z.string().parse(progressId), userId: user.id } });
  refresh();
  return { ok: true };
}

export async function clearHistory() {
  const user = await getUser();
  if (!user) return { ok: false };
  await db.watchProgress.deleteMany({ where: { userId: user.id } });
  refresh();
  return { ok: true };
}

/** Removes every progress entry of one title (all episodes). */
export async function removeTitleHistory(titleId: string) {
  const user = await getUser();
  if (!user) return { ok: false };
  await db.watchProgress.deleteMany({ where: { titleId: z.string().parse(titleId), userId: user.id } });
  refresh();
  return { ok: true };
}
