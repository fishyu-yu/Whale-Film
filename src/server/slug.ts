import type { PrismaClient } from "@/generated/prisma/client";
import { slugify } from "./media-parse";

/** First free Title slug derived from `base` ("name", "name-2", ...). */
export async function uniqueSlug(db: PrismaClient, base: string): Promise<string> {
  const root = slugify(base);
  let slug = root;
  for (let i = 2; await db.title.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${root}-${i}`;
  return slug;
}
