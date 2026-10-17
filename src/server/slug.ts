import type { PrismaClient } from "@/generated/prisma/client";
import { randomBytes } from "node:crypto";
import { slugify } from "./media-parse";

/** First free Title slug derived from `base` ("name", "name-2", ...). */
export async function uniqueSlug(db: PrismaClient, base: string): Promise<string> {
  const root = slugify(base);
  let slug = root;
  for (let i = 2; await db.title.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${root}-${i}`;
  return slug;
}

/**
 * Slug for a private title: the name plus a random suffix, so choosing a name
 * never reveals (through "-2" suffixes) which slugs other users or drafts hold.
 */
export async function privateSlug(db: PrismaClient, base: string): Promise<string> {
  const root = slugify(base);
  for (;;) {
    const slug = `${root}-${randomBytes(4).toString("hex")}`;
    if (!(await db.title.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
}
