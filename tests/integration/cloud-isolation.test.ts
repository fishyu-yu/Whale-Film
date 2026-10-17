import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryWhere } from "@/server/cloud/catalog-resolver";
import { assertGlobalFiles, assertGlobalSource } from "@/server/cloud/guards";
import { listConnections, loadManageable, privateDiagnostics, updateConnection } from "@/server/cloud/connections";
import { disconnectConnection, getConnection } from "@/server/cloud/connections";
import { getEntitlement, refreshEntitlement } from "@/server/cloud/entitlements";
import { confirmOwnMatch, getOwnMedia, listOwnMedia, searchTitleCandidates } from "@/server/cloud/media-review";
import { resolveSources } from "@/server/cloud/source-resolver";
import { selectPlayback } from "@/server/playback-core";
import { autoMatchSource } from "@/server/matching";
import { encryptJson } from "@/server/crypto";
import { connect, DB_URL, RUN } from "./helpers";

// Multi-tenant isolation of the cloud features against a real database:
// one user's connections, files, sources and playback grants are invisible
// and unusable for everybody else, administrators included.
describe.skipIf(!DB_URL)("cloud isolation (PostgreSQL)", () => {
  const db = connect();
  const SECRET = "SUPER-SECRET-CREDENTIAL";
  let n = 0;

  const users: Record<string, { id: string; role: string | null }> = {};
  async function user(name: string, role: string | null = null) {
    const id = `${RUN}-${name}-${n++}`;
    await db.user.create({ data: { id, name, email: `${id}@example.test`, role } });
    users[name] = { id, role };
    return users[name];
  }

  let admin: { id: string; role: string | null };
  let alice: { id: string; role: string | null };
  let bob: { id: string; role: string | null };

  let globalSrc: string;
  let globalNoShare: string;
  let aliceSrc: string;
  let bobSrc: string;
  let movie: { id: string };
  let draft: { id: string };
  let aliceFile: string;
  let bobFile: string;
  let globalFile: string;
  let hiddenGlobalFile: string;

  async function source(data: Record<string, unknown>) {
    return (
      await db.mediaSource.create({
        data: { name: `${RUN} src`, provider: "demo", status: "CONNECTED", ...data } as never,
      })
    ).id;
  }
  async function addFile(sourceId: string, titleId: string | null, path: string, over: Record<string, unknown> = {}) {
    return (
      await db.mediaFile.create({
        data: {
          sourceId,
          titleId,
          fileKey: `${RUN}/${Math.random()}`,
          name: path,
          path,
          mimeType: "video/mp4",
          matchStatus: titleId ? "CONFIRMED" : "NEEDS_REVIEW",
          ...over,
        },
      })
    ).id;
  }

  beforeAll(async () => {
    process.env.CLOUD_MOCK_AUTH = "true";
    admin = await user("admin", "admin");
    alice = await user("alice");
    bob = await user("bob");

    globalSrc = await source({ scope: "GLOBAL", sharedPlayback: true });
    globalNoShare = await source({ scope: "GLOBAL", sharedPlayback: false });
    aliceSrc = await source({
      scope: "PRIVATE",
      ownerUserId: alice.id,
      provider: "mock-cloud",
      name: `${RUN} alice drive`,
      secrets: encryptJson({ mockToken: SECRET }),
    });
    bobSrc = await source({
      scope: "PRIVATE",
      ownerUserId: bob.id,
      provider: "mock-cloud",
      name: `${RUN} bob drive`,
      secrets: encryptJson({ mockToken: SECRET }),
    });

    movie = await db.title.create({
      data: { slug: `${RUN}-interstellar`, name: `${RUN} 星际穿越`, year: 2014, type: "MOVIE", status: "PUBLISHED" },
    });
    draft = await db.title.create({
      data: { slug: `${RUN}-draft`, name: `${RUN} Secret Draft`, year: 2022, type: "MOVIE", status: "DRAFT" },
    });
    globalFile = await addFile(globalSrc, movie.id, "Interstellar.2014.2160p.mp4", { resolutionHeight: 2160 });
    hiddenGlobalFile = await addFile(globalNoShare, movie.id, "Interstellar.2014.1440p.mp4", {
      resolutionHeight: 1440,
    });
    aliceFile = await addFile(aliceSrc, movie.id, "Interstellar.2014.1080p.mp4", { resolutionHeight: 1080 });
    bobFile = await addFile(bobSrc, movie.id, "Interstellar.2014.720p.mp4", { resolutionHeight: 720 });
  });

  afterAll(async () => {
    delete process.env.CLOUD_MOCK_AUTH;
    await db.mediaSource.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.title.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.user.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  // -------------------------------------------------- source resolution & playback

  describe("SourceResolver", () => {
    it("returns only the viewer's own files plus shared global sources", async () => {
      const a = await resolveSources(db, { userId: alice.id, titleId: movie.id });
      const b = await resolveSources(db, { userId: bob.id, titleId: movie.id });
      const anon = await resolveSources(db, { userId: null, titleId: movie.id });
      const ids = (r: typeof a) => (r.title ? r.sources.map((s) => s.fileId).sort() : []);
      expect(ids(a)).toEqual([aliceFile, globalFile].sort());
      expect(ids(b)).toEqual([bobFile, globalFile].sort());
      expect(ids(anon)).toEqual([globalFile]);
      // A global source that is not cleared for sharing is invisible to everybody.
      for (const r of [a, b, anon]) expect(ids(r)).not.toContain(hiddenGlobalFile);
    });

    it("shows one work with the own source first, then the 4K global one", async () => {
      const a = await resolveSources(db, { userId: alice.id, titleId: movie.id });
      if (!a.title) throw new Error("title");
      expect(a.sources.map((s) => [s.kind, s.resolutionLabel])).toEqual([
        ["own", "1080p"],
        ["global", "4K"],
      ]);
      expect(a.sources[0].label).toContain("我的云盘");
      expect(a.sources[1].label).toBe("全局媒体源");
    });

    it("explains why a source cannot play, using real state", async () => {
      await db.mediaSource.update({ where: { id: aliceSrc }, data: { enabled: false } });
      const a = await resolveSources(db, { userId: alice.id, titleId: movie.id });
      await db.mediaSource.update({ where: { id: aliceSrc }, data: { enabled: true } });
      if (!a.title) throw new Error("title");
      const own = a.sources.find((s) => s.kind === "own")!;
      expect(own).toMatchObject({ playable: false, reason: "SOURCE_DISABLED" });
      expect(own.reasonMessage).toBeTruthy();
      // Unplayable sources sort after playable ones.
      expect(a.sources[0].kind).toBe("global");
    });
  });

  describe("selectPlayback", () => {
    it("picks the viewer's own source by default", async () => {
      const sel = await selectPlayback(db, { titleId: movie.id, userId: alice.id });
      expect(sel).toMatchObject({ ok: true, file: { id: aliceFile } });
    });

    it("never selects another user's file, even by id", async () => {
      const sel = await selectPlayback(db, { titleId: movie.id, userId: alice.id, fileId: bobFile });
      expect(sel).toMatchObject({ ok: false, code: "SOURCE_FORBIDDEN" });
      // Same answer for an id that does not exist: nothing is revealed.
      const none = await selectPlayback(db, { titleId: movie.id, userId: alice.id, fileId: "does-not-exist" });
      expect(none).toMatchObject({ ok: false, code: "SOURCE_FORBIDDEN" });
      // And for an unshared global source.
      const hidden = await selectPlayback(db, { titleId: movie.id, userId: alice.id, fileId: hiddenGlobalFile });
      expect(hidden).toMatchObject({ ok: false, code: "SOURCE_FORBIDDEN" });
    });

    it("lets a viewer choose the global 4K source explicitly", async () => {
      const sel = await selectPlayback(db, { titleId: movie.id, userId: alice.id, fileId: globalFile });
      expect(sel).toMatchObject({ ok: true, file: { id: globalFile } });
    });

    it("reports SOURCE_UNAVAILABLE for a chosen source that is down", async () => {
      await db.mediaSource.update({ where: { id: aliceSrc }, data: { enabled: false } });
      const sel = await selectPlayback(db, { titleId: movie.id, userId: alice.id, fileId: aliceFile });
      await db.mediaSource.update({ where: { id: aliceSrc }, data: { enabled: true } });
      expect(sel).toMatchObject({ ok: false, code: "SOURCE_UNAVAILABLE" });
    });

    it("does not let anonymous viewers play private files", async () => {
      const onlyPrivate = await db.title.create({
        data: { slug: `${RUN}-priv`, name: `${RUN} priv`, type: "MOVIE", status: "PUBLISHED" },
      });
      await addFile(aliceSrc, onlyPrivate.id, "priv.mp4");
      expect(await selectPlayback(db, { titleId: onlyPrivate.id, userId: null })).toMatchObject({
        ok: false,
        code: "MEDIA_NOT_FOUND",
      });
      expect(await selectPlayback(db, { titleId: onlyPrivate.id, userId: bob.id })).toMatchObject({
        ok: false,
        code: "MEDIA_NOT_FOUND",
      });
      expect(await selectPlayback(db, { titleId: onlyPrivate.id, userId: alice.id })).toMatchObject({ ok: true });
    });

    it("still enforces playback rights over any source", async () => {
      const restricted = await db.title.create({
        data: { slug: `${RUN}-rr`, name: `${RUN} rr`, type: "MOVIE", status: "PUBLISHED", rightsStatus: "RESTRICTED" },
      });
      await addFile(aliceSrc, restricted.id, "rr.mp4");
      expect(await selectPlayback(db, { titleId: restricted.id, userId: alice.id })).toMatchObject({
        code: "CONTENT_RIGHTS_RESTRICTED",
      });
    });
  });

  // -------------------------------------------------- connections

  describe("connections", () => {
    it("lists only the caller's own private connections", async () => {
      const a = await listConnections(db, alice, "PRIVATE");
      expect(a.map((c) => c.id)).toEqual([aliceSrc]);
      expect((await listConnections(db, bob, "PRIVATE")).map((c) => c.id)).toEqual([bobSrc]);
      // Administrators do not see users' drives in their own list either.
      expect(await listConnections(db, admin, "PRIVATE")).toEqual([]);
    });

    it("limits GLOBAL listing to administrators", async () => {
      await expect(listConnections(db, alice, "GLOBAL")).rejects.toMatchObject({ code: "FORBIDDEN" });
      const g = await listConnections(db, admin, "GLOBAL");
      expect(g.map((c) => c.id)).toEqual(expect.arrayContaining([globalSrc, globalNoShare]));
      expect(g.map((c) => c.id)).not.toContain(aliceSrc);
    });

    it("reports other users' connections as missing, for users and administrators", async () => {
      await expect(loadManageable(db, bob, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(loadManageable(db, admin, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(getConnection(db, bob, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(loadManageable(db, alice, aliceSrc)).resolves.toMatchObject({ id: aliceSrc });
      // A GLOBAL source is known to exist, but a normal user may not manage it.
      await expect(loadManageable(db, alice, globalSrc)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(loadManageable(db, admin, globalSrc)).resolves.toMatchObject({ id: globalSrc });
    });

    it("never puts a credential in a view", async () => {
      const text = JSON.stringify([
        await listConnections(db, alice, "PRIVATE"),
        await getConnection(db, alice, aliceSrc),
        await listConnections(db, admin, "GLOBAL"),
      ]);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("secrets");
      expect(text).not.toContain("encrypted");
    });

    it("keeps a private account private: no sharing, no promotion", async () => {
      await expect(updateConnection(db, alice, aliceSrc, { sharedPlayback: true })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(updateConnection(db, alice, aliceSrc, { priority: -5 })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const renamed = await updateConnection(db, alice, aliceSrc, { name: `${RUN} alice drive` });
      expect(renamed.scope).toBe("PRIVATE");
      await expect(updateConnection(db, bob, aliceSrc, { name: "pwned" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      // Only administrators can change global sharing.
      await expect(updateConnection(db, alice, globalSrc, { sharedPlayback: false })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });

    it("lets the database reject inconsistent scope / owner pairs", async () => {
      await expect(
        db.mediaSource.create({ data: { name: `${RUN} bad1`, provider: "demo", scope: "PRIVATE" } }),
      ).rejects.toThrow();
      await expect(
        db.mediaSource.create({
          data: { name: `${RUN} bad2`, provider: "demo", scope: "GLOBAL", ownerUserId: alice.id },
        }),
      ).rejects.toThrow();
    });

    it("gives administrators diagnostics without names, files or credentials", async () => {
      const rows = await privateDiagnostics(db, admin);
      const mine = rows.find((r) => r.id === aliceSrc)!;
      expect(mine).toBeTruthy();
      const text = JSON.stringify(mine);
      expect(text).not.toContain("alice drive");
      expect(text).not.toContain(SECRET);
      expect(Object.keys(mine)).not.toContain("name");
      await expect(privateDiagnostics(db, alice)).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("reports 无法验证 for accounts whose provider has no official entitlement API", async () => {
      const e = await refreshEntitlement(db, alice, aliceSrc);
      expect(e).toMatchObject({ status: "UNSUPPORTED", tierLabel: "无法验证", tier: null, maxResolution: null });
      expect((await getEntitlement(db, alice, aliceSrc)).status).toBe("UNSUPPORTED");
      await expect(getEntitlement(db, bob, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(refreshEntitlement(db, admin, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  // -------------------------------------------------- personal media & matching

  describe("personal media review", () => {
    it("lists and reads only the caller's own files", async () => {
      const a = await listOwnMedia(db, alice);
      expect(a.items.map((f) => f.id)).toContain(aliceFile);
      expect(a.items.map((f) => f.id)).not.toContain(bobFile);
      expect(a.items.every((f) => f.sourceId === aliceSrc)).toBe(true);
      await expect(getOwnMedia(db, bob, aliceFile)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(getOwnMedia(db, alice, bobFile)).rejects.toMatchObject({ code: "NOT_FOUND" });
      // Nor global files, which belong to the administrators' index.
      await expect(getOwnMedia(db, alice, globalFile)).rejects.toMatchObject({ code: "NOT_FOUND" });
      const text = JSON.stringify(await getOwnMedia(db, alice, aliceFile));
      expect(text).not.toContain("fileKey");
    });

    it("refuses to link another user's file, and fails the whole request", async () => {
      const mine = await addFile(aliceSrc, null, "Mine.Unmatched.2020.mp4");
      await expect(confirmOwnMatch(db, alice, { fileIds: [mine, bobFile], titleId: movie.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const unchanged = await db.mediaFile.findUniqueOrThrow({ where: { id: mine } });
      expect(unchanged.titleId).toBeNull();
      await expect(confirmOwnMatch(db, bob, { fileIds: [mine], titleId: movie.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });

    it("links to published titles only", async () => {
      const mine = await addFile(aliceSrc, null, "Secret.Draft.2022.mp4");
      await expect(confirmOwnMatch(db, alice, { fileIds: [mine], titleId: draft.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await confirmOwnMatch(db, alice, { fileIds: [mine], titleId: movie.id })).toBe(1);
      const row = await db.mediaFile.findUniqueOrThrow({ where: { id: mine } });
      expect(row).toMatchObject({ titleId: movie.id, matchStatus: "CONFIRMED" });
    });

    it("does not offer drafts as candidates, and never creates seasons or episodes", async () => {
      const f = await addFile(aliceSrc, null, "Secret.Draft.2022.mp4");
      const found = await searchTitleCandidates(db, alice, f, "Secret Draft");
      expect(found.map((c) => c.titleId)).not.toContain(draft.id);
      await expect(searchTitleCandidates(db, bob, f)).rejects.toMatchObject({ code: "NOT_FOUND" });

      const show = await db.title.create({
        data: { slug: `${RUN}-show`, name: `${RUN} Show`, type: "SERIES", status: "PUBLISHED" },
      });
      const s1 = await db.season.create({ data: { titleId: show.id, number: 1 } });
      const e1 = await db.episode.create({ data: { seasonId: s1.id, number: 1 } });
      const known = await addFile(aliceSrc, null, `${RUN} Show S01E01.mp4`);
      const unknown = await addFile(aliceSrc, null, `${RUN} Show S09E09.mp4`);
      expect(await confirmOwnMatch(db, alice, { fileIds: [known], titleId: show.id })).toBe(1);
      expect((await db.mediaFile.findUniqueOrThrow({ where: { id: known } })).episodeId).toBe(e1.id);
      await expect(confirmOwnMatch(db, alice, { fileIds: [unknown], titleId: show.id })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expect(await db.season.count({ where: { titleId: show.id } })).toBe(1);
    });

    it("auto-matches private files only against published titles", async () => {
      const src = await source({ scope: "PRIVATE", ownerUserId: alice.id, provider: "mock-cloud" });
      const pub = await db.title.create({
        data: { slug: `${RUN}-harbour`, name: `${RUN} Harbour`, year: 2021, type: "MOVIE", status: "PUBLISHED" },
      });
      const f1 = await addFile(src, null, `Movies/${RUN}.Harbour.2021.1080p.mp4`);
      const f2 = await addFile(src, null, `Movies/${RUN}.Secret.Draft.2022.1080p.mp4`, {
        parsed: { kind: "movie", title: `${RUN} Secret Draft`, year: 2022, confidence: 0.95 },
      });
      await autoMatchSource(db, src);
      expect(await db.mediaFile.findUniqueOrThrow({ where: { id: f1 } })).toMatchObject({
        titleId: pub.id,
        matchStatus: "AUTO_MATCHED",
      });
      expect(await db.mediaFile.findUniqueOrThrow({ where: { id: f2 } })).toMatchObject({
        titleId: null,
        matchStatus: "NEEDS_REVIEW",
      });
    });
  });

  // -------------------------------------------------- catalog views

  describe("CatalogResolver", () => {
    it("shows one title however many sources carry it, and scopes the library views", async () => {
      const count = await db.title.count({ where: { id: movie.id } });
      expect(count).toBe(1);

      const mineA = await db.title.findMany({ where: libraryWhere("mine", alice.id), select: { id: true } });
      expect(mineA.map((t) => t.id)).toContain(movie.id);

      const loner = await db.title.create({
        data: { slug: `${RUN}-loner`, name: `${RUN} loner`, type: "MOVIE", status: "PUBLISHED" },
      });
      await addFile(bobSrc, loner.id, "loner.mp4");
      const mineB = await db.title.findMany({ where: libraryWhere("mine", bob.id), select: { id: true } });
      const mineA2 = await db.title.findMany({ where: libraryWhere("mine", alice.id), select: { id: true } });
      expect(mineB.map((t) => t.id)).toContain(loner.id);
      expect(mineA2.map((t) => t.id)).not.toContain(loner.id);

      const global = await db.title.findMany({ where: libraryWhere("global", null), select: { id: true } });
      expect(global.map((t) => t.id)).toContain(movie.id);
      expect(global.map((t) => t.id)).not.toContain(loner.id);

      expect(await db.title.findMany({ where: libraryWhere("mine", null) })).toEqual([]);
    });

    it("does not let a shared TMDB id merge file permissions", async () => {
      // Two users own files for the same work: each still sees only their own plus global.
      const a = await resolveSources(db, { userId: alice.id, titleId: movie.id });
      const b = await resolveSources(db, { userId: bob.id, titleId: movie.id });
      if (!a.title || !b.title) throw new Error("title");
      const aIds = a.sources.map((s) => s.fileId);
      const bIds = b.sources.map((s) => s.fileId);
      expect(aIds).not.toContain(bobFile);
      expect(bIds).not.toContain(aliceFile);
    });
  });

  // -------------------------------------------------- admin paths

  describe("administrator guards", () => {
    it("treat private sources and files as nonexistent", async () => {
      await expect(assertGlobalSource(db, aliceSrc)).rejects.toThrow();
      await expect(assertGlobalSource(db, globalSrc)).resolves.toBeUndefined();
      await expect(assertGlobalFiles(db, [aliceFile])).rejects.toThrow();
      await expect(assertGlobalFiles(db, [globalFile, aliceFile])).rejects.toThrow();
      await expect(assertGlobalFiles(db, [globalFile])).resolves.toBeUndefined();
    });
  });

  // -------------------------------------------------- disconnect (last: destroys alice's drive)

  describe("disconnect", () => {
    it("revokes playback, deletes credential and index, keeps titles and history", async () => {
      const session = await db.playbackSession.create({
        data: {
          userId: alice.id,
          titleId: movie.id,
          mediaFileId: aliceFile,
          sourceId: aliceSrc,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      });
      await db.watchProgress.create({
        data: { userId: alice.id, titleId: movie.id, mediaKey: "movie", positionSec: 99 },
      });

      await expect(disconnectConnection(db, bob, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(disconnectConnection(db, admin, aliceSrc)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.mediaSource.count({ where: { id: aliceSrc } })).toBe(1);

      const res = await disconnectConnection(db, alice, aliceSrc);
      expect(res.revokedPlaybackSessions).toBeGreaterThanOrEqual(1);

      expect((await db.playbackSession.findUniqueOrThrow({ where: { id: session.id } })).status).toBe("REVOKED");
      expect(await db.mediaSource.count({ where: { id: aliceSrc } })).toBe(0);
      expect(await db.mediaFile.count({ where: { id: aliceFile } })).toBe(0);
      expect(await db.title.count({ where: { id: movie.id } })).toBe(1);
      expect(await db.watchProgress.count({ where: { userId: alice.id, titleId: movie.id } })).toBe(1);

      // Bob's drive and the global sources are untouched.
      expect(await db.mediaSource.count({ where: { id: { in: [bobSrc, globalSrc] } } })).toBe(2);
      const after = await resolveSources(db, { userId: alice.id, titleId: movie.id });
      if (!after.title) throw new Error("title");
      expect(after.sources.map((s) => s.fileId)).toEqual([globalFile]);
    });
  });
});
