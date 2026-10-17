import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cancelAuth, getAuthStatus, mockPhoneStep, startAuth } from "@/server/cloud/auth-session";
import { decryptJson } from "@/server/crypto";
import { disconnectConnection } from "@/server/cloud/connections";
import { addSyncRoot, browseFolders, listSyncRoots, removeSyncRoot, updateSyncRoot } from "@/server/cloud/folders";
import { providerForSource } from "@/server/cloud/provider-factory";
import { enqueueSync, runQueuedSync } from "@/server/cloud/sync-queue";
import { ProviderError, type ProviderFile } from "@/server/providers/types";
import { runSyncJob } from "@/server/sync-core";
import { connect, DB_URL, RUN } from "./helpers";

describe.skipIf(!DB_URL)("QR authorisation and folder sync (PostgreSQL)", () => {
  const db = connect();
  let n = 0;
  const mkUser = async (name: string, role: string | null = null) => {
    const id = `${RUN}-${name}-${n++}`;
    await db.user.create({ data: { id, name, email: `${id}@example.test`, role } });
    return { id, role };
  };
  let admin: { id: string; role: string | null };
  let alice: { id: string; role: string | null };
  let bob: { id: string; role: string | null };

  beforeAll(async () => {
    process.env.CLOUD_MOCK_AUTH = "true";
    admin = await mkUser("admin", "admin");
    alice = await mkUser("alice");
    bob = await mkUser("bob");
  });

  afterAll(async () => {
    delete process.env.CLOUD_MOCK_AUTH;
    await db.mediaSource.deleteMany({
      where: { OR: [{ ownerUserId: { startsWith: RUN } }, { name: { startsWith: RUN } }] },
    });
    await db.user.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  /** Runs the whole simulated flow for a user and returns the connection id. */
  async function connectMock(actor: { id: string; role: string | null }, scope: "PRIVATE" | "GLOBAL" = "PRIVATE") {
    const s = await startAuth(db, actor, { provider: "mock", scope });
    await mockPhoneStep(db, actor, s.id, "scan");
    const done = await mockPhoneStep(db, actor, s.id, "confirm");
    expect(done.status).toBe("SUCCESS");
    return done.connectionId!;
  }

  // ------------------------------------------------------------ authorisation

  describe("QR authorisation", () => {
    it("walks WAITING → SCANNED → SUCCESS and creates a PRIVATE connection owned by the caller", async () => {
      const s = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      expect(s).toMatchObject({ status: "WAITING", provider: "mock", scope: "PRIVATE", simulated: true });
      expect(s.qrPayload).toContain("测试模拟");
      expect(new Date(s.expiresAt).getTime()).toBeGreaterThan(Date.now());

      expect((await getAuthStatus(db, alice, s.id)).status).toBe("WAITING");
      expect((await mockPhoneStep(db, alice, s.id, "scan")).status).toBe("SCANNED");
      const done = await mockPhoneStep(db, alice, s.id, "confirm");
      expect(done.status).toBe("SUCCESS");

      const src = await db.mediaSource.findUniqueOrThrow({ where: { id: done.connectionId! } });
      expect(src).toMatchObject({
        scope: "PRIVATE",
        ownerUserId: alice.id,
        provider: "mock-cloud",
        status: "CONNECTED",
        sharedPlayback: true,
      });
      // The credential is stored encrypted and is not part of any status response.
      expect(src.secrets).toBeTruthy();
      expect(src.secrets).not.toContain("mockToken");
      expect(decryptJson<{ mockToken: string }>(src.secrets!).mockToken).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.stringify(done)).not.toContain(decryptJson<{ mockToken: string }>(src.secrets!).mockToken);
    });

    it("binds the connection to the session's user, never to somebody else", async () => {
      const s = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      // Bob cannot read, cancel, advance or complete Alice's session.
      await expect(getAuthStatus(db, bob, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(cancelAuth(db, bob, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(mockPhoneStep(db, bob, s.id, "confirm")).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(getAuthStatus(db, admin, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await getAuthStatus(db, alice, s.id)).status).toBe("WAITING");
      expect(await db.mediaSource.count({ where: { ownerUserId: bob.id } })).toBe(0);
    });

    it("completes once: replays and parallel polls create a single connection", async () => {
      const s = await startAuth(db, bob, { provider: "mock", scope: "PRIVATE" });
      await mockPhoneStep(db, bob, s.id, "scan");
      // Make the session ready, then poll from several requests at once.
      const raw = await db.cloudAuthSession.findUniqueOrThrow({ where: { id: s.id } });
      const { applyMockStep } = await import("@/server/cloud/auth-provider");
      const { encryptJson } = await import("@/server/crypto");
      const state = applyMockStep(decryptJson(raw.providerState!), "confirm");
      await db.cloudAuthSession.update({ where: { id: s.id }, data: { providerState: encryptJson(state) } });

      const results = await Promise.all([1, 2, 3, 4].map(() => getAuthStatus(db, bob, s.id)));
      expect(results.every((r) => r.status === "SUCCESS" || r.status === "CONFIRMING")).toBe(true);
      const final = await getAuthStatus(db, bob, s.id);
      expect(final.status).toBe("SUCCESS");
      const again = await getAuthStatus(db, bob, s.id);
      expect(again.connectionId).toBe(final.connectionId);
      expect(await db.mediaSource.count({ where: { ownerUserId: bob.id, providerAccountId: { not: null } } })).toBe(
        await db.mediaSource.count({ where: { ownerUserId: bob.id } }),
      );
      const forSession = await db.mediaSource.count({ where: { id: final.connectionId! } });
      expect(forSession).toBe(1);
      // A finished session cannot be advanced again.
      await expect(mockPhoneStep(db, bob, s.id, "confirm")).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("expires strictly", async () => {
      const s = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      await mockPhoneStep(db, alice, s.id, "scan");
      const late = new Date(new Date(s.expiresAt).getTime() + 1000);
      const expired = await getAuthStatus(db, alice, s.id, late);
      expect(expired.status).toBe("EXPIRED");
      // Even a confirmed phone cannot complete an expired session.
      await db.cloudAuthSession.update({ where: { id: s.id }, data: { status: "WAITING" } });
      const raw = await db.cloudAuthSession.findUniqueOrThrow({ where: { id: s.id } });
      const { applyMockStep } = await import("@/server/cloud/auth-provider");
      const { encryptJson } = await import("@/server/crypto");
      await db.cloudAuthSession.update({
        where: { id: s.id },
        data: { providerState: encryptJson(applyMockStep(decryptJson(raw.providerState!), "confirm")) },
      });
      const before = await db.mediaSource.count({ where: { ownerUserId: alice.id } });
      expect((await getAuthStatus(db, alice, s.id, late)).status).toBe("EXPIRED");
      expect(await db.mediaSource.count({ where: { ownerUserId: alice.id } })).toBe(before);
    });

    it("supports cancel and replaces an older QR code when a new one starts", async () => {
      const first = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      expect((await cancelAuth(db, alice, first.id)).status).toBe("CANCELLED");
      const a = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      const b = await startAuth(db, alice, { provider: "mock", scope: "PRIVATE" });
      expect((await getAuthStatus(db, alice, a.id)).status).toBe("CANCELLED");
      expect((await getAuthStatus(db, alice, b.id)).status).toBe("WAITING");
    });

    it("lets only administrators start a GLOBAL authorisation, and never shares it automatically", async () => {
      await expect(startAuth(db, alice, { provider: "mock", scope: "GLOBAL" })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const id = await connectMock(admin, "GLOBAL");
      const src = await db.mediaSource.findUniqueOrThrow({ where: { id } });
      expect(src).toMatchObject({ scope: "GLOBAL", ownerUserId: null, sharedPlayback: false });
      await db.mediaSource.delete({ where: { id } });
    });

    it("reports Quark as unsupported without starting anything", async () => {
      const before = await db.mediaSource.count();
      const s = await startAuth(db, alice, { provider: "quark", scope: "PRIVATE" });
      expect(s.status).toBe("UNSUPPORTED");
      expect(s.qrPayload).toBeUndefined();
      expect(s.message).toContain("BLOCKED_BY_EXTERNAL_AUTHORIZATION");
      expect((await getAuthStatus(db, alice, s.id)).status).toBe("UNSUPPORTED");
      expect(await db.mediaSource.count()).toBe(before);
    });

    it("rejects unknown providers and disables the mock flow outside development", async () => {
      await expect(startAuth(db, alice, { provider: "nope", scope: "PRIVATE" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      delete process.env.CLOUD_MOCK_AUTH;
      await expect(startAuth(db, alice, { provider: "mock", scope: "PRIVATE" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      process.env.CLOUD_MOCK_AUTH = "true";
    });
  });

  // ------------------------------------------------------------ folders and sync

  describe("folders and sync", () => {
    let aliceConn: string;
    let bobConn: string;

    beforeAll(async () => {
      aliceConn = await connectMock(alice);
      bobConn = await connectMock(bob);
    });

    it("browses folders of the caller's own connection only", async () => {
      const root = await browseFolders(db, alice, aliceConn);
      expect(root.map((f) => f.name)).toEqual(["Movies", "Shows", "Test"]);
      const movies = await browseFolders(db, alice, aliceConn, { parentPath: "Movies", query: "sintel" });
      expect(movies.map((f) => f.name)).toEqual(["Sintel (2010)"]);
      await expect(browseFolders(db, bob, aliceConn)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(browseFolders(db, admin, aliceConn)).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("never calls out to the network while browsing, selecting folders or syncing", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network call attempted"));
      try {
        await browseFolders(db, alice, aliceConn, { parentPath: "Shows" });
        await expect(
          addSyncRoot(db, alice, aliceConn, { folderPath: "http://169.254.169.254/latest" }),
        ).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("validates sync folders against the provider and rejects traversal", async () => {
      await expect(addSyncRoot(db, alice, aliceConn, { folderPath: "Nope/Missing" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(addSyncRoot(db, alice, aliceConn, { folderPath: "../etc" })).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      await expect(addSyncRoot(db, bob, aliceConn, { folderPath: "Movies" })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await listSyncRoots(db, alice, aliceConn)).toEqual([]);
    });

    it("syncs only the selected folders, honours excludes, and is idempotent", async () => {
      const root = await addSyncRoot(db, alice, aliceConn, { folderPath: "Movies", excludes: ["Spring (2019)"] });
      await addSyncRoot(db, alice, aliceConn, { folderPath: "Shows/Caminandes", recursive: true });
      expect(root).toMatchObject({ folderPath: "Movies", recursive: true });
      // Selecting the same folder again updates it instead of duplicating it.
      await addSyncRoot(db, alice, aliceConn, { folderPath: "Movies", excludes: ["Spring (2019)"] });
      expect(await db.cloudSyncRoot.count({ where: { sourceId: aliceConn } })).toBe(2);

      const job = await enqueueSync(db, alice, aliceConn);
      // Only one sync at a time per connection.
      await expect(enqueueSync(db, alice, aliceConn)).rejects.toMatchObject({ code: "CONFLICT" });
      await runQueuedSync(db, job.id);
      const done = await db.syncJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.status).toBe("SUCCEEDED");

      const files = await db.mediaFile.findMany({
        where: { sourceId: aliceConn },
        select: { path: true, resolutionHeight: true },
      });
      const paths = files.map((f) => f.path);
      expect(paths.every((p) => p.startsWith("Movies/") || p.startsWith("Shows/Caminandes/"))).toBe(true);
      expect(paths.some((p) => p.includes("Spring (2019)"))).toBe(false);
      expect(paths.some((p) => p.startsWith("Test/"))).toBe(false);
      expect(paths).toContain("Movies/Sintel (2010)/Sintel.2010.480p.webm");
      expect(files.find((f) => f.path.includes("Sintel"))?.resolutionHeight).toBe(480);
      const count = files.length;
      expect(count).toBeGreaterThan(5);

      // Re-running adds nothing.
      const job2 = await enqueueSync(db, alice, aliceConn);
      await runQueuedSync(db, job2.id);
      const second = await db.syncJob.findUniqueOrThrow({ where: { id: job2.id } });
      expect(second).toMatchObject({ status: "SUCCEEDED", filesAdded: 0 });
      expect(await db.mediaFile.count({ where: { sourceId: aliceConn } })).toBe(count);

      // The same remote ids on another connection are separate rows, never overwritten.
      const other = await addSyncRoot(db, bob, bobConn, { folderPath: "Movies/Sintel (2010)" });
      expect(other.folderPath).toBe("Movies/Sintel (2010)");
      const job3 = await enqueueSync(db, bob, bobConn);
      await runQueuedSync(db, job3.id);
      expect(await db.mediaFile.count({ where: { sourceId: bobConn } })).toBe(1);
      expect(await db.mediaFile.count({ where: { sourceId: aliceConn } })).toBe(count);
      const sintel = "Movies/Sintel (2010)/Sintel.2010.480p.webm";
      expect(await db.mediaFile.count({ where: { fileKey: sintel, sourceId: { in: [aliceConn, bobConn] } } })).toBe(2);

      // Dropping a folder keeps its titles and rows but marks the files unavailable on the next sync.
      const roots = await listSyncRoots(db, alice, aliceConn);
      const shows = roots.find((r) => r.folderPath === "Shows/Caminandes")!;
      await updateSyncRoot(db, alice, aliceConn, shows.id, { enabled: false });
      const job4 = await enqueueSync(db, alice, aliceConn);
      await runQueuedSync(db, job4.id);
      const missing = await db.mediaFile.count({ where: { sourceId: aliceConn, missing: true } });
      expect(missing).toBe(3);
      await removeSyncRoot(db, alice, aliceConn, shows.id);
      await expect(removeSyncRoot(db, bob, aliceConn, shows.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("cannot touch another connection's folders through a mismatched id", async () => {
      const mine = await addSyncRoot(db, bob, bobConn, { folderPath: "Test" });
      // Alice names her own connection but Bob's root id.
      await expect(updateSyncRoot(db, alice, aliceConn, mine.id, { enabled: false })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(removeSyncRoot(db, alice, aliceConn, mine.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await db.cloudSyncRoot.count({ where: { id: mine.id } })).toBe(1);
    });

    it("resumes a failed folder sync at the folder and page where it stopped", async () => {
      const src = await db.mediaSource.create({
        data: { name: `${RUN} resume`, provider: "demo", status: "CONNECTED" },
      });
      await db.cloudSyncRoot.createMany({
        data: [
          { sourceId: src.id, remoteFolderId: "a", folderName: "a", folderPath: "a" },
          { sourceId: src.id, remoteFolderId: "b", folderName: "b", folderPath: "b" },
        ],
      });
      const all: ProviderFile[] = ["a/1.mp4", "b/1.mp4", "b/2.mp4", "b/3.mp4"].map((p) => ({
        key: p,
        name: p.split("/").pop()!,
        path: p,
        mimeType: "video/mp4",
        folderId: p.split("/")[0],
      }));
      const listed: string[] = [];
      let failOnce = true;
      const provider = {
        getCapabilities: () => ({
          supported: true,
          listFiles: true,
          playback: true,
          expiringUrls: false,
          requiresCredentials: false,
          authorization: "none" as const,
        }),
        validateConnection: async () => ({ ok: true as const }),
        async listFiles(opts?: { path?: string; cursor?: string; pageSize?: number }) {
          const inFolder = all.filter((f) => f.path.startsWith(`${opts?.path}/`));
          const start = Number(opts?.cursor ?? 0);
          listed.push(`${opts?.path}:${start}`);
          if (opts?.path === "b" && start === 1 && failOnce) {
            failOnce = false;
            throw new ProviderError("auth expired", "AUTH");
          }
          const end = start + 1;
          return { files: inFolder.slice(start, end), nextCursor: end < inFolder.length ? String(end) : null };
        },
        getFileInfo: async () => null,
        getPlaybackSource: async () => ({ url: "https://example.test/x", mimeType: "video/mp4" }),
        disconnect: async () => {},
      };

      const job = await db.syncJob.create({ data: { sourceId: src.id, autoMatch: false } });
      await expect(runSyncJob(db, job.id, provider, { pageSize: 1, sleep: async () => {} })).rejects.toThrow();
      const failed = await db.syncJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(failed.status).toBe("FAILED");
      expect(failed.cursor).toBe("1|1");
      expect(await db.mediaFile.count({ where: { sourceId: src.id } })).toBe(2);

      listed.length = 0;
      await db.syncJob.update({ where: { id: job.id }, data: { status: "QUEUED" } });
      await runSyncJob(db, job.id, provider, { pageSize: 1, sleep: async () => {} });
      expect(listed).toEqual(["b:1", "b:2"]); // folder "a" is not scanned again
      const ok = await db.syncJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(ok.status).toBe("SUCCEEDED");
      expect(await db.mediaFile.count({ where: { sourceId: src.id, missing: false } })).toBe(4);
    });

    it("keeps the provider's credential out of the provider factory output and disconnects cleanly", async () => {
      const src = await db.mediaSource.findUniqueOrThrow({ where: { id: aliceConn } });
      const provider = providerForSource(src);
      expect(JSON.stringify(provider.getCapabilities())).not.toContain("mockToken");
      await disconnectConnection(db, alice, aliceConn);
      expect(await db.mediaSource.count({ where: { id: aliceConn } })).toBe(0);
      expect(await db.cloudSyncRoot.count({ where: { sourceId: aliceConn } })).toBe(0);
      expect(await db.mediaFile.count({ where: { sourceId: aliceConn } })).toBe(0);
    });
  });
});
