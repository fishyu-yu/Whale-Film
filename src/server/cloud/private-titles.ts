// Private titles: works that exist only for the user whose files they describe.
// Framework-agnostic: the Prisma client and the metadata provider are injected.
//
// A user who owns a film that is not in the published catalog can match their
// file to a metadata record (TMDB, open catalog) and get a Title that only
// they can see. The title is created with status PRIVATE and ownerUserId set
// (a CHECK constraint ties the two), carries no provider link or external id,
// uses a randomised slug and takes no provider artwork. If the work is
// already in the published catalog the files are linked to that title
// instead, so a private title never duplicates a published one.
// Administrators cannot list, open, edit or match files to these titles.
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { createPrivateTitle } from "../metadata/import";
import { kindToTitleType, MetadataError, describeMetadataError, isUsable, refKey } from "../metadata/types";
import type { MetadataProvider, MetadataRef, SearchResult } from "../metadata/types";
import { normalizeTitle } from "../media-parse";
import { parsedOf } from "../matching";
import { privateSlug } from "../slug";
import { type Actor } from "./access";
import { CloudError } from "./errors";
import { confirmOwnMatch } from "./media-review";

type Db = PrismaClient;

const ownFileWhere = (actor: Actor): Prisma.MediaFileWhereInput => ({
  source: { scope: "PRIVATE", ownerUserId: actor.id },
});

export type MetadataMatchOption = {
  provider: string;
  ref: MetadataRef;
  name: string;
  originalName: string | null;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  /** Already in the published catalog: link to it instead of creating a private title. */
  published: { titleId: string; slug: string; name: string } | null;
  /** The actor already created a private title from this record. */
  ownTitleId: string | null;
};

async function ownFiles(db: Db, actor: Actor, fileIds: string[]) {
  const ids = [...new Set(fileIds)].slice(0, 200);
  if (ids.length === 0) throw new CloudError("BAD_REQUEST", "请选择文件。");
  const files = await db.mediaFile.findMany({ where: { id: { in: ids }, ...ownFileWhere(actor) } });
  // Any id that is not the actor's own fails the whole request: nothing is revealed about it.
  if (files.length !== ids.length) throw new CloudError("NOT_FOUND", "文件不存在。");
  return files;
}

function usableProvider(provider: MetadataProvider) {
  const status = provider.status();
  if (!isUsable(status)) throw new CloudError("UNSUPPORTED", `元数据服务不可用：${status.message}`);
}

function wrap(err: unknown): never {
  if (err instanceof CloudError) throw err;
  if (err instanceof MetadataError) {
    throw new CloudError(err.code === "NOT_FOUND" ? "NOT_FOUND" : "UNSUPPORTED", describeMetadataError(err));
  }
  throw err;
}

type NameHint = { name?: string | null; originalName?: string | null; year?: number | null };

/**
 * Looks up the published title for a provider record: by provider reference,
 * TMDB id or catalog id (exact), else by the same name and a year within one
 * (catalog titles that were curated or imported without a provider link).
 * Without this a user could create a private copy of a work the site has.
 */
async function publishedFor(db: Db, providerId: string, ref: MetadataRef, hint: NameHint = {}) {
  const type = kindToTitleType(ref.kind);
  const tmdbId = providerId === "tmdb" && /^\d+$/.test(ref.id) ? Number(ref.id) : null;
  const select = { id: true, slug: true, name: true } as const;
  const exact = await db.title.findFirst({
    where: {
      status: "PUBLISHED",
      OR: [
        { metadataProvider: providerId, metadataRef: refKey(ref) },
        { externalId: refKey(ref) },
        ...(tmdbId != null ? [{ type, tmdbId }] : []),
      ],
    },
    select,
  });
  if (exact) return exact;

  const names = [hint.name, hint.originalName].filter((n): n is string => !!n).map(normalizeTitle);
  if (names.length === 0) return null;
  const pool = await db.title.findMany({
    where: {
      status: "PUBLISHED",
      type,
      ...(hint.year ? { OR: [{ year: { gte: hint.year - 1, lte: hint.year + 1 } }, { year: null }] } : {}),
    },
    select: { ...select, originalName: true },
    take: 2000,
  });
  return (
    pool.find(
      (t) =>
        names.includes(normalizeTitle(t.name)) ||
        (t.originalName != null && names.includes(normalizeTitle(t.originalName))),
    ) ?? null
  );
}

/**
 * Searches a metadata provider for a work to attach one of the actor's files
 * to. Defaults to the file's parsed name; `query` overrides it.
 */
export async function searchMetadataForOwnFile(
  db: Db,
  actor: Actor,
  provider: MetadataProvider,
  fileId: string,
  input: { query?: string; year?: number } = {},
): Promise<{ query: string; options: MetadataMatchOption[] }> {
  const [file] = await ownFiles(db, actor, [fileId]);
  usableProvider(provider);
  const parsed = parsedOf(file);
  const query = input.query?.trim().slice(0, 100) || parsed.title;
  if (!query) return { query: "", options: [] };
  const kind = parsed.kind === "episode" ? "tv" : parsed.kind === "movie" ? "movie" : "all";
  const year = input.year ?? (parsed.kind === "movie" ? parsed.year : undefined);

  let results: SearchResult[];
  try {
    let page = await provider.search({ query, kind, year });
    if (page.results.length === 0 && year) page = await provider.search({ query, kind });
    results = page.results.slice(0, 10);
  } catch (err) {
    return wrap(err);
  }

  const options = await Promise.all(
    results.map(async (r): Promise<MetadataMatchOption> => {
      const [published, own] = await Promise.all([
        publishedFor(db, provider.id, r.ref, { name: r.name, originalName: r.originalName, year: r.year }),
        db.title.findFirst({
          where: { ownerUserId: actor.id, ownerRef: `${provider.id}:${refKey(r.ref)}` },
          select: { id: true },
        }),
      ]);
      return {
        provider: provider.id,
        ref: r.ref,
        name: r.name,
        originalName: r.originalName,
        year: r.year,
        overview: r.overview,
        posterUrl: null, // provider artwork is not offered for private titles
        published: published ? { titleId: published.id, slug: published.slug, name: published.name } : null,
        ownTitleId: own?.id ?? null,
      };
    }),
  );
  return { query, options };
}

export type PrivateMatchResult = {
  titleId: string;
  /** "published": linked to the catalog title; "private": the user's own private title. */
  kind: "published" | "private";
  /** A new private title was created (false when an existing one was reused). */
  created: boolean;
  linked: number;
};

/**
 * Links the actor's files to the work behind a metadata record. Reuses the
 * published title when the catalog already has the work; otherwise creates
 * (or reuses) the actor's own private title.
 */
export async function matchOwnFilesToMetadata(
  db: Db,
  actor: Actor,
  provider: MetadataProvider,
  ref: MetadataRef,
  fileIds: string[],
): Promise<PrivateMatchResult> {
  const files = await ownFiles(db, actor, fileIds);
  usableProvider(provider);

  let meta;
  try {
    meta = await provider.getTitle(ref);
  } catch (err) {
    return wrap(err);
  }
  const published = await publishedFor(db, provider.id, ref, {
    name: meta.name.value,
    originalName: meta.originalName,
    year: meta.year,
  });
  if (published) {
    const linked = await confirmOwnMatch(db, actor, { fileIds: files.map((f) => f.id), titleId: published.id });
    return { titleId: published.id, kind: "published", created: false, linked };
  }

  let result: { titleId: string; created: boolean };
  try {
    result = await createPrivateTitle(db, provider, ref, actor.id, { seasons: true, meta });
  } catch (err) {
    return wrap(err);
  }
  try {
    const type = (await db.title.findUniqueOrThrow({ where: { id: result.titleId }, select: { type: true } })).type;
    if (type !== kindToTitleType(ref.kind)) throw new CloudError("BAD_REQUEST", "元数据类型与已有作品不一致。");
    const linked = await confirmOwnMatch(db, actor, { fileIds: files.map((f) => f.id), titleId: result.titleId });
    return { titleId: result.titleId, kind: "private", created: result.created, linked };
  } catch (err) {
    // A title created for this request that no file could be attached to is not kept.
    if (result.created) await db.title.deleteMany({ where: { id: result.titleId, ownerUserId: actor.id } });
    throw err;
  }
}

/**
 * Creates a private title from the parsed file name when no metadata provider
 * is available. Only the name and year are known; the user can still delete it.
 */
export async function matchOwnFilesToNewTitle(db: Db, actor: Actor, fileIds: string[]): Promise<PrivateMatchResult> {
  const files = await ownFiles(db, actor, fileIds);
  const parsed = parsedOf(files[0]);
  if (parsed.kind === "unknown" || !parsed.title) {
    throw new CloudError("BAD_REQUEST", "无法从文件名识别作品，请使用元数据搜索。");
  }
  const type = parsed.kind === "movie" ? "MOVIE" : "SERIES";
  const ownerRef = `name:${type}:${parsed.title.toLowerCase()}:${parsed.kind === "movie" ? (parsed.year ?? "") : ""}`;
  const existing = await db.title.findFirst({ where: { ownerUserId: actor.id, ownerRef }, select: { id: true } });
  const titleId =
    existing?.id ??
    (
      await db.title.create({
        data: {
          slug: await privateSlug(db, parsed.year ? `${parsed.title} ${parsed.year}` : parsed.title),
          type,
          name: parsed.title,
          year: parsed.year ?? null,
          status: "PRIVATE",
          owner: { connect: { id: actor.id } },
          ownerRef,
          metadataSource: "FILENAME",
        },
        select: { id: true },
      })
    ).id;
  try {
    const linked = await confirmOwnMatch(db, actor, { fileIds: files.map((f) => f.id), titleId });
    return { titleId, kind: "private", created: !existing, linked };
  } catch (err) {
    if (!existing) await db.title.deleteMany({ where: { id: titleId, ownerUserId: actor.id } });
    throw err;
  }
}

export type OwnPrivateTitle = {
  id: string;
  slug: string;
  name: string;
  year: number | null;
  type: "MOVIE" | "SERIES";
  fileCount: number;
};

/** The actor's private titles, including ones that currently have no file attached. */
export async function listOwnPrivateTitles(db: Db, actor: Actor): Promise<OwnPrivateTitle[]> {
  const rows = await db.title.findMany({
    where: { status: "PRIVATE", ownerUserId: actor.id },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: {
      id: true,
      slug: true,
      name: true,
      year: true,
      type: true,
      _count: { select: { files: { where: ownFileWhere(actor) } } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    year: r.year,
    type: r.type,
    fileCount: r._count.files,
  }));
}

/**
 * Deletes one of the actor's private titles. Its files stay in the index and
 * go back to the review queue; favourites and watch progress of the title are
 * removed with it. Somebody else's title (or a published one) is "not found".
 */
export async function deleteOwnPrivateTitle(db: Db, actor: Actor, titleId: string): Promise<void> {
  const title = await db.title.findFirst({
    where: { id: titleId, status: "PRIVATE", ownerUserId: actor.id },
    select: { id: true },
  });
  if (!title) throw new CloudError("NOT_FOUND", "作品不存在。");
  await db.mediaFile.updateMany({
    where: { titleId: title.id },
    data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW", matchScore: null },
  });
  await db.title.delete({ where: { id: title.id } });
}
