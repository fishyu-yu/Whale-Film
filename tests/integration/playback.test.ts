import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selectPlayback } from "@/server/playback-core";
import { connect, DB_URL, RUN } from "./helpers";

describe.skipIf(!DB_URL)("playback selection (PostgreSQL)", () => {
  const db = connect();
  let demo: string;
  let quark: string;
  let disabled: string;

  beforeAll(async () => {
    demo = (await db.mediaSource.create({ data: { name: `${RUN} demo`, provider: "demo", status: "CONNECTED" } })).id;
    quark = (
      await db.mediaSource.create({
        data: { name: `${RUN} quark`, provider: "quark", status: "AUTHORIZATION_REQUIRED" },
      })
    ).id;
    disabled = (await db.mediaSource.create({ data: { name: `${RUN} off`, provider: "demo", enabled: false } })).id;
  });

  afterAll(async () => {
    await db.mediaSource.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.title.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.$disconnect();
  });

  async function movie(over: Record<string, unknown> = {}) {
    return db.title.create({
      data: {
        slug: `${RUN}-${Math.random().toString(36).slice(2)}`,
        name: `${RUN} movie`,
        type: "MOVIE",
        status: "PUBLISHED",
        ...over,
      },
    });
  }
  const addFile = (titleId: string, sourceId: string, path: string, over: Record<string, unknown> = {}) =>
    db.mediaFile.create({
      data: { sourceId, titleId, fileKey: `${RUN}/${Math.random()}`, name: path, path, ...over },
    });

  it("returns MEDIA_NOT_FOUND for drafts, unmapped titles and unavailable files", async () => {
    const draft = await movie({ status: "DRAFT" });
    expect(await selectPlayback(db, { titleId: draft.id })).toMatchObject({ ok: false, code: "MEDIA_NOT_FOUND" });
    const empty = await movie();
    expect(await selectPlayback(db, { titleId: empty.id })).toMatchObject({ ok: false, code: "MEDIA_NOT_FOUND" });
    await addFile(empty.id, demo, "gone.mp4", { missing: true });
    expect(await selectPlayback(db, { titleId: empty.id })).toMatchObject({
      ok: false,
      code: "MEDIA_NOT_FOUND",
      detail: "关联的文件当前不可用",
    });
  });

  it("enforces playback rights", async () => {
    const restricted = await movie({ rightsStatus: "RESTRICTED" });
    await addFile(restricted.id, demo, "a.mp4", { mimeType: "video/mp4" });
    expect(await selectPlayback(db, { titleId: restricted.id })).toMatchObject({ code: "CONTENT_RIGHTS_RESTRICTED" });
    const expired = await movie({ rightsExpiresAt: new Date(Date.now() - 1000) });
    await addFile(expired.id, demo, "a.mp4", { mimeType: "video/mp4" });
    expect(await selectPlayback(db, { titleId: expired.id })).toMatchObject({ code: "CONTENT_RIGHTS_RESTRICTED" });
  });

  it("reports providers that need authorisation or are disabled", async () => {
    const q = await movie();
    await addFile(q.id, quark, "q.mp4", { mimeType: "video/mp4" });
    expect(await selectPlayback(db, { titleId: q.id })).toMatchObject({ code: "AUTHORIZATION_REQUIRED" });
    const off = await movie();
    await addFile(off.id, disabled, "o.mp4", { mimeType: "video/mp4" });
    expect(await selectPlayback(db, { titleId: off.id })).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("refuses formats browsers cannot play and prefers compatible files", async () => {
    const avi = await movie();
    await addFile(avi.id, demo, "a.avi");
    expect(await selectPlayback(db, { titleId: avi.id })).toMatchObject({ code: "PLAYBACK_UNSUPPORTED" });

    const multi = await movie();
    await addFile(multi.id, demo, "a.2160p.mkv", { mimeType: "video/x-matroska", priority: 0 });
    const mp4 = await addFile(multi.id, demo, "a.1080p.mp4", { mimeType: "video/mp4", priority: 5 });
    const pick = await selectPlayback(db, { titleId: multi.id });
    expect(pick).toMatchObject({ ok: true, support: "native" });
    expect(pick.ok && pick.file.id).toBe(mp4.id);
  });

  it("falls back from an unavailable provider to the next file", async () => {
    const t = await movie();
    await addFile(t.id, quark, "q.mp4", { mimeType: "video/mp4", priority: 0 });
    const ok = await addFile(t.id, demo, "d.webm", { mimeType: "video/webm", priority: 1 });
    const pick = await selectPlayback(db, { titleId: t.id });
    expect(pick.ok && pick.file.id).toBe(ok.id);
  });

  it("requires an episode for series", async () => {
    const show = await movie({ type: "SERIES" });
    expect(await selectPlayback(db, { titleId: show.id })).toMatchObject({ code: "MEDIA_NOT_FOUND" });
  });
});
