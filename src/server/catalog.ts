import "server-only";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import {
  buildFacets,
  buildTitleWhere,
  channelWhere,
  firstSortedIds,
  relatedTitles,
  toCatalogItem,
  type CatalogFilters,
  type Channel,
} from "./catalog-filters";
import { libraryWhere, playableFilesWhere } from "./cloud/catalog-resolver";
import { visibleTitleWhere } from "./title-access";

// Read-side queries for the public site. Only PUBLISHED titles are visible,
// plus a signed-in viewer's own private titles where a function takes a
// viewerId (see ./title-access.ts). Without a viewer id a private title can
// never be returned.

export const cardSelect = {
  id: true,
  slug: true,
  name: true,
  originalName: true,
  type: true,
  isAnime: true,
  year: true,
  genres: true,
  countries: true,
  language: true,
  director: true,
  runtimeMin: true,
  posterUrl: true,
  backdropUrl: true,
  logoUrl: true,
  overview: true,
  sortOrder: true,
} satisfies Prisma.TitleSelect;

export type TitleCard = Prisma.TitleGetPayload<{ select: typeof cardSelect }>;

const MAX_RESULTS = 500;

// Sorts every matching title before limiting: the sort keys are small, and
// the "title" order uses zh-CN collation, which the database cannot match.
export async function listTitles(filters: CatalogFilters = {}, viewerId?: string | null): Promise<TitleCard[]> {
  const where: Prisma.TitleWhereInput = {
    AND: [buildTitleWhere(filters, viewerId), libraryWhere(filters.lib ?? "all", viewerId)],
  };
  const keys = await db.title.findMany({ where, select: { id: true, name: true, year: true, sortOrder: true } });
  const ids = firstSortedIds(keys, filters.sort, MAX_RESULTS);
  const rows = await db.title.findMany({ where: { AND: [where, { id: { in: ids } }] }, select: cardSelect });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export async function countPublished(viewerId?: string | null): Promise<number> {
  return db.title.count({ where: visibleTitleWhere(viewerId) });
}

export async function listShelf(channel: Channel, take = 30, viewerId?: string | null): Promise<TitleCard[]> {
  const rows = await db.title.findMany({
    where: { AND: [visibleTitleWhere(viewerId), channelWhere(channel)] },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    take,
    select: cardSelect,
  });
  return rows;
}

export async function getFacets(viewerId?: string | null) {
  const rows = await db.title.findMany({
    where: visibleTitleWhere(viewerId),
    select: { genres: true, countries: true, language: true },
  });
  return buildFacets(rows);
}

/** Spotlight titles: featured ones with a backdrop, falling back to any title with a backdrop. */
export async function getSpotlight(take = 7): Promise<TitleCard[]> {
  const featured = await db.title.findMany({
    where: { status: "PUBLISHED", featured: true },
    orderBy: [{ sortOrder: "asc" }],
    take,
    select: cardSelect,
  });
  if (featured.length) return featured;
  return db.title.findMany({
    where: { status: "PUBLISHED", backdropUrl: { not: null } },
    orderBy: [{ sortOrder: "asc" }],
    take,
    select: cardSelect,
  });
}

/** Playable counts are per viewer: shared GLOBAL sources plus the viewer's own PRIVATE ones. */
export async function getTitleBySlug(slug: string, viewerId?: string | null) {
  const files = playableFilesWhere(viewerId);
  return db.title.findFirst({
    where: { AND: [{ slug }, visibleTitleWhere(viewerId)] },
    include: {
      seasons: {
        orderBy: { number: "asc" },
        include: {
          episodes: {
            orderBy: { number: "asc" },
            include: { _count: { select: { files: { where: files } } } },
          },
        },
      },
      _count: { select: { files: { where: files } } },
    },
  });
}

export type TitleDetail = NonNullable<Awaited<ReturnType<typeof getTitleBySlug>>>;

export function isPlayable(t: TitleDetail): boolean {
  return t._count.files > 0;
}

export async function getRelated(
  t: { id: string; genres: string[]; director: string | null },
  take = 4,
  viewerId?: string | null,
) {
  const pool = await db.title.findMany({
    where: {
      AND: [
        visibleTitleWhere(viewerId),
        { id: { not: t.id } },
        { OR: [{ genres: { hasSome: t.genres } }, { director: t.director }] },
      ],
    },
    select: cardSelect,
    take: 200,
  });
  return relatedTitles(t, pool, take);
}

/** Titles the user has watched, newest first, one entry per title. */
export async function getHistory(userId: string, take = 200) {
  const rows = await db.watchProgress.findMany({
    where: { userId, title: visibleTitleWhere(userId) },
    orderBy: { updatedAt: "desc" },
    take: take * 3,
    include: {
      title: { select: cardSelect },
      episode: { select: { id: true, number: true, name: true, season: { select: { number: true } } } },
    },
  });
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.titleId) ? false : (seen.add(r.titleId), true))).slice(0, take);
}

export async function getWatchedIds(userId: string): Promise<Set<string>> {
  const rows = await db.watchProgress.findMany({ where: { userId }, select: { titleId: true }, distinct: ["titleId"] });
  return new Set(rows.map((r) => r.titleId));
}

export async function getFavorites(userId: string) {
  const rows = await db.favorite.findMany({
    where: { userId, title: visibleTitleWhere(userId) },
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

/** Full catalog in the shape of the original static frontend's catalog.json. */
export async function getCatalogJson() {
  const rows = await db.title.findMany({
    where: { status: "PUBLISHED" },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: { _count: { select: { files: { where: playableFilesWhere(null) } } } },
  });
  return { version: 1, curated: true, items: rows.map((t) => toCatalogItem(t, t._count.files > 0)) };
}
