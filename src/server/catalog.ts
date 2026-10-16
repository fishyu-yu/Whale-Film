import "server-only";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

// Read-side queries for the public site. Only PUBLISHED titles are visible.

export const cardSelect = {
  id: true,
  slug: true,
  name: true,
  type: true,
  isAnime: true,
  year: true,
  genres: true,
  posterUrl: true,
  backdropUrl: true,
  overview: true,
} satisfies Prisma.TitleSelect;

export type TitleCard = Prisma.TitleGetPayload<{ select: typeof cardSelect }>;

export type Browse = {
  type?: "MOVIE" | "SERIES";
  anime?: boolean;
  q?: string;
  genre?: string;
  year?: number;
  sort?: "new" | "year" | "name";
  take?: number;
};

export async function listTitles(opts: Browse = {}): Promise<TitleCard[]> {
  const where: Prisma.TitleWhereInput = { status: "PUBLISHED" };
  if (opts.type) where.type = opts.type;
  if (opts.anime) where.isAnime = true;
  if (opts.genre) where.genres = { has: opts.genre };
  if (opts.year) where.year = opts.year;
  if (opts.q) {
    where.OR = [
      { name: { contains: opts.q, mode: "insensitive" } },
      { originalName: { contains: opts.q, mode: "insensitive" } },
      { overview: { contains: opts.q, mode: "insensitive" } },
    ];
  }
  const orderBy: Prisma.TitleOrderByWithRelationInput[] =
    opts.sort === "name"
      ? [{ name: "asc" }]
      : opts.sort === "year"
        ? [{ year: "desc" }, { name: "asc" }]
        : [{ publishedAt: "desc" }, { name: "asc" }];
  return db.title.findMany({ where, orderBy, take: opts.take ?? 120, select: cardSelect });
}

export async function listGenres(): Promise<string[]> {
  const rows = await db.title.findMany({ where: { status: "PUBLISHED" }, select: { genres: true } });
  return [...new Set(rows.flatMap((r) => r.genres))].sort((a, b) => a.localeCompare(b));
}

export async function getTitleBySlug(slug: string) {
  const title = await db.title.findFirst({
    where: { slug, status: "PUBLISHED" },
    include: {
      seasons: {
        orderBy: { number: "asc" },
        include: {
          episodes: {
            orderBy: { number: "asc" },
            include: { _count: { select: { files: { where: { missing: false, source: { enabled: true } } } } } },
          },
        },
      },
      _count: { select: { files: { where: { missing: false, episodeId: null, source: { enabled: true } } } } },
    },
  });
  return title;
}

export type TitleDetail = NonNullable<Awaited<ReturnType<typeof getTitleBySlug>>>;

export async function getFeatured(): Promise<TitleCard | null> {
  return db.title.findFirst({
    where: { status: "PUBLISHED" },
    orderBy: [{ publishedAt: "desc" }],
    select: cardSelect,
  });
}

export async function getContinueWatching(userId: string, take = 20) {
  const rows = await db.watchProgress.findMany({
    where: { userId, completed: false, positionSec: { gt: 5 }, title: { status: "PUBLISHED" } },
    orderBy: { updatedAt: "desc" },
    take: take * 2,
    include: {
      title: { select: cardSelect },
      episode: { select: { id: true, number: true, name: true, season: { select: { number: true } } } },
    },
  });
  // One entry per title (the most recent episode).
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.titleId) ? false : (seen.add(r.titleId), true))).slice(0, take);
}

export async function getHistory(userId: string, take = 100) {
  return db.watchProgress.findMany({
    where: { userId, title: { status: "PUBLISHED" } },
    orderBy: { updatedAt: "desc" },
    take,
    include: {
      title: { select: cardSelect },
      episode: { select: { id: true, number: true, name: true, season: { select: { number: true } } } },
    },
  });
}

export async function getFavorites(userId: string) {
  const rows = await db.favorite.findMany({
    where: { userId, title: { status: "PUBLISHED" } },
    orderBy: { createdAt: "desc" },
    include: { title: { select: cardSelect } },
  });
  return rows.map((r) => r.title);
}

export async function isFavorite(userId: string, titleId: string) {
  return !!(await db.favorite.findUnique({
    where: { userId_titleId: { userId, titleId } },
    select: { titleId: true },
  }));
}

export async function getProgressFor(userId: string, titleId: string) {
  return db.watchProgress.findMany({ where: { userId, titleId } });
}
