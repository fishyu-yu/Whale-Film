import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { privateDiagnostics, toConnectionView, connectionSelect } from "@/server/cloud/connections";
import { checkSourceHealth, dueHealthChecks, runHealthChecks, type HealthDeps } from "@/server/cloud/health";
import { resolveSources } from "@/server/cloud/source-resolver";
import { ProviderError, type MediaProvider } from "@/server/providers/types";
import { connect, DB_URL, fakeMediaProvider, file, RUN } from "./helpers";

// Periodic source health probe against a real database, with a fake provider
// and a fake fetch (no network).
describe.skipIf(!DB_URL)("source health (PostgreSQL)", () => {
  const db = connect();
  let n = 0;
  const admin = { id: `${RUN}-admin`, role: "admin" };
  const alice = { id: `${RUN}-alice`, role: null };

  const mkSource = async (over: Record<string, unknown> = {}) =>
    (
      await db.mediaSource.create({
        data: { name: `${RUN} src ${n++}`, provider: "demo", status: "CONNECTED", ...over } as never,
      })
    ).id;
  const mkFile = (sourceId: string, path: string, over: Record<string, unknown> = {}) =>
    db.mediaFile.create({
      data: {
        sourceId,
        fileKey: path,
        name: path,
        path,
        mimeType: "video/mp4",
        matchStatus: "NEEDS_REVIEW",
        ...over,
      },
    });

  /** Provider whose connection check and playback URL are controlled by the test. */
  function provider(
    opts: { connection?: () => Promise<{ ok: boolean; message?: string; authorizationRequired?: boolean }> } = {},
  ) {
    const base = fakeMediaProvider({ files: [file("a.mp4")] });
    const p: MediaProvider & { disconnected: number; playbackCalls: number } = {
      ...base,
      disconnected: 0,
      playbackCalls: 0,
      validateConnection: (opts.connection ?? (async () => ({ ok: true as const }))) as never,
      getPlaybackSource: async (key) => {
        p.playbackCalls++;
        return { url: `https://cdn.example/${key}?sig=SECRET-SIGNATURE`, mimeType: "video/mp4" };
      },
      disconnect: async () => {
        p.disconnected++;
      },
    };
    return p;
  }

  const rangeOk = async () =>
    new Response(null, { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-1/100" } });
  const forbidden = async () => new Response(null, { status: 403, headers: { "content-type": "text/html" } });

  const deps = (p: MediaProvider, fetch = rangeOk, now?: () => Date): HealthDeps => ({
    providerFor: () => p,
    origin: "https://site.example",
    fetch: fetch as never,
    now,
  });

  beforeAll(async () => {
    for (const u of [admin, alice]) {
      await db.user.create({ data: { id: u.id, name: u.id, email: `${u.id}@example.test`, role: u.role } });
    }
  });
  afterAll(async () => {
    await db.mediaSource.deleteMany({ where: { name: { startsWith: RUN } } });
    await db.user.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
  });

  it("records HEALTHY after a good connection and a sample that plays, and stores the file's probe", async () => {
    const id = await mkSource();
    const f = await mkFile(id, "ok/a.mp4");
    const p = provider();
    const r = await checkSourceHealth(db, id, deps(p));
    expect(r).toEqual({ health: "HEALTHY", failures: 0, message: null });
    const s = await db.mediaSource.findUniqueOrThrow({ where: { id } });
    expect(s).toMatchObject({ health: "HEALTHY", healthFailures: 0, healthMessage: null });
    expect(s.healthCheckedAt).toBeInstanceOf(Date);
    expect(s.healthDetail).toMatchObject({ connection: { ok: true }, sample: { ok: true, status: 206 } });
    const probed = await db.mediaFile.findUniqueOrThrow({ where: { id: f.id } });
    expect(probed.probedAt).toBeInstanceOf(Date);
    expect(probed.probe).toMatchObject({ ok: true });
    expect(p.disconnected).toBe(1);
  });

  it("never stores a signed playback URL in the health record", async () => {
    const id = await mkSource();
    await mkFile(id, "sig/a.mp4");
    await checkSourceHealth(db, id, deps(provider()));
    const s = await db.mediaSource.findUniqueOrThrow({ where: { id } });
    expect(JSON.stringify(s.healthDetail)).not.toContain("SECRET-SIGNATURE");
    expect(JSON.stringify(s.healthMessage)).not.toContain("SECRET-SIGNATURE");
  });

  it("is HEALTHY with nothing to sample (empty source)", async () => {
    const id = await mkSource();
    const p = provider();
    expect(await checkSourceHealth(db, id, deps(p))).toMatchObject({ health: "HEALTHY" });
    expect(p.playbackCalls).toBe(0);
    expect((await db.mediaSource.findUniqueOrThrow({ where: { id } })).healthDetail).toMatchObject({ sample: null });
  });

  it("is DEGRADED when the sample does not play, with the reason", async () => {
    const id = await mkSource();
    await mkFile(id, "bad/a.mp4");
    const r = await checkSourceHealth(db, id, deps(provider(), forbidden));
    expect(r.health).toBe("DEGRADED");
    expect(r.message).toContain("403");
    expect(await db.mediaSource.findUniqueOrThrow({ where: { id } })).toMatchObject({
      health: "DEGRADED",
      healthFailures: 1,
    });
  });

  it("is DEGRADED after one failed connection and DOWN after two, then recovers", async () => {
    const id = await mkSource();
    let up = false;
    const p = provider({ connection: async () => (up ? { ok: true } : { ok: false, message: "timeout" }) });
    expect((await checkSourceHealth(db, id, deps(p))).health).toBe("DEGRADED");
    const second = await checkSourceHealth(db, id, deps(p));
    expect(second).toMatchObject({ health: "DOWN", failures: 2, message: "timeout" });
    up = true;
    expect(await checkSourceHealth(db, id, deps(p))).toMatchObject({ health: "HEALTHY", failures: 0 });
  });

  it("records a thrown provider error as a failed connection without throwing", async () => {
    const id = await mkSource();
    const p = provider({
      connection: async () => {
        throw new ProviderError("upstream exploded", "UPSTREAM");
      },
    });
    expect(await checkSourceHealth(db, id, deps(p))).toMatchObject({
      health: "DEGRADED",
      message: "upstream exploded",
    });
    expect(p.disconnected).toBe(1);
  });

  it("is DOWN at once when the provider needs authorisation again", async () => {
    const id = await mkSource();
    const p = provider({
      connection: async () => ({ ok: false, message: "token expired", authorizationRequired: true }),
    });
    expect(await checkSourceHealth(db, id, deps(p))).toMatchObject({ health: "DOWN", message: "需要重新授权" });
  });

  it("survives a provider that cannot produce a playback URL", async () => {
    const id = await mkSource();
    await mkFile(id, "nourl/a.mp4");
    const p = provider();
    p.getPlaybackSource = async () => {
      throw new ProviderError("no such object", "NOT_FOUND");
    };
    const r = await checkSourceHealth(db, id, deps(p));
    expect(r.health).toBe("DEGRADED");
    expect(r.message).toContain("无法获取播放地址");
  });

  // ------------------------------------------------------------------ scheduling

  describe("scheduling", () => {
    const t0 = new Date("2026-10-18T12:00:00Z");
    const minutes = (m: number) => new Date(t0.getTime() + m * 60_000);

    it("selects sources never checked or checked before the interval, oldest first, within the batch limit", async () => {
      const never = await mkSource();
      const stale = await mkSource({ healthCheckedAt: minutes(-90) });
      const fresh = await mkSource({ healthCheckedAt: minutes(-5) });
      const due = (await dueHealthChecks(db, { intervalMin: 30, limit: 500, now: t0 })).map((d) => d.id);
      expect(due).toContain(never);
      expect(due).toContain(stale);
      expect(due).not.toContain(fresh);
      expect(due.indexOf(never)).toBeLessThan(due.indexOf(stale));
      const one = await dueHealthChecks(db, { intervalMin: 30, limit: 1, now: t0 });
      expect(one).toHaveLength(1);
    });

    it("skips disabled, disconnected, unsupported and unauthorised sources and providers that cannot play", async () => {
      const disabled = await mkSource({ enabled: false });
      const disconnected = await mkSource({ status: "DISCONNECTED" });
      const unsupported = await mkSource({ status: "UNSUPPORTED" });
      const needsAuth = await mkSource({ status: "AUTHORIZATION_REQUIRED" });
      const quark = await mkSource({ provider: "quark" });
      const due = (await dueHealthChecks(db, { intervalMin: 30, limit: 500, now: t0 })).map((d) => d.id);
      for (const id of [disabled, disconnected, unsupported, needsAuth, quark]) expect(due).not.toContain(id);
    });

    it("runHealthChecks checks the due sources, counts failures and leaves fresh ones alone", async () => {
      await db.mediaSource.updateMany({ where: { name: { startsWith: RUN } }, data: { healthCheckedAt: t0 } });
      const a = await mkSource({ healthCheckedAt: minutes(-60) });
      const b = await mkSource({ healthCheckedAt: minutes(-61) });
      await mkFile(b, "run/b.mp4");
      let calls = 0;
      const p = provider();
      const run = await runHealthChecks(
        db,
        {
          providerFor: () => {
            calls++;
            return p;
          },
          origin: "https://site.example",
          fetch: forbidden as never,
          now: () => t0,
        },
        { intervalMin: 30, limit: 50 },
      );
      expect(run.checked).toBeGreaterThanOrEqual(2);
      expect(calls).toBe(run.checked);
      expect(run.failed).toBeGreaterThanOrEqual(1); // b: sample returns 403
      expect((await db.mediaSource.findUniqueOrThrow({ where: { id: a } })).health).toBe("HEALTHY");
      expect((await db.mediaSource.findUniqueOrThrow({ where: { id: b } })).health).toBe("DEGRADED");
      // Everything was just checked: nothing is due now.
      const stillDue = (await dueHealthChecks(db, { intervalMin: 30, limit: 500, now: t0 })).map((d) => d.id);
      expect(stillDue).not.toContain(a);
      expect(stillDue).not.toContain(b);
    });

    it("one broken source does not stop the rest of the batch", async () => {
      const x = await mkSource({ healthCheckedAt: minutes(-120), secrets: "BROKEN" });
      const y = await mkSource({ healthCheckedAt: minutes(-119) });
      const p = provider();
      const run = await runHealthChecks(
        db,
        {
          providerFor: (s) => {
            if (s.secrets === "BROKEN") throw new Error("cannot decrypt");
            return p;
          },
          origin: "https://site.example",
          fetch: rangeOk as never,
          now: () => t0,
        },
        { intervalMin: 30, limit: 50 },
      );
      expect(run.checked).toBeGreaterThanOrEqual(2);
      expect(await db.mediaSource.findUniqueOrThrow({ where: { id: x } })).toMatchObject({
        health: "DEGRADED",
        healthMessage: "cannot decrypt",
      });
      expect((await db.mediaSource.findUniqueOrThrow({ where: { id: y } })).health).toBe("HEALTHY");
    });
  });

  // ------------------------------------------------------------------ where health shows up

  describe("visibility", () => {
    it("the player source list carries health and demotes a DOWN source", async () => {
      const title = await db.title.create({
        data: { slug: `${RUN}-hv`, name: `${RUN} hv`, type: "MOVIE", status: "PUBLISHED" },
      });
      const down = await mkSource({ health: "DOWN", healthCheckedAt: new Date(), priority: 0 });
      const ok = await mkSource({ health: "HEALTHY", healthCheckedAt: new Date(), priority: 5 });
      const fDown = await mkFile(down, "hv/down.mp4", { titleId: title.id, matchStatus: "CONFIRMED" });
      const fOk = await mkFile(ok, "hv/ok.mp4", { titleId: title.id, matchStatus: "CONFIRMED" });
      const r = await resolveSources(db, { userId: null, titleId: title.id });
      if (!r.title) throw new Error("title");
      // The lower priority number would win without the health demotion.
      expect(r.sources.map((s) => s.fileId)).toEqual([fOk.id, fDown.id]);
      expect(r.sources.map((s) => s.health)).toEqual(["HEALTHY", "DOWN"]);
      expect(r.sources[1].playable).toBe(true); // informational: a DOWN source is not blocked
      expect(r.sources[0].healthCheckedAt).toEqual(expect.any(String));
    });

    it("connection views carry health for the owner; diagnostics show level and time only", async () => {
      const id = await mkSource({
        scope: "PRIVATE",
        ownerUserId: alice.id,
        provider: "mock-cloud",
        health: "DEGRADED",
        healthMessage: "文件返回 HTTP 403 (movie-secret-name.mp4)",
        healthCheckedAt: new Date(),
      });
      const row = await db.mediaSource.findUniqueOrThrow({ where: { id }, select: connectionSelect });
      const view = toConnectionView(row);
      expect(view.health).toMatchObject({ health: "DEGRADED", label: "部分异常" });
      expect(view.health.message).toContain("403");

      const rows = await privateDiagnostics(db, admin);
      const mine = rows.find((r) => r.id === id)!;
      expect(mine).toMatchObject({ health: "DEGRADED" });
      expect(JSON.stringify(mine)).not.toContain("movie-secret-name");
    });
  });
});
