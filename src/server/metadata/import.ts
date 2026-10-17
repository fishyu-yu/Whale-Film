// Metadata import, link and sync. Framework-agnostic: the Prisma client and the
// provider are injected so scripts and integration tests can use it.
import type { Prisma, PrismaClient, Title } from "@/generated/prisma/client";
import { normalizeTitle } from "../media-parse";
import { privateSlug, uniqueSlug } from "../slug";
import {
  addOverrides,
  buildSnapshot,
  episodeSource,
  isEmptyValue,
  mergeEpisode,
  mergeSeason,
  mergeTitle,
  sameValue,
  seasonSource,
  sourceValues,
  TITLE_FIELDS,
  type FieldValues,
  type MetadataSnapshot,
  type TitleField,
} from "./merge";
import {
  describeMetadataError,
  kindToTitleType,
  MetadataError,
  parseRef,
  refKey,
  type MetadataProvider,
  type MetadataRef,
  type MetadataTitle,
} from "./types";

type Db = PrismaClient;

export class MetadataConflictError extends Error {
  constructor(
    message: string,
    readonly titleId: string,
  ) {
    super(message);
    this.name = "MetadataConflictError";
  }
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/** TMDB id column value for a ref, or null for other providers. */
const tmdbIdFor = (provider: string, ref: MetadataRef) =>
  provider === "tmdb" && /^\d+$/.test(ref.id) ? Number(ref.id) : null;

function currentValues(t: Title): FieldValues {
  const out: FieldValues = {};
  for (const f of TITLE_FIELDS) out[f] = (t as Record<string, unknown>)[f];
  return out;
}

function displayData(values: FieldValues): Prisma.TitleUpdateInput {
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    data[k] = k === "cast" || k === "externalIds" ? json(v) : v;
  }
  return data as Prisma.TitleUpdateInput;
}

// ---------------------------------------------------------------- duplicates

export type DuplicateCheck = {
  /** Title already linked to this provider record. */
  linked: Pick<Title, "id" | "name" | "year" | "status"> | null;
  /** Unlinked titles that are probably the same work. */
  likely: Pick<Title, "id" | "name" | "originalName" | "year" | "status" | "metadataProvider">[];
};

export async function findDuplicates(
  db: Db,
  providerId: string,
  ref: MetadataRef,
  hint?: { name?: string | null; originalName?: string | null; year?: number | null },
): Promise<DuplicateCheck> {
  const type = kindToTitleType(ref.kind);
  const tmdbId = tmdbIdFor(providerId, ref);
  const select = { id: true, name: true, year: true, status: true } as const;
  const linked =
    (await db.title.findFirst({
      where: { metadataProvider: providerId, metadataRef: refKey(ref), ownerUserId: null },
      select,
    })) ?? (tmdbId != null ? await db.title.findFirst({ where: { type, tmdbId, ownerUserId: null }, select }) : null);

  const names = [hint?.name, hint?.originalName].filter((n): n is string => !!n).map(normalizeTitle);
  const pool = await db.title.findMany({
    where: {
      type,
      // Administrator duplicate check: never look into somebody's private titles.
      ownerUserId: null,
      id: linked ? { not: linked.id } : undefined,
      OR: [
        // Catalog imports keep the original "movie:<id>" ids in externalId.
        { externalId: refKey(ref) },
        ...(names.length === 0
          ? []
          : hint?.year
            ? [{ year: { gte: hint.year - 1, lte: hint.year + 1 } }, { year: null }]
            : [{}]),
      ],
    },
    select: {
      id: true,
      name: true,
      originalName: true,
      year: true,
      status: true,
      metadataProvider: true,
      externalId: true,
    },
    take: 2000,
  });
  const likely = pool
    .filter(
      (t) =>
        t.externalId === refKey(ref) ||
        names.includes(normalizeTitle(t.name)) ||
        (t.originalName != null && names.includes(normalizeTitle(t.originalName))),
    )
    .map((t) => ({
      id: t.id,
      name: t.name,
      originalName: t.originalName,
      year: t.year,
      status: t.status,
      metadataProvider: t.metadataProvider,
    }))
    .slice(0, 10);
  return { linked, likely };
}

// ---------------------------------------------------------------- import / link

export type ImportOptions = { images: boolean; seasons: boolean };

/** Creates a DRAFT title from provider metadata. Idempotent per provider record. */
export async function importTitle(
  db: Db,
  provider: MetadataProvider,
  ref: MetadataRef,
  opts: ImportOptions,
): Promise<{ titleId: string; created: boolean }> {
  const existing = await findDuplicates(db, provider.id, ref);
  if (existing.linked) return { titleId: existing.linked.id, created: false };

  const meta = await provider.getTitle(ref);
  const source = sourceValues(meta);
  const { data } = mergeTitle({}, source, [], { images: opts.images });
  const name = (data.name as string | undefined) ?? meta.originalName ?? `${ref.kind}:${ref.id}`;

  let titleId: string;
  try {
    const created = await db.title.create({
      data: {
        ...(displayData(data) as Prisma.TitleCreateInput),
        name,
        slug: await uniqueSlug(
          db,
          meta.year ? `${meta.originalName ?? name} ${meta.year}` : (meta.originalName ?? name),
        ),
        type: kindToTitleType(ref.kind),
        status: "DRAFT",
        metadataSource: "PROVIDER",
        metadataProvider: provider.id,
        metadataRef: refKey(ref),
        tmdbId: tmdbIdFor(provider.id, ref),
        metadataLanguage: meta.requestedLanguage,
        metadataSyncedAt: new Date(),
        metadataSnapshot: json(buildSnapshot(meta, opts.images)),
      },
      select: { id: true },
    });
    titleId = created.id;
  } catch (err) {
    // Concurrent import of the same record: the unique keys win, reuse it.
    if ((err as { code?: string }).code === "P2002") {
      const again = await findDuplicates(db, provider.id, ref);
      if (again.linked) return { titleId: again.linked.id, created: false };
    }
    throw err;
  }

  if (opts.seasons && ref.kind === "tv") await syncSeasons(db, provider, titleId, meta, opts.images);
  return { titleId, created: true };
}

/** Key stored in Title.ownerRef: the provider and record a user picked for a private title. */
export const ownerRefKey = (providerId: string, ref: MetadataRef) => `${providerId}:${refKey(ref)}`;

/**
 * Creates a PRIVATE title for one user from provider metadata, or returns the
 * one that user already created from the same record. Nothing here touches
 * the published catalog: the title carries no provider link, tmdb id or
 * external id (so the catalog's unique keys cannot collide), gets a randomised
 * slug, and takes no provider artwork (an administrator's rights decision).
 */
export async function createPrivateTitle(
  db: Db,
  provider: MetadataProvider,
  ref: MetadataRef,
  ownerUserId: string,
  opts: { seasons: boolean; /** Already fetched record, saves a provider call. */ meta?: MetadataTitle },
): Promise<{ titleId: string; created: boolean }> {
  const ownerRef = ownerRefKey(provider.id, ref);
  const existing = await db.title.findFirst({ where: { ownerUserId, ownerRef }, select: { id: true } });
  if (existing) return { titleId: existing.id, created: false };

  const meta = opts.meta ?? (await provider.getTitle(ref));
  const { data } = mergeTitle({}, sourceValues(meta), [], { images: false });
  const name = (data.name as string | undefined) ?? meta.originalName ?? `${ref.kind}:${ref.id}`;
  let titleId: string;
  try {
    const created = await db.title.create({
      data: {
        ...(displayData(data) as Prisma.TitleCreateInput),
        name,
        slug: await privateSlug(
          db,
          meta.year ? `${meta.originalName ?? name} ${meta.year}` : (meta.originalName ?? name),
        ),
        type: kindToTitleType(ref.kind),
        status: "PRIVATE",
        owner: { connect: { id: ownerUserId } },
        ownerRef,
        metadataSource: "PROVIDER",
        metadataLanguage: meta.requestedLanguage,
        metadataSyncedAt: new Date(),
      },
      select: { id: true },
    });
    titleId = created.id;
  } catch (err) {
    // The same user created it concurrently: reuse that one.
    if ((err as { code?: string }).code === "P2002") {
      const again = await db.title.findFirst({ where: { ownerUserId, ownerRef }, select: { id: true } });
      if (again) return { titleId: again.id, created: false };
    }
    throw err;
  }
  if (opts.seasons && ref.kind === "tv") await syncSeasons(db, provider, titleId, meta, false);
  return { titleId, created: true };
}

/**
 * Links an existing title to a provider record. Fields listed in `apply` take
 * the provider value; every other field that differs is locked as an override
 * so later syncs keep the current value.
 */
export async function linkTitle(
  db: Db,
  provider: MetadataProvider,
  ref: MetadataRef,
  titleId: string,
  opts: { apply: TitleField[]; images: boolean; seasons: boolean },
): Promise<{ changed: TitleField[] }> {
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId } });
  if (title.type !== kindToTitleType(ref.kind)) {
    throw new MetadataConflictError("作品类型与元数据类型不一致（电影 / 剧集）", titleId);
  }
  const dup = await findDuplicates(db, provider.id, ref);
  if (dup.linked && dup.linked.id !== titleId) {
    throw new MetadataConflictError(`该元数据已关联到《${dup.linked.name}》`, dup.linked.id);
  }

  const meta = await provider.getTitle(ref);
  const source = sourceValues(meta);
  const current = currentValues(title);
  const apply = new Set(opts.apply);
  const data: FieldValues = {};
  const locked: TitleField[] = [];
  for (const f of TITLE_FIELDS) {
    const src = source[f];
    if (isEmptyValue(src) || sameValue(current[f], src)) continue;
    if (!opts.images && (f === "posterUrl" || f === "backdropUrl")) continue;
    if (apply.has(f)) data[f] = src;
    else if (!isEmptyValue(current[f])) locked.push(f);
  }

  await db.title.update({
    where: { id: titleId },
    data: {
      ...displayData(data),
      metadataSource: "PROVIDER",
      metadataProvider: provider.id,
      metadataRef: refKey(ref),
      tmdbId: tmdbIdFor(provider.id, ref),
      metadataLanguage: meta.requestedLanguage,
      metadataSyncedAt: new Date(),
      metadataSyncError: null,
      metadataOverrides: addOverrides(title.metadataOverrides, locked),
      metadataSnapshot: json(buildSnapshot(meta, opts.images)),
    },
  });
  if (opts.seasons && ref.kind === "tv") await syncSeasons(db, provider, titleId, meta, opts.images);
  return { changed: Object.keys(data) as TitleField[] };
}

/** Removes the provider link; display values and media mappings stay. */
export async function unlinkTitle(db: Db, titleId: string) {
  await db.title.update({
    where: { id: titleId },
    data: {
      metadataProvider: null,
      metadataRef: null,
      tmdbId: null,
      metadataSyncError: null,
      metadataSource: "MANUAL",
    },
  });
}

// ---------------------------------------------------------------- sync

export type SyncTitleResult = { changed: TitleField[]; skippedOverrides: TitleField[]; episodes: number };

/** Refreshes one linked title. Never deletes seasons, episodes or file mappings. */
export async function syncTitle(db: Db, provider: MetadataProvider, titleId: string): Promise<SyncTitleResult> {
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId } });
  const ref = title.metadataRef ? parseRef(title.metadataRef) : null;
  if (!ref || title.metadataProvider !== provider.id) {
    throw new MetadataError("作品未关联该元数据提供方", "NOT_FOUND");
  }
  try {
    const meta = await provider.getTitle(ref);
    const snapshot = title.metadataSnapshot as Partial<MetadataSnapshot> | null;
    const images = snapshot?._images ?? false;
    const result = mergeTitle(currentValues(title), sourceValues(meta), title.metadataOverrides, { images });
    await db.title.update({
      where: { id: titleId },
      data: {
        ...displayData(result.data),
        metadataLanguage: meta.requestedLanguage,
        metadataSyncedAt: new Date(),
        metadataSyncError: null,
        metadataSnapshot: json(buildSnapshot(meta, images)),
      },
    });
    const episodes = ref.kind === "tv" ? (await syncSeasons(db, provider, titleId, meta, images)).episodes : 0;
    return { changed: result.changed, skippedOverrides: result.skippedOverrides, episodes };
  } catch (err) {
    await db.title.update({ where: { id: titleId }, data: { metadataSyncError: describeMetadataError(err) } });
    throw err;
  }
}

/**
 * Creates missing seasons/episodes and refreshes non-overridden fields.
 * Season 0 (specials) is only refreshed when it already exists locally.
 */
export async function syncSeasons(
  db: Db,
  provider: MetadataProvider,
  titleId: string,
  meta: MetadataTitle,
  images: boolean,
): Promise<{ seasons: number; episodes: number }> {
  const local = await db.season.findMany({ where: { titleId }, include: { episodes: true } });
  let seasons = 0;
  let episodes = 0;
  for (const summary of meta.seasons) {
    const existing = local.find((s) => s.number === summary.number);
    if (summary.number === 0 && !existing) continue;
    const season = await provider.getSeason(meta.ref, summary.number, { originalLanguage: meta.originalLanguageCode });
    const src = seasonSource(season, images);
    const row = existing
      ? await db.season.update({
          where: { id: existing.id },
          data: { ...mergeSeason(existing, src, existing.metadataOverrides), tmdbId: season.providerId },
          include: { episodes: true },
        })
      : await db.season.create({
          data: {
            titleId,
            number: summary.number,
            ...(mergeSeason({}, src, []) as object),
            tmdbId: season.providerId,
          },
          include: { episodes: true },
        });
    seasons++;
    for (const ep of season.episodes) {
      const e = row.episodes.find((x) => x.number === ep.number);
      const epSrc = episodeSource(ep, images);
      if (e) {
        const data = mergeEpisode(e, epSrc, e.metadataOverrides);
        if (Object.keys(data).length || e.tmdbId !== ep.providerId) {
          await db.episode.update({ where: { id: e.id }, data: { ...data, tmdbId: ep.providerId } });
        }
      } else {
        await db.episode.create({
          data: {
            seasonId: row.id,
            number: ep.number,
            ...(mergeEpisode({}, epSrc, []) as object),
            tmdbId: ep.providerId,
          },
        });
      }
      episodes++;
    }
  }
  return { seasons, episodes };
}

/** Removes a field from the override list and restores the stored source value. */
export async function releaseOverride(db: Db, titleId: string, field: TitleField) {
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId } });
  const snapshot = (title.metadataSnapshot ?? {}) as Partial<MetadataSnapshot>;
  const overrides = title.metadataOverrides.filter((f) => f !== field);
  const value = snapshot[field];
  const imageBlocked = (field === "posterUrl" || field === "backdropUrl") && !snapshot._images;
  await db.title.update({
    where: { id: titleId },
    data: {
      metadataOverrides: overrides,
      ...(isEmptyValue(value) || imageBlocked ? {} : displayData({ [field]: value })),
    },
  });
}

/** Turns provider artwork on or off for a linked title (admin confirmation of image rights). */
export async function setProviderImages(db: Db, titleId: string, images: boolean) {
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId } });
  const snapshot = title.metadataSnapshot as Partial<MetadataSnapshot> | null;
  if (!snapshot) return;
  const data: FieldValues = {};
  if (images) {
    for (const f of ["posterUrl", "backdropUrl"] as const) {
      if (!title.metadataOverrides.includes(f) && !isEmptyValue(snapshot[f])) data[f] = snapshot[f];
    }
  }
  await db.title.update({
    where: { id: titleId },
    data: { ...displayData(data), metadataSnapshot: json({ ...snapshot, _images: images }) },
  });
}

// ---------------------------------------------------------------- batch

/** Runs a MetadataSyncJob: refreshes each title in turn, recording failures per title. */
export async function runMetadataSyncJob(db: Db, jobId: string, provider: MetadataProvider) {
  const queued = await db.metadataSyncJob.findUniqueOrThrow({ where: { id: jobId } });
  const job = await db.metadataSyncJob.update({
    where: { id: jobId },
    data: { status: "RUNNING", startedAt: new Date(), total: queued.titleIds.length },
  });
  const errors: { titleId: string; name: string; error: string }[] = [];
  let succeeded = 0;
  try {
    for (const titleId of job.titleIds) {
      const t = await db.title.findUnique({ where: { id: titleId }, select: { name: true } });
      if (!t) continue;
      try {
        await syncTitle(db, provider, titleId);
        succeeded++;
      } catch (err) {
        errors.push({ titleId, name: t.name, error: describeMetadataError(err) });
        // Authorisation problems affect every title: stop early.
        if (
          err instanceof MetadataError &&
          ["AUTH", "NOT_CONFIGURED", "BLOCKED_BY_EXTERNAL_AUTHORIZATION"].includes(err.code)
        ) {
          throw err;
        }
      }
      await db.metadataSyncJob.update({
        where: { id: jobId },
        data: { succeeded, failed: errors.length, errors: json(errors) },
      });
    }
    await db.metadataSyncJob.update({
      where: { id: jobId },
      data: {
        status: errors.length && !succeeded ? "FAILED" : "SUCCEEDED",
        finishedAt: new Date(),
        succeeded,
        failed: errors.length,
        errors: json(errors),
      },
    });
  } catch (err) {
    await db.metadataSyncJob.update({
      where: { id: jobId },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        error: describeMetadataError(err),
        succeeded,
        failed: errors.length,
        errors: json(errors),
      },
    });
  }
}
