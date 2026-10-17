import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertPublicEpisode, assertPublicSeason, assertPublicTitle } from "@/server/cloud/guards";
import { privateDiagnostics } from "@/server/cloud/connections";
import { confirmOwnMatch, listOwnMedia, searchTitleCandidates, unmatchOwn } from "@/server/cloud/media-review";
import {
  deleteOwnPrivateTitle,
  listOwnPrivateTitles,
  matchOwnFilesToMetadata,
  matchOwnFilesToNewTitle,
  searchMetadataForOwnFile,
} from "@/server/cloud/private-titles";
import { resolveSources } from "@/server/cloud/source-resolver";
import { autoMatchSource, confirmMatch } from "@/server/matching";
import { findDuplicates } from "@/server/metadata/import";
import { selectPlayback } from "@/server/playback-core";
import { canSeeTitle, ownPrivateTitleWhere, PUBLIC_CATALOG_ONLY } from "@/server/title-access";
import { connect, DB_URL, fakeTmdb, metaTitle, RUN } from "./helpers";

// The catalog reads go through the real src/server/catalog.ts, wired to the
// test database, so every query of the public site is exercised.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async () => ({ db: (await import("./helpers")).connect() }));

// Private titles: works created from one user's own files. They must be
// invisible to everybody else in every catalog query, and to administrators.
describe.skipIf(!DB_URL)("private titles (PostgreSQL)", () => {
  const db = connect();
  let n = 0;

  type U = { id: string; role: string | null };
  async function user(name: string, role: string | null = null): Promise<U> {
    const id = `${RUN}-${name}-${n++}`;
    await db.user.create({ data: { id, name, email: `${id}@example.test`, role } });
    return { id, role };
  }
  async function source(owner: U | null, extra: Record<string, unknown> = {}) {
    return (
      await db.mediaSource.create({
        data: {
          name: `${RUN} src`,
          provider: "demo",
          status: "CONNECTED",
          scope: owner ? "PRIVATE" : "GLOBAL",
          ownerUserId: owner?.id ?? null,
          ...extra,
        } as never,
      })
    ).id;
  }
  async function addFile(sourceId: string, path: string, over: Record<string, unknown> = {}) {
    return (
      await db.mediaFile.create({
        data: {
          sourceId,
          fileKey: `${RUN}/${Math.random()}`,
          name: path.split("/").pop()!,
          path,
          mimeType: "video/mp4",
          matchStatus: "NEEDS_REVIEW",
          ...over,
        },
      })
    ).id;
  }

  const tmdb = fakeTmdb({
    titles: [
      metaTitle({
        ref: { kind: "movie", id: "910001" },
        name: `${RUN} Private Gem`,
        originalName: `${RUN} Private Gem`,
        year: 2011,
        genres: ["剧情"],
        countries: ["法国"],
        overview: { value: "一部冷门电影", language: "zh-CN" },
        posterUrl: "https://image.tmdb.org/t/p/w500/gem.jpg",
        backdropUrl: "https://image.tmdb.org/t/p/w1280/gem-bg.jpg",
      }),
      metaTitle({
        ref: { kind: "movie", id: "910002" },
        name: `${RUN} Published Hit`,
        originalName: `${RUN} Published Hit`,
        year: 2014,
      }),
      metaTitle({
        ref: { kind: "movie", id: "910004" },
        name: `${RUN} Curated Classic`,
        originalName: `${RUN} Curated Classic`,
        year: 2001,
      }),
      metaTitle({
        ref: { kind: "movie", id: "910005" },
        name: `${RUN} Curated Classic`,
        originalName: `${RUN} Curated Classic`,
        year: 2012,
      }),
      metaTitle({
        ref: { kind: "tv", id: "910003" },
        name: `${RUN} Obscure Show`,
        originalName: `${RUN} Obscure Show`,
        year: 2019,
        seasons: [
          { number: 1, name: "第一季", overview: null, airDate: null, episodeCount: 2, posterUrl: null, providerId: 1 },
        ],
      }),
    ],
    seasons: {
      "tv:910003/1": {
        number: 1,
        name: { value: "第一季", language: "zh-CN" },
        overview: { value: null, language: null },
        airDate: null,
        posterUrl: null,
        providerId: 1,
        episodes: [
          {
            number: 1,
            name: { value: "起", language: "zh-CN" },
            overview: { value: null, language: null },
            airDate: null,
            runtimeMin: 40,
            stillUrl: null,
            providerId: 11,
          },
          {
            number: 2,
            name: { value: "承", language: "zh-CN" },
            overview: { value: null, language: null },
            airDate: null,
            runtimeMin: 40,
            stillUrl: null,
            providerId: 12,
          },
        ],
      },
    },
  });

  let admin: U;
  let alice: U;
  let bob: U;
  let globalSrc: string;
  let aliceSrc: string;
  let bobSrc: string;
  let published: { id: string; slug: string };
  let draft: { id: string };

  // Imported lazily: the module under test reads the mocked database.
  let catalog: typeof import("@/server/catalog");

  beforeAll(async () => {
    // The mock drive only works in development / test mode.
    process.env.CLOUD_MOCK_AUTH = "true";
    catalog = await import("@/server/catalog");
    admin = await user("admin", "admin");
    alice = await user("alice");
    bob = await user("bob");
    globalSrc = await source(null, { sharedPlayback: true });
    aliceSrc = await source(alice, { provider: "mock-cloud" });
    bobSrc = await source(bob, { provider: "mock-cloud" });
    published = await db.title.create({
      data: {
        slug: `${RUN}-published-hit`,
        name: `${RUN} Published Hit`,
        year: 2014,
        type: "MOVIE",
        status: "PUBLISHED",
        metadataProvider: "tmdb",
        metadataRef: "movie:910002",
        tmdbId: 910002,
        genres: ["剧情"],
      },
    });
    draft = await db.title.create({
      data: { slug: `${RUN}-draft`, name: `${RUN} Hidden Draft`, type: "MOVIE", status: "DRAFT" },
    });
  });

  afterAll(async () => {
    delete process.env.CLOUD_MOCK_AUTH;
    await db.mediaSource.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.title.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.user.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  let gemTitle: { id: string; slug: string };
  let aliceGemFile: string;

  // ------------------------------------------------------------------ creation

  describe("creating a private title from metadata", () => {
    it("offers metadata results and flags the work the catalog already has", async () => {
      const f = await addFile(aliceSrc, `Movies/${RUN} Private Gem (2011)/${RUN}.Private.Gem.2011.1080p.mp4`);
      aliceGemFile = f;
      const r = await searchMetadataForOwnFile(db, alice, tmdb, f, { query: RUN });
      const byRef = new Map(r.options.map((o) => [o.ref.id, o]));
      expect(byRef.get("910001")).toMatchObject({ published: null, ownTitleId: null });
      expect(byRef.get("910002")?.published).toMatchObject({ titleId: published.id, slug: published.slug });
      // Provider artwork is never offered for private titles.
      expect(r.options.every((o) => o.posterUrl === null)).toBe(true);
    });

    it("creates a PRIVATE title owned by the caller and links the file", async () => {
      const res = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910001" }, [aliceGemFile]);
      expect(res).toMatchObject({ kind: "private", created: true, linked: 1 });
      const t = await db.title.findUniqueOrThrow({ where: { id: res.titleId } });
      gemTitle = { id: t.id, slug: t.slug };
      expect(t).toMatchObject({
        status: "PRIVATE",
        ownerUserId: alice.id,
        ownerRef: "tmdb:movie:910001",
        name: `${RUN} Private Gem`,
        year: 2011,
        // No provider link: the published catalog's unique keys are never touched.
        metadataProvider: null,
        metadataRef: null,
        tmdbId: null,
        externalId: null,
        // No third-party artwork without an administrator's rights decision.
        posterUrl: null,
        backdropUrl: null,
      });
      expect(t.slug).toMatch(/-[0-9a-f]{8}$/);
      const file = await db.mediaFile.findUniqueOrThrow({ where: { id: aliceGemFile } });
      expect(file).toMatchObject({ titleId: t.id, matchStatus: "CONFIRMED" });
    });

    it("reuses the same private title for a second file of the same record", async () => {
      const f2 = await addFile(aliceSrc, `Movies/${RUN}.Private.Gem.2011.720p.mp4`);
      const res = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910001" }, [f2]);
      expect(res).toMatchObject({ titleId: gemTitle.id, created: false, kind: "private" });
      expect(await db.title.count({ where: { ownerUserId: alice.id, ownerRef: "tmdb:movie:910001" } })).toBe(1);
    });

    it("gives another user their own title for the same record", async () => {
      const f = await addFile(bobSrc, `${RUN}.Private.Gem.2011.mp4`);
      const res = await matchOwnFilesToMetadata(db, bob, tmdb, { kind: "movie", id: "910001" }, [f]);
      expect(res).toMatchObject({ kind: "private", created: true });
      expect(res.titleId).not.toBe(gemTitle.id);
      const t = await db.title.findUniqueOrThrow({ where: { id: res.titleId } });
      expect(t.ownerUserId).toBe(bob.id);
      expect(t.slug).not.toBe(gemTitle.slug);
    });

    it("links to the published title instead when the catalog already has the work", async () => {
      const f = await addFile(aliceSrc, `${RUN}.Published.Hit.2014.mp4`);
      const res = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910002" }, [f]);
      expect(res).toMatchObject({ kind: "published", titleId: published.id, created: false });
      expect(await db.title.count({ where: { ownerUserId: alice.id, ownerRef: "tmdb:movie:910002" } })).toBe(0);
    });

    it("also finds a published title curated without a provider link, by name and year", async () => {
      const curated = await db.title.create({
        data: {
          slug: `${RUN}-curated`,
          name: `${RUN} Curated Classic`,
          year: 2000,
          type: "MOVIE",
          status: "PUBLISHED",
        },
      });
      const f = await addFile(aliceSrc, `${RUN}.Curated.Classic.2001.mp4`);
      const search = await searchMetadataForOwnFile(db, alice, tmdb, f, { query: `${RUN} Curated` });
      const byRef = new Map(search.options.map((o) => [o.ref.id, o]));
      expect(byRef.get("910004")?.published).toMatchObject({ titleId: curated.id });
      // A remake 12 years later is a different work.
      expect(byRef.get("910005")?.published).toBeNull();

      const res = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910004" }, [f]);
      expect(res).toMatchObject({ kind: "published", titleId: curated.id, created: false });
      expect(await db.title.count({ where: { ownerUserId: alice.id, ownerRef: "tmdb:movie:910004" } })).toBe(0);

      const f2 = await addFile(aliceSrc, `${RUN}.Curated.Classic.2012.mp4`);
      const remake = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910005" }, [f2]);
      expect(remake).toMatchObject({ kind: "private", created: true });
    });

    it("creates seasons and episodes for a private series and maps an episode file", async () => {
      const f = await addFile(aliceSrc, `Shows/${RUN} Obscure Show/S01E02.mp4`, {
        parsed: { kind: "episode", title: `${RUN} Obscure Show`, season: 1, episode: 2, confidence: 0.9 },
      });
      const res = await matchOwnFilesToMetadata(db, alice, tmdb, { kind: "tv", id: "910003" }, [f]);
      expect(res).toMatchObject({ kind: "private", created: true, linked: 1 });
      const file = await db.mediaFile.findUniqueOrThrow({
        where: { id: f },
        include: { episode: { include: { season: true } } },
      });
      expect(file.titleId).toBe(res.titleId);
      expect(file.episode).toMatchObject({ number: 2 });
      expect(file.episode?.season.number).toBe(1);
    });

    it("rolls back a freshly created title when no file can be attached to it", async () => {
      // A series file without season / episode numbers cannot be mapped.
      const f = await addFile(aliceSrc, `Shows/${RUN}-nonumbers.mp4`, {
        parsed: { kind: "movie", title: `${RUN} nonumbers`, confidence: 0.5 },
      });
      await db.title.deleteMany({ where: { ownerUserId: alice.id, ownerRef: "tmdb:tv:910003" } });
      await expect(matchOwnFilesToMetadata(db, alice, tmdb, { kind: "tv", id: "910003" }, [f])).rejects.toThrow();
      expect(await db.title.count({ where: { ownerUserId: alice.id, ownerRef: "tmdb:tv:910003" } })).toBe(0);
    });

    it("can create a title from the parsed file name without a metadata provider", async () => {
      const f = await addFile(aliceSrc, `${RUN}.Home.Video.2020.mp4`, {
        parsed: { kind: "movie", title: `${RUN} Home Video`, year: 2020, confidence: 0.8 },
      });
      const res = await matchOwnFilesToNewTitle(db, alice, [f]);
      expect(res).toMatchObject({ kind: "private", created: true, linked: 1 });
      const t = await db.title.findUniqueOrThrow({ where: { id: res.titleId } });
      expect(t).toMatchObject({ status: "PRIVATE", ownerUserId: alice.id, metadataSource: "FILENAME" });
    });

    it("refuses files that are not the caller's, without saying whether they exist", async () => {
      const bobFile = await addFile(bobSrc, `${RUN}-bob-only.mp4`);
      await expect(
        matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910001" }, [bobFile]),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        matchOwnFilesToMetadata(db, alice, tmdb, { kind: "movie", id: "910001" }, ["no-such-file"]),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(searchMetadataForOwnFile(db, alice, tmdb, bobFile)).rejects.toMatchObject({ code: "NOT_FOUND" });
      // A global file is not a user's file either.
      const g = await addFile(globalSrc, `${RUN}-global.mp4`);
      await expect(matchOwnFilesToNewTitle(db, alice, [g])).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });

  // ------------------------------------------------------------------ database rules

  describe("database invariants", () => {
    it("rejects a PRIVATE title without an owner and an owned title that is not PRIVATE", async () => {
      await expect(
        db.title.create({ data: { slug: `${RUN}-bad1`, name: `${RUN} bad1`, type: "MOVIE", status: "PRIVATE" } }),
      ).rejects.toThrow();
      await expect(
        db.title.create({
          data: {
            slug: `${RUN}-bad2`,
            name: `${RUN} bad2`,
            type: "MOVIE",
            status: "PUBLISHED",
            owner: { connect: { id: alice.id } },
          },
        }),
      ).rejects.toThrow();
      await expect(
        db.title.create({
          data: { slug: `${RUN}-bad3`, name: `${RUN} bad3`, type: "MOVIE", status: "DRAFT", ownerRef: "x:y" },
        }),
      ).rejects.toThrow();
    });

    it("cascades with the user", async () => {
      const temp = await user("temp");
      const t = await db.title.create({
        data: {
          slug: `${RUN}-temp`,
          name: `${RUN} temp`,
          type: "MOVIE",
          status: "PRIVATE",
          owner: { connect: { id: temp.id } },
        },
      });
      await db.user.delete({ where: { id: temp.id } });
      expect(await db.title.findUnique({ where: { id: t.id } })).toBeNull();
    });
  });

  // ------------------------------------------------------------------ catalog queries

  describe("catalog queries never show a private title to anybody else", () => {
    const name = () => `${RUN} Private Gem`;
    const names = (rows: { name: string }[]) => rows.map((r) => r.name);

    it("listTitles: owner sees it, other users, anonymous visitors and administrators do not", async () => {
      expect(names(await catalog.listTitles({ q: name() }, alice.id))).toContain(name());
      expect(names(await catalog.listTitles({ q: name() }, bob.id)).filter((x) => x === name())).toHaveLength(1);
      // (bob has his own private copy: it is a different title, never alice's)
      const bobRows = await catalog.listTitles({ q: name() }, bob.id);
      expect(bobRows.map((r) => r.id)).not.toContain(gemTitle.id);
      expect(await catalog.listTitles({ q: name() }, null)).toEqual([]);
      expect(await catalog.listTitles({ q: name() })).toEqual([]);
      expect(await catalog.listTitles({ q: name() }, admin.id)).toEqual([]);
    });

    it("library views: 'mine' shows it to the owner only; 'global' and anonymous never", async () => {
      expect((await catalog.listTitles({ lib: "mine" }, alice.id)).map((r) => r.id)).toContain(gemTitle.id);
      expect((await catalog.listTitles({ lib: "mine" }, bob.id)).map((r) => r.id)).not.toContain(gemTitle.id);
      expect((await catalog.listTitles({ lib: "global" }, alice.id)).map((r) => r.id)).not.toContain(gemTitle.id);
      expect((await catalog.listTitles({ lib: "all" }, null)).map((r) => r.id)).not.toContain(gemTitle.id);
    });

    it("getTitleBySlug: only the owner can open it", async () => {
      expect((await catalog.getTitleBySlug(gemTitle.slug, alice.id))?.id).toBe(gemTitle.id);
      expect(await catalog.getTitleBySlug(gemTitle.slug, bob.id)).toBeNull();
      expect(await catalog.getTitleBySlug(gemTitle.slug, admin.id)).toBeNull();
      expect(await catalog.getTitleBySlug(gemTitle.slug)).toBeNull();
      expect(await catalog.getTitleBySlug(gemTitle.slug, null)).toBeNull();
    });

    it("the owner's detail page counts only their own playable files", async () => {
      const t = await catalog.getTitleBySlug(gemTitle.slug, alice.id);
      expect(t && catalog.isPlayable(t)).toBe(true);
    });

    it("facets, shelves, spotlight, counts and the public JSON never include it", async () => {
      const before = await catalog.countPublished();
      expect(before).toBeGreaterThan(0);
      // Give the private title distinctive facets and shelf membership.
      await db.title.update({
        where: { id: gemTitle.id },
        data: {
          genres: [`${RUN}-secret-genre`],
          countries: [`${RUN}-secret-land`],
          language: `${RUN}-lang`,
          featured: true,
          backdropUrl: "https://x.test/b.jpg",
        },
      });
      const facetsOwner = await catalog.getFacets(alice.id);
      expect(facetsOwner.genres).toContain(`${RUN}-secret-genre`);
      for (const viewer of [undefined, null, bob.id, admin.id]) {
        const f = await catalog.getFacets(viewer);
        expect(f.genres).not.toContain(`${RUN}-secret-genre`);
        expect(f.regions).not.toContain(`${RUN}-secret-land`);
        expect(f.languages).not.toContain(`${RUN}-lang`);
        expect((await catalog.listShelf("movie", 500, viewer)).map((r) => r.id)).not.toContain(gemTitle.id);
      }
      expect((await catalog.listShelf("movie", 500, alice.id)).map((r) => r.id)).toContain(gemTitle.id);
      expect((await catalog.getSpotlight(50)).map((r) => r.id)).not.toContain(gemTitle.id);
      expect((await catalog.getCatalogJson()).items.map((i) => i.slug)).not.toContain(gemTitle.slug);
      expect(await catalog.countPublished()).toBe(before);
      expect(await catalog.countPublished(alice.id)).toBe(
        before + (await db.title.count({ where: ownPrivateTitleWhere(alice.id) })),
      );
    });

    it("related titles: never suggested to others and never leaks through a published title", async () => {
      await db.title.update({ where: { id: published.id }, data: { genres: [`${RUN}-secret-genre`] } });
      const probe = { id: published.id, genres: [`${RUN}-secret-genre`], director: null };
      expect((await catalog.getRelated(probe, 20, bob.id)).map((r) => r.id)).not.toContain(gemTitle.id);
      expect((await catalog.getRelated(probe, 20)).map((r) => r.id)).not.toContain(gemTitle.id);
      expect((await catalog.getRelated(probe, 20, alice.id)).map((r) => r.id)).toContain(gemTitle.id);
    });

    it("history and favourites: another user's private title never appears", async () => {
      await db.favorite.create({ data: { userId: alice.id, titleId: gemTitle.id } });
      await db.watchProgress.create({
        data: { userId: alice.id, titleId: gemTitle.id, mediaKey: "movie", positionSec: 60 },
      });
      expect((await catalog.getFavorites(alice.id)).map((t) => t.id)).toContain(gemTitle.id);
      expect((await catalog.getHistory(alice.id)).map((h) => h.titleId)).toContain(gemTitle.id);
      // Even a forged row for bob (the app refuses to create it) is filtered on read.
      await db.favorite.create({ data: { userId: bob.id, titleId: gemTitle.id } });
      await db.watchProgress.create({
        data: { userId: bob.id, titleId: gemTitle.id, mediaKey: "movie", positionSec: 5 },
      });
      expect((await catalog.getFavorites(bob.id)).map((t) => t.id)).not.toContain(gemTitle.id);
      expect((await catalog.getHistory(bob.id)).map((h) => h.titleId)).not.toContain(gemTitle.id);
    });

    it("a private title whose last file is gone is hidden, but stays manageable", async () => {
      const t = await db.title.create({
        data: {
          slug: `${RUN}-orphan`,
          name: `${RUN} Orphan`,
          type: "MOVIE",
          status: "PRIVATE",
          owner: { connect: { id: alice.id } },
        },
      });
      expect(await catalog.getTitleBySlug(t.slug, alice.id)).toBeNull();
      expect((await listOwnPrivateTitles(db, alice)).map((x) => x.id)).toContain(t.id);
    });
  });

  // ------------------------------------------------------------------ playback

  describe("playback", () => {
    it("resolves sources for the owner only", async () => {
      const own = await resolveSources(db, { userId: alice.id, titleId: gemTitle.id });
      expect(own.title).not.toBeNull();
      if (own.title) expect(own.sources.length).toBeGreaterThan(0);
      for (const viewer of [bob.id, admin.id, null]) {
        expect(await resolveSources(db, { userId: viewer, titleId: gemTitle.id })).toEqual({ title: null });
      }
    });

    it("selectPlayback: other users get MEDIA_NOT_FOUND, never SOURCE_FORBIDDEN", async () => {
      expect(await selectPlayback(db, { titleId: gemTitle.id, userId: bob.id })).toMatchObject({
        ok: false,
        code: "MEDIA_NOT_FOUND",
        titleExists: false,
      });
      expect(await selectPlayback(db, { titleId: gemTitle.id, userId: alice.id, fileId: aliceGemFile })).toMatchObject({
        ok: true,
      });
    });
  });

  // ------------------------------------------------------------------ matching boundaries

  describe("matching", () => {
    it("candidates for a user include their own private titles and nobody else's", async () => {
      const f = await addFile(aliceSrc, `${RUN}-candidate.mp4`);
      const mine = await searchTitleCandidates(db, alice, f, `${RUN} Private Gem`);
      expect(mine.map((c) => c.titleId)).toContain(gemTitle.id);
      const bobFile = await addFile(bobSrc, `${RUN}-candidate-bob.mp4`);
      const theirs = await searchTitleCandidates(db, bob, bobFile, `${RUN} Private Gem`);
      expect(theirs.map((c) => c.titleId)).not.toContain(gemTitle.id);
    });

    it("a user cannot link their file to somebody else's private title", async () => {
      const bobFile = await addFile(bobSrc, `${RUN}-link-bob.mp4`);
      await expect(confirmOwnMatch(db, bob, { fileIds: [bobFile], titleId: gemTitle.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      // Nor a draft.
      await expect(confirmOwnMatch(db, bob, { fileIds: [bobFile], titleId: draft.id })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });

    it("automatic matching: global sources ignore private titles, owners may use their own", async () => {
      const autoName = `${RUN} Auto Pick`;
      const t = await db.title.create({
        data: {
          slug: `${RUN}-auto`,
          name: autoName,
          year: 2001,
          type: "MOVIE",
          status: "PRIVATE",
          owner: { connect: { id: alice.id } },
        },
      });
      const path = `${autoName.replace(/ /g, ".")}.2001.1080p.mp4`;
      const parsed = { kind: "movie", title: autoName, year: 2001, confidence: 0.95 };
      const gFile = await addFile(globalSrc, path, { parsed, matchStatus: "UNMATCHED" });
      const bFile = await addFile(bobSrc, path, { parsed, matchStatus: "UNMATCHED" });
      const aFile = await addFile(aliceSrc, path, { parsed, matchStatus: "UNMATCHED" });
      await autoMatchSource(db, globalSrc);
      await autoMatchSource(db, bobSrc);
      await autoMatchSource(db, aliceSrc);
      expect((await db.mediaFile.findUniqueOrThrow({ where: { id: gFile } })).titleId).not.toBe(t.id);
      expect((await db.mediaFile.findUniqueOrThrow({ where: { id: bFile } })).titleId).not.toBe(t.id);
      expect((await db.mediaFile.findUniqueOrThrow({ where: { id: aFile } })).titleId).toBe(t.id);
    });

    it("unmatching returns the file to review and the title stays until deleted", async () => {
      const f = await addFile(aliceSrc, `${RUN}-unmatch.mp4`);
      await confirmOwnMatch(db, alice, { fileIds: [f], titleId: gemTitle.id });
      await unmatchOwn(db, alice, f);
      expect(await db.mediaFile.findUniqueOrThrow({ where: { id: f } })).toMatchObject({
        titleId: null,
        matchStatus: "NEEDS_REVIEW",
      });
      expect(await db.title.findUnique({ where: { id: gemTitle.id } })).not.toBeNull();
    });
  });

  // ------------------------------------------------------------------ administrators

  describe("administrators", () => {
    it("have no access path to a private title", async () => {
      await expect(assertPublicTitle(db, gemTitle.id)).rejects.toThrow();
      const season = await db.season
        .findFirstOrThrow({ where: { title: { ownerRef: "tmdb:tv:910003" } } })
        .catch(() => null);
      if (season) {
        await expect(assertPublicSeason(db, season.id)).rejects.toThrow();
        const ep = await db.episode.findFirstOrThrow({ where: { seasonId: season.id } });
        await expect(assertPublicEpisode(db, ep.id)).rejects.toThrow();
      }
      await expect(assertPublicTitle(db, published.id)).resolves.toBeUndefined();
    });

    it("cannot map a global file to a private title", async () => {
      const g = await addFile(globalSrc, `${RUN}-admin-map.mp4`);
      await expect(confirmMatch(db, [g], gemTitle.id)).rejects.toThrow();
      expect((await db.mediaFile.findUniqueOrThrow({ where: { id: g } })).titleId).toBeNull();
    });

    it("do not see private titles in duplicate checks or title lists", async () => {
      const dup = await findDuplicates(db, "tmdb", { kind: "movie", id: "999999" }, { name: `${RUN} Private Gem` });
      expect(dup.likely.map((t) => t.id)).not.toContain(gemTitle.id);
      const adminList = await db.title.findMany({ where: { ...PUBLIC_CATALOG_ONLY, name: { startsWith: RUN } } });
      expect(adminList.map((t) => t.id)).not.toContain(gemTitle.id);
      expect(adminList.map((t) => t.id)).toContain(published.id);
      expect(adminList.map((t) => t.id)).toContain(draft.id);
    });

    it("see no private title through the private-source diagnostics", async () => {
      const rows = await privateDiagnostics(db, admin);
      expect(JSON.stringify(rows)).not.toContain(gemTitle.id);
      expect(JSON.stringify(rows)).not.toContain("Private Gem");
    });

    it("canSeeTitle agrees with the database filter", async () => {
      const row = await db.title.findUniqueOrThrow({ where: { id: gemTitle.id } });
      expect(canSeeTitle(row, alice.id)).toBe(true);
      expect(canSeeTitle(row, bob.id)).toBe(false);
      expect(canSeeTitle(row, admin.id)).toBe(false);
    });
  });

  // ------------------------------------------------------------------ management

  describe("management", () => {
    it("lists only the caller's private titles", async () => {
      const mine = await listOwnPrivateTitles(db, alice);
      expect(mine.map((t) => t.id)).toContain(gemTitle.id);
      const theirs = await listOwnPrivateTitles(db, bob);
      expect(theirs.map((t) => t.id)).not.toContain(gemTitle.id);
      expect((await listOwnPrivateTitles(db, admin)).map((t) => t.id)).not.toContain(gemTitle.id);
    });

    it("only the owner can delete; files return to review", async () => {
      await expect(deleteOwnPrivateTitle(db, bob, gemTitle.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(deleteOwnPrivateTitle(db, admin, gemTitle.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(deleteOwnPrivateTitle(db, alice, published.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.title.findUnique({ where: { id: published.id } })).not.toBeNull();

      await deleteOwnPrivateTitle(db, alice, gemTitle.id);
      expect(await db.title.findUnique({ where: { id: gemTitle.id } })).toBeNull();
      expect(await db.mediaFile.findUniqueOrThrow({ where: { id: aliceGemFile } })).toMatchObject({
        titleId: null,
        matchStatus: "NEEDS_REVIEW",
      });
      const review = await listOwnMedia(db, alice, { status: "NEEDS_REVIEW", take: 200 });
      expect(review.items.map((i) => i.id)).toContain(aliceGemFile);
    });
  });
});
