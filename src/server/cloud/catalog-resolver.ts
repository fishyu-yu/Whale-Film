// CatalogResolver: one card per work, whoever can play it.
//
// A Title is the work; media files are only playback sources attached to it.
// The same film in the administrator's library and in two users' drives is
// still one Title, so the catalog never duplicates posters. What differs per
// viewer is which sources are attached to *their* view of the work, and that
// is decided by the source filters in ./access.ts. Matching two files to the
// same TMDB id never merges anybody's file permissions.
import type { Prisma } from "@/generated/prisma/client";
import { visibleSourceWhere } from "./access";

export type LibraryView = "all" | "global" | "mine";
export const LIBRARY_VIEWS: LibraryView[] = ["all", "global", "mine"];
export const LIBRARY_NAMES: Record<LibraryView, string> = { all: "全部影视", global: "全局影视库", mine: "我的影视库" };

export function parseLibraryView(v: string | undefined | null): LibraryView {
  return LIBRARY_VIEWS.includes(v as LibraryView) ? (v as LibraryView) : "all";
}

/**
 * Title filter for a library view.
 *  all    every published work (de-duplicated by construction)
 *  global works with at least one file in a shared GLOBAL source
 *  mine   works with at least one file in the viewer's own PRIVATE sources
 */
export function libraryWhere(view: LibraryView, viewerId: string | null | undefined): Prisma.TitleWhereInput {
  if (view === "all") return {};
  if (view === "global") {
    return { files: { some: { missing: false, source: { scope: "GLOBAL", enabled: true, sharedPlayback: true } } } };
  }
  if (!viewerId) return { id: { in: [] } };
  return { files: { some: { source: { scope: "PRIVATE", ownerUserId: viewerId } } } };
}

/** Counts a viewer's playable files: present, enabled, and authorised for them. */
export function playableFilesWhere(viewerId: string | null | undefined): Prisma.MediaFileWhereInput {
  return { missing: false, source: { AND: [visibleSourceWhere(viewerId), { enabled: true }] } };
}
