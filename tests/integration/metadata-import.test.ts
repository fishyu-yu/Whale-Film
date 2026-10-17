import { afterAll, describe, expect, it } from "vitest";
import { importAndMatch } from "@/server/matching";
import {
  findDuplicates,
  importTitle,
  linkTitle,
  MetadataConflictError,
  releaseOverride,
  runMetadataSyncJob,
  setProviderImages,
  syncTitle,
} from "@/server/metadata/import";
import { addOverrides, editedFields } from "@/server/metadata/merge";
import { openMoviesProvider } from "@/server/metadata/open-movies";
import type { MetadataSeason } from "@/server/metadata/types";
import { connect, DB_URL, fakeTmdb, metaTitle, RUN } from "./helpers";

const ID = 990_000 + Math.floor(Math.random() * 9_000);

describe.skipIf(!DB_URL)("metadata import and sync (PostgreSQL)", () => {
  const db = connect();
  const created = new Set<string>();

  afterAll(async () => {
    await db.mediaSource.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.title.deleteMany({ where: { OR: [{ id: { in: [...created] } }, { name: { startsWith: RUN } }] } });
    await db.metadataSyncJob.deleteMany({ where: { provider: "tmdb", titleIds: { hasSome: [...created] } } });
    await db.$disconnect();
  });

  const movie = metaTitle({
    ref: { kind: "movie", id: String(ID) },
    name: `${RUN} 港口灯火`,
    originalName: `${RUN} Harbour Lights`,
    overview: { value: "中文简介", language: "zh-CN" },
    year: 2021,
    genres: ["剧情"],
    posterUrl: "https://image.tmdb.org/t/p/w500/p.jpg",
  });
  // Same numeric id as the movie, different kind: must be a different title.
  const show = metaTitle({
    ref: { kind: "tv", id: String(ID) },
    name: `${RUN} 夜渡`,
    year: 2019,
    seasons: [
      { number: 0, name: "特别篇", overview: null, airDate: null, episodeCount: 1, posterUrl: null, providerId: 1 },
      { number: 1, name: null, overview: null, airDate: null, episodeCount: 2, posterUrl: null, providerId: 2 },
    ],
  });
  const season1: MetadataSeason = {
    number: 1,
    name: { value: null, language: null },
    overview: { value: null, language: null },
    airDate: "2019-01-01",
    posterUrl: null,
    providerId: 2,
    episodes: [1, 2].map((n) => ({
      number: n,
      name: { value: `第${n}夜`, language: "zh-CN" },
      overview: { value: n === 1 ? "第一晚" : null, language: n === 1 ? "zh-CN" : null },
      airDate: null,
      runtimeMin: 44,
      stillUrl: null,
      providerId: 100 + n,
    })),
  };
  const provider = fakeTmdb({ titles: [movie, show], seasons: { [`tv:${ID}/1`]: season1 } });

  it("imports once per (type, TMDB id) and keeps movie and tv ids apart", async () => {
    const a = await importTitle(db, provider, movie.ref, { images: false, seasons: true });
    const b = await importTitle(db, provider, movie.ref, { images: false, seasons: true });
    created.add(a.titleId);
    expect(a.created).toBe(true);
    expect(b).toEqual({ titleId: a.titleId, created: false });
    const t = await db.title.findUniqueOrThrow({ where: { id: a.titleId } });
    expect(t).toMatchObject({
      type: "MOVIE",
      tmdbId: ID,
      metadataProvider: "tmdb",
      metadataRef: `movie:${ID}`,
      status: "DRAFT",
      name: movie.name.value,
      posterUrl: null, // images not confirmed
    });

    const tv = await importTitle(db, provider, show.ref, { images: false, seasons: true });
    created.add(tv.titleId);
    expect(tv.created).toBe(true);
    expect(tv.titleId).not.toBe(a.titleId);
    const dup = await findDuplicates(db, "tmdb", movie.ref, { name: movie.name.value });
    expect(dup.linked?.id).toBe(a.titleId);
  });

  it("imports seasons and episodes, skipping unknown specials, without duplicates on re-sync", async () => {
    const { titleId } = await importTitle(db, provider, show.ref, { images: false, seasons: true });
    const read = () =>
      db.season.findMany({ where: { titleId }, include: { episodes: { orderBy: { number: "asc" } } } });
    let seasons = await read();
    expect(seasons.map((s) => s.number)).toEqual([1]);
    expect(seasons[0].episodes.map((e) => [e.number, e.name, e.tmdbId])).toEqual([
      [1, "第1夜", 101],
      [2, "第2夜", 102],
    ]);
    await syncTitle(db, provider, titleId);
    await syncTitle(db, provider, titleId);
    seasons = await read();
    expect(seasons).toHaveLength(1);
    expect(seasons[0].episodes).toHaveLength(2);
  });

  it("never overwrites administrator edits and never blanks existing data", async () => {
    const { titleId } = await importTitle(db, provider, movie.ref, { images: false, seasons: false });
    const before = await db.title.findUniqueOrThrow({ where: { id: titleId } });
    const edit = { name: `${RUN} 管理员命名`, overview: before.overview };
    const fields = editedFields(before, edit);
    expect(fields).toEqual(["name"]);
    await db.title.update({
      where: { id: titleId },
      data: { ...edit, metadataOverrides: addOverrides(before.metadataOverrides, fields), runtimeMin: 99 },
    });

    // Upstream changes: new name, overview removed, runtime added.
    provider.calls = 0;
    const changed = fakeTmdb({
      titles: [
        {
          ...movie,
          name: { value: "新名字", language: "zh-CN" },
          overview: { value: null, language: null },
          runtimeMin: 120,
        },
      ],
    });
    const r = await syncTitle(db, changed, titleId);
    expect(r.skippedOverrides).toEqual(["name"]);
    const after = await db.title.findUniqueOrThrow({ where: { id: titleId } });
    expect(after.name).toBe(`${RUN} 管理员命名`);
    expect(after.overview).toBe("中文简介");
    expect(after.runtimeMin).toBe(120);
    expect(after.metadataSyncError).toBeNull();

    // Releasing the override restores the latest source value.
    await releaseOverride(db, titleId, "name");
    expect((await db.title.findUniqueOrThrow({ where: { id: titleId } })).name).toBe("新名字");

    // Artwork only appears once images are explicitly allowed.
    await setProviderImages(db, titleId, true);
    expect((await db.title.findUniqueOrThrow({ where: { id: titleId } })).posterUrl).toBe(movie.posterUrl);
  });

  it("keeps file mappings and episodes when metadata changes", async () => {
    const { titleId } = await importTitle(db, provider, show.ref, { images: false, seasons: true });
    const source = await db.mediaSource.create({ data: { name: `${RUN} src`, provider: "demo" } });
    const ep = await db.episode.findFirstOrThrow({ where: { season: { titleId }, number: 2 } });
    const f = await db.mediaFile.create({
      data: {
        sourceId: source.id,
        fileKey: `${RUN}/e2.mp4`,
        name: "e2.mp4",
        path: "e2.mp4",
        titleId,
        episodeId: ep.id,
      },
    });
    const fewer = fakeTmdb({
      titles: [show],
      seasons: { [`tv:${ID}/1`]: { ...season1, episodes: [season1.episodes[0]] } },
    });
    await syncTitle(db, fewer, titleId);
    expect(await db.mediaFile.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({ titleId, episodeId: ep.id });
    expect(await db.episode.count({ where: { id: ep.id } })).toBe(1);
  });

  it("links existing titles with per-field choices and refuses conflicts", async () => {
    const existing = await db.title.create({
      data: { slug: `${RUN}-link`, name: `${RUN} 旧名`, overview: "旧简介", type: "MOVIE", year: 2021 },
    });
    created.add(existing.id);
    const other = metaTitle({
      ref: { kind: "movie", id: String(ID + 1) },
      name: "新名",
      overview: { value: "新简介", language: "zh-CN" },
      year: 2021,
      runtimeMin: 90,
    });
    const p = fakeTmdb({ titles: [other, show] });
    await linkTitle(db, p, other.ref, existing.id, { apply: ["overview"], images: false, seasons: false });
    const linked = await db.title.findUniqueOrThrow({ where: { id: existing.id } });
    expect(linked).toMatchObject({ name: `${RUN} 旧名`, overview: "新简介", tmdbId: ID + 1, runtimeMin: null });
    expect(linked.metadataOverrides).toContain("name");

    await expect(
      linkTitle(db, p, show.ref, existing.id, { apply: [], images: false, seasons: false }),
    ).rejects.toBeInstanceOf(MetadataConflictError);
    const second = await db.title.create({ data: { slug: `${RUN}-link2`, name: `${RUN} 另一部`, type: "MOVIE" } });
    created.add(second.id);
    await expect(linkTitle(db, p, other.ref, second.id, { apply: [], images: false, seasons: false })).rejects.toThrow(
      /已关联/,
    );
  });

  it("runs batch updates and records per-title errors", async () => {
    const { titleId } = await importTitle(db, provider, movie.ref, { images: false, seasons: false });
    const job = await db.metadataSyncJob.create({ data: { provider: "tmdb", titleIds: [titleId, "missing-id"] } });
    await runMetadataSyncJob(db, job.id, provider);
    expect(await db.metadataSyncJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: "SUCCEEDED",
      total: 2,
      succeeded: 1,
      failed: 0,
    });
    const broken = fakeTmdb({ titles: [] });
    const job2 = await db.metadataSyncJob.create({ data: { provider: "tmdb", titleIds: [titleId] } });
    await runMetadataSyncJob(db, job2.id, broken);
    expect(await db.metadataSyncJob.findUniqueOrThrow({ where: { id: job2.id } })).toMatchObject({
      status: "FAILED",
      failed: 1,
    });
    expect((await db.title.findUniqueOrThrow({ where: { id: titleId } })).metadataSyncError).toBeTruthy();
  });

  it("imports from the bundled open-movies provider and maps files in one step", async () => {
    const source = await db.mediaSource.create({ data: { name: `${RUN} open`, provider: "demo" } });
    const files = await Promise.all(
      [1, 2].map((n) =>
        db.mediaFile.create({
          data: {
            sourceId: source.id,
            fileKey: `${RUN}/c${n}`,
            name: `Caminandes.S01E0${n}.webm`,
            path: `Shows/Caminandes/Caminandes.S01E0${n}.webm`,
            matchStatus: "NEEDS_REVIEW",
          },
        }),
      ),
    );
    const ref = { kind: "tv" as const, id: "caminandes" };
    const existing = await findDuplicates(db, "open-movies", ref);
    const { titleId, created: isNew } = await importAndMatch(
      db,
      openMoviesProvider,
      ref,
      files.map((f) => f.id),
      {
        images: false,
      },
    );
    if (isNew) created.add(titleId);
    expect(existing.linked?.id ?? titleId).toBe(titleId);
    const mapped = await db.mediaFile.findMany({
      where: { id: { in: files.map((f) => f.id) } },
      include: { episode: true },
    });
    expect(mapped.every((m) => m.titleId === titleId && m.matchStatus === "CONFIRMED")).toBe(true);
    expect(mapped.map((m) => m.episode?.number).sort()).toEqual([1, 2]);
    const t = await db.title.findUniqueOrThrow({ where: { id: titleId } });
    expect(t.metadataProvider).toBe("open-movies");
  });
});
