import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmMatch, createDraftAndMatch, ignoreFiles } from "@/server/matching";
import { demoProvider } from "@/server/providers/demo";
import { ProviderError } from "@/server/providers/types";
import { failStaleJobs, runSyncJob } from "@/server/sync-core";
import { connect, DB_URL, fakeMediaProvider, file, RUN } from "./helpers";

describe.skipIf(!DB_URL)("media sync (PostgreSQL)", () => {
  const db = connect();
  const sources: string[] = [];
  const titles: string[] = [];
  const noSleep = { sleep: async () => {} };

  async function newSource(provider = "demo") {
    const s = await db.mediaSource.create({ data: { name: `${RUN} source`, provider } });
    sources.push(s.id);
    return s.id;
  }
  const newJob = (sourceId: string, autoMatch = true) =>
    db.syncJob.create({ data: { sourceId, autoMatch } }).then((j) => j.id);

  beforeAll(async () => {
    const movie = await db.title.create({
      data: { slug: `${RUN}-harbour`, name: `${RUN} 港口`, originalName: `${RUN} Harbour`, year: 2021, type: "MOVIE" },
    });
    const show = await db.title.create({
      data: { slug: `${RUN}-ferry`, name: `${RUN} Ferry`, year: 2019, type: "SERIES" },
    });
    titles.push(movie.id, show.id);
  });

  afterAll(async () => {
    await db.mediaSource.deleteMany({ where: { id: { in: sources } } });
    await db.title.deleteMany({ where: { OR: [{ id: { in: titles } }, { name: { startsWith: RUN } }] } });
    await db.$disconnect();
  });

  it("indexes every page, de-duplicates on re-sync and auto-matches only confident files", async () => {
    const sourceId = await newSource();
    const files = [
      file(`Movies/${RUN}.Harbour.2021.1080p.mp4`),
      file(`Movies/${RUN}.Harbour.2021.2160p.mkv`),
      file(`Shows/${RUN}.Ferry.S01E01.mp4`),
      file(`Shows/${RUN}.Ferry.S01E02.mp4`),
      file(`Misc/${RUN}.Unknown.Thing.mp4`),
    ];
    const provider = fakeMediaProvider({ files });
    const stats = await runSyncJob(db, await newJob(sourceId), provider, { pageSize: 2, ...noSleep });
    expect(stats).toMatchObject({ filesSeen: 5, filesAdded: 5, filesMissing: 0, filesMatched: 4 });
    expect(provider.calls).toBe(3);

    const rows = await db.mediaFile.findMany({ where: { sourceId }, orderBy: { path: "asc" } });
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    // Two qualities of the same movie both map to the one title.
    expect(byName[`${RUN}.Harbour.2021.1080p.mp4`]).toMatchObject({ titleId: titles[0], matchStatus: "AUTO_MATCHED" });
    expect(byName[`${RUN}.Harbour.2021.2160p.mkv`]).toMatchObject({ titleId: titles[0], matchStatus: "AUTO_MATCHED" });
    expect(byName[`${RUN}.Ferry.S01E02.mp4`].episodeId).toBeTruthy();
    expect(byName[`${RUN}.Unknown.Thing.mp4`]).toMatchObject({ titleId: null, matchStatus: "NEEDS_REVIEW" });
    expect(rows.every((r) => r.folderId)).toBe(true);

    const seasons = await db.season.findMany({ where: { titleId: titles[1] }, include: { episodes: true } });
    expect(seasons).toHaveLength(1);
    expect(seasons[0].episodes.map((e) => e.number).sort()).toEqual([1, 2]);

    const again = await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files }), {
      pageSize: 2,
      ...noSleep,
    });
    expect(again).toMatchObject({ filesSeen: 5, filesAdded: 0, filesMissing: 0 });
    expect(await db.mediaFile.count({ where: { sourceId } })).toBe(5);
  });

  it("marks vanished files unavailable without touching titles or mappings, and restores them", async () => {
    const sourceId = await newSource();
    const files = [file(`Movies/${RUN}.Harbour.2021.720p.mp4`), file(`Movies/${RUN}.Other.2001.mp4`)];
    await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files }), noSleep);
    const mapped = await db.mediaFile.findFirstOrThrow({ where: { sourceId, name: { contains: "Harbour" } } });
    expect(mapped.titleId).toBe(titles[0]);

    const stats = await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files: [files[1]] }), noSleep);
    expect(stats.filesMissing).toBe(1);
    const gone = await db.mediaFile.findUniqueOrThrow({ where: { id: mapped.id } });
    expect(gone).toMatchObject({ missing: true, titleId: titles[0] });
    expect(await db.title.count({ where: { id: titles[0] } })).toBe(1);

    await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files }), noSleep);
    expect(await db.mediaFile.findUniqueOrThrow({ where: { id: mapped.id } })).toMatchObject({
      missing: false,
      titleId: titles[0],
    });
  });

  it("retries a transient page failure", async () => {
    const sourceId = await newSource();
    const files = [1, 2, 3, 4].map((n) => file(`X/${RUN}.Clip.${n}.mp4`));
    const provider = fakeMediaProvider({ files, failPages: { 1: 1 } });
    const jobId = await newJob(sourceId, false);
    await runSyncJob(db, jobId, provider, { pageSize: 2, ...noSleep });
    const job = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ status: "SUCCEEDED", filesSeen: 4, cursor: null });
    expect(JSON.stringify(job.log)).toContain("重试");
  });

  it("keeps the cursor of a failed job and resumes from it", async () => {
    const sourceId = await newSource();
    const files = [1, 2, 3, 4, 5, 6].map((n) => file(`X/${RUN}.Part.${n}.mp4`));
    const jobId = await newJob(sourceId, false);
    await expect(
      runSyncJob(db, jobId, fakeMediaProvider({ files, failPages: { 2: Infinity } }), { pageSize: 2, ...noSleep }),
    ).rejects.toBeInstanceOf(ProviderError);
    const failed = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(failed).toMatchObject({ status: "FAILED", cursor: "4", filesSeen: 4 });
    // Nothing is marked missing after an incomplete pass.
    expect(await db.mediaFile.count({ where: { sourceId, missing: true } })).toBe(0);

    const resumed = fakeMediaProvider({ files });
    await runSyncJob(db, jobId, resumed, { pageSize: 2, ...noSleep });
    expect(resumed.calls).toBe(1); // only the remaining page
    const done = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(done).toMatchObject({ status: "SUCCEEDED", filesSeen: 6, filesAdded: 6, attempts: 2, cursor: null });
    expect(await db.mediaFile.count({ where: { sourceId } })).toBe(6);
  });

  it("fails unauthorised providers clearly and records the source state", async () => {
    const sourceId = await newSource("quark");
    const jobId = await newJob(sourceId);
    const unauthorised = async (): Promise<never> => {
      throw new ProviderError("authorisation required", "AUTHORIZATION_REQUIRED");
    };
    const provider = { ...demoProvider.create({ config: {}, secrets: {}, rootPath: "" }), listFiles: unauthorised };
    await expect(runSyncJob(db, jobId, provider, noSleep)).rejects.toMatchObject({ code: "AUTHORIZATION_REQUIRED" });
    expect(await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } })).toMatchObject({
      status: "AUTHORIZATION_REQUIRED",
    });
  });

  it("fails stale running jobs so they can be resumed", async () => {
    const sourceId = await newSource();
    const old = new Date(Date.now() - 60 * 60 * 1000);
    const job = await db.syncJob.create({ data: { sourceId, status: "RUNNING", heartbeatAt: old, cursor: "2" } });
    expect(await failStaleJobs(db, sourceId)).toBe(1);
    expect(await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: "FAILED",
      cursor: "2",
    });
  });

  it("supports manual review: confirm, draft and ignore", async () => {
    const sourceId = await newSource();
    const files = [
      file(`R/${RUN}.Unclear.Name.mp4`),
      file(`R/${RUN}.Brand.New.Show.S02E05.mp4`),
      file(`R/${RUN}.Junk.Sample.mp4`),
    ];
    await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files }), noSleep);
    const rows = await db.mediaFile.findMany({ where: { sourceId }, orderBy: { path: "asc" } });
    const [show, junk, unclear] = rows;
    expect(rows.every((r) => r.matchStatus === "NEEDS_REVIEW")).toBe(true);

    await confirmMatch(db, [unclear.id], titles[0]);
    expect(await db.mediaFile.findUniqueOrThrow({ where: { id: unclear.id } })).toMatchObject({
      titleId: titles[0],
      matchStatus: "CONFIRMED",
    });

    const draftId = await createDraftAndMatch(db, [show.id]);
    titles.push(draftId);
    const draft = await db.title.findUniqueOrThrow({
      where: { id: draftId },
      include: { seasons: { include: { episodes: true } } },
    });
    expect(draft).toMatchObject({ status: "DRAFT", type: "SERIES", metadataSource: "FILENAME" });
    expect(draft.seasons[0]).toMatchObject({ number: 2, episodes: [expect.objectContaining({ number: 5 })] });

    expect(await ignoreFiles(db, [junk.id])).toBe(1);
    // A later sync does not resurrect ignored files into review.
    await runSyncJob(db, await newJob(sourceId), fakeMediaProvider({ files }), noSleep);
    expect((await db.mediaFile.findUniqueOrThrow({ where: { id: junk.id } })).matchStatus).toBe("IGNORED");
  });
});
