// Who may see which Title. Pure functions, no I/O.
//
// A published title is visible to everybody. A PRIVATE title (status PRIVATE,
// ownerUserId set) was created from one user's own cloud files and is visible
// to that user only, and only while it still has one of their files attached.
// Because the status is not PUBLISHED, every query that asks for published
// titles excludes private ones without having to know about them; queries
// that serve a signed-in viewer add the viewer's own titles with
// `visibleTitleWhere(viewerId)`. Administrator lists never include them
// (`PUBLIC_CATALOG_ONLY`).
import type { Prisma } from "@/generated/prisma/client";

const PUBLISHED = { status: "PUBLISHED" } as const satisfies Prisma.TitleWhereInput;

/** The viewer's own private titles that still have a file in one of their PRIVATE sources. */
export function ownPrivateTitleWhere(viewerId: string): Prisma.TitleWhereInput {
  return {
    status: "PRIVATE",
    ownerUserId: viewerId,
    files: { some: { source: { scope: "PRIVATE", ownerUserId: viewerId } } },
  };
}

/** Published titles, plus the viewer's own private ones when a viewer is given. */
export function visibleTitleWhere(viewerId?: string | null): Prisma.TitleWhereInput {
  return viewerId ? { OR: [PUBLISHED, ownPrivateTitleWhere(viewerId)] } : PUBLISHED;
}

/**
 * Titles a user may link their own files to: published ones and their own
 * private titles (even while no file is attached yet).
 */
export function matchableTitleWhere(userId: string): Prisma.TitleWhereInput {
  return { OR: [PUBLISHED, { status: "PRIVATE", ownerUserId: userId }] };
}

/** Administrator views (title list, dashboards, metadata tools) never list somebody's private titles. */
export const PUBLIC_CATALOG_ONLY = { ownerUserId: null } as const satisfies Prisma.TitleWhereInput;

/** Can this viewer see this title at all? (Same rule as `visibleTitleWhere`, for already loaded rows.) */
export function canSeeTitle(
  title: { status: string; ownerUserId: string | null },
  viewerId: string | null | undefined,
): boolean {
  if (title.status === "PUBLISHED") return title.ownerUserId === null;
  return title.status === "PRIVATE" && !!viewerId && title.ownerUserId === viewerId;
}
