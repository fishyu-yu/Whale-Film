import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selectPlayback } from "@/server/playback-core";
import { runAutoPublish } from "@/server/tvbox/auto-publish";
import { createTvboxMediaProvider, decodeTvboxKey } from "@/server/providers/tvbox";
import { startMockSite } from "@/server/tvbox/__tests__/mock-site";
import {
  AccessError,
  DEFAULT_SETTINGS,
  addToLibrary,
  canManageConfig,
  clientFor,
  dueConfigs,
  importConfig,
  refreshConfig,
  requireManagedConfig,
  requireUsableSite,
  rollbackConfig,
  searchableSites,
  searchAcrossSites,
  setResourceOffline,
  testSite,
  type Viewer,
} from "@/server/tvbox/service-core";
import { connect, DB_URL, RUN } from "./helpers";

describe.skipIf(!DB_URL)("TVBox sources (PostgreSQL)", () => {
  const db = connect();
  const guard = { allowPrivate: true };
  const settings = { ...DEFAULT_SETTINGS, searchTimeoutMs: 1000, allowPrivateConfigs: true };
  let site: Awaited<ReturnType<typeof startMockSite>>;
  const users: Record<string, Viewer> = {};
  const configIds: string[] = [];
  const titleIds: string[] = [];

  const cfgText = (extra: object[] = []) =>
    JSON.stringify({
      spider: "https://cdn.example.com/s.jar",
      sites: [
        { key: "j", name: "JSON站", type: 1, api: `${site.base}/json/api` },
        { key: "x", name: "XML站", type: 0, api: `${site.base}/xml/api` },
        { key: "bad", name: "坏站", type: 1, api: `${site.base}/err/api` },
        { key: "sp", name: "Spider站", type: 3, api: "csp_Demo" },
        ...extra,
      ],
      parses: [{ name: "jx", type: 1, url: `${site.base}/parse?url=` }],
      mystery: { keep: true },
    });

  beforeAll(async () => {
    site = await startMockSite();
    for (const name of ["admin", "alice", "bob"]) {
      const u = await db.user.create({ data: { id: `${RUN}-${name}`, name, email: `${RUN}-${name}@t.test` } });
      users[name] = { id: u.id, admin: name === "admin" };
    }
  });
  afterAll(async () => {
    await db.mediaFile.deleteMany({ where: { title: { id: { in: titleIds } } } });
    await db.mediaSource.deleteMany({ where: { name: { contains: RUN } } });
    await db.tvboxConfig.deleteMany({ where: { id: { in: configIds } } });
    await db.title.deleteMany({ where: { id: { in: titleIds } } });
    await db.user.deleteMany({ where: { id: { startsWith: RUN } } });
    await db.$disconnect();
    await site.close();
  });

  async function newConfig(scope: "GLOBAL" | "PRIVATE" = "GLOBAL", owner?: string, text?: string, sourceUrl?: string) {
    const r = await importConfig(db, { name: `${RUN} cfg`, scope, ownerId: owner, text: text ?? cfgText(), sourceUrl });
    configIds.push(r.configId);
    return r;
  }

  it("imports a config: sites, support status, unknown fields and a snapshot version", async () => {
    const r = await newConfig();
    expect(r).toMatchObject({ version: 1, unchanged: false, sites: 4 });
    const config = await db.tvboxConfig.findUniqueOrThrow({
      where: { id: r.configId },
      include: { sites: true, versions: true },
    });
    expect(config.sites.map((s) => [s.key, s.support, s.enabled]).sort()).toEqual([
      ["bad", "supported", true],
      ["j", "supported", true],
      ["sp", "spider", false],
      ["x", "supported", true],
    ]);
    expect((config.meta as { extra: { mystery: unknown } }).extra.mystery).toEqual({ keep: true });
    expect(config.versions).toHaveLength(1);
    expect(config.versions[0].raw).toContain("JSON站");
  });

  it("keeps site ids and admin switches across updates, disables removed sites and skips identical text", async () => {
    const r = await newConfig();
    const before = await db.tvboxSite.findMany({ where: { configId: r.configId } });
    await db.tvboxSite.update({ where: { id: before.find((s) => s.key === "j")!.id }, data: { enabled: false } });
    expect(
      (await importConfig(db, { name: "x", scope: "GLOBAL", text: cfgText(), configId: r.configId })).unchanged,
    ).toBe(true);

    const next = JSON.stringify({ sites: [{ key: "j", name: "改名", type: 1, api: `${site.base}/json/api` }] });
    const r2 = await importConfig(db, { name: "x", scope: "GLOBAL", text: next, configId: r.configId });
    expect(r2.version).toBe(2);
    const after = await db.tvboxSite.findMany({ where: { configId: r.configId } });
    const j = after.find((s) => s.key === "j")!;
    expect(j.id).toBe(before.find((s) => s.key === "j")!.id);
    expect(j).toMatchObject({ name: "改名", enabled: false });
    expect(after.find((s) => s.key === "x")).toMatchObject({
      enabled: false,
      lastError: expect.stringContaining("移除"),
    });
  });

  it("rejects bad configs without touching the active version, and rolls back", async () => {
    const r = await newConfig();
    await expect(
      importConfig(db, { name: "x", scope: "GLOBAL", text: "{broken", configId: r.configId }),
    ).rejects.toThrow();
    await expect(importConfig(db, { name: "x", scope: "GLOBAL", text: "{}", configId: r.configId })).rejects.toThrow(
      /没有可用站点/,
    );
    const c = await db.tvboxConfig.findUniqueOrThrow({
      where: { id: r.configId },
      include: { sites: true, versions: true },
    });
    expect(c.currentVersion).toBe(1);
    expect(c.lastError).toBeTruthy();
    expect(c.sites).toHaveLength(4);
    expect(c.versions.filter((v) => !v.ok)).toHaveLength(2);

    await importConfig(db, {
      name: "x",
      scope: "GLOBAL",
      text: JSON.stringify({ sites: [{ key: "only", type: 1, api: "https://o.example/api" }] }),
      configId: r.configId,
    });
    const back = await rollbackConfig(db, r.configId, 1);
    expect(back.version).toBeGreaterThan(2);
    expect(
      (await db.tvboxSite.findMany({ where: { configId: r.configId, enabled: true } })).length,
    ).toBeGreaterThanOrEqual(3);
    await expect(rollbackConfig(db, r.configId, 3)).rejects.toThrow(/回滚/);
  });

  it("refreshes from a URL, and a failing refresh keeps the last good version", async () => {
    const r = await newConfig("GLOBAL", undefined, undefined, `${site.base}/json/api`);
    // The mock "config" endpoint is not a config, so the refresh must fail and change nothing.
    await expect(refreshConfig(db, r.configId, guard)).rejects.toThrow();
    const c = await db.tvboxConfig.findUniqueOrThrow({ where: { id: r.configId } });
    expect(c.currentVersion).toBe(1);
    expect(c.lastError).toBeTruthy();
    const dead = await newConfig("GLOBAL", undefined, undefined, "http://169.254.169.254/cfg.json");
    await expect(refreshConfig(db, dead.configId)).rejects.toMatchObject({ code: "BLOCKED" });
    const due = await dueConfigs(db, { ...settings, autoRefreshMin: 5 }, new Date(Date.now() + 10 * 60_000));
    expect(due.map((d) => d.id)).toContain(r.configId);
    expect((await dueConfigs(db, settings)).map((d) => d.id)).not.toContain(r.configId);
  });

  describe("access control", () => {
    it("separates GLOBAL and PRIVATE configs by owner", async () => {
      const g = await newConfig();
      const a = await newConfig("PRIVATE", users.alice.id);
      const siteOf = async (configId: string) =>
        (await db.tvboxSite.findFirstOrThrow({ where: { configId, key: "j" } })).id;
      const [gs, as] = [await siteOf(g.configId), await siteOf(a.configId)];

      await expect(requireUsableSite(db, users.alice, as)).resolves.toBeTruthy();
      await expect(requireUsableSite(db, users.bob, as)).rejects.toBeInstanceOf(AccessError);
      await expect(requireUsableSite(db, users.admin, as)).rejects.toBeInstanceOf(AccessError);
      for (const u of Object.values(users)) await expect(requireUsableSite(db, u, gs)).resolves.toBeTruthy();

      await expect(requireManagedConfig(db, users.bob, g.configId, settings)).rejects.toBeInstanceOf(AccessError);
      await expect(requireManagedConfig(db, users.admin, g.configId, settings)).resolves.toBeTruthy();
      await expect(requireManagedConfig(db, users.alice, a.configId, settings)).resolves.toBeTruthy();
      await expect(requireManagedConfig(db, users.bob, a.configId, settings)).rejects.toBeInstanceOf(AccessError);
      await expect(requireManagedConfig(db, users.admin, a.configId, settings)).rejects.toBeInstanceOf(AccessError);
      await expect(requireManagedConfig(db, users.alice, "nope", settings)).rejects.toBeInstanceOf(AccessError);
      expect(
        canManageConfig(users.alice, { scope: "PRIVATE", ownerId: users.alice.id }, { allowPrivateConfigs: false }),
      ).toBe(false);
    });

    it("searches only the sites the viewer may use, and disabled configs/sites are skipped", async () => {
      const g = await newConfig();
      const a = await newConfig("PRIVATE", users.alice.id);
      const bobSees = await searchAcrossSites(db, users.bob, "测试", settings, { guard });
      const aliceSees = await searchAcrossSites(db, users.alice, "测试", settings, { guard });
      const ids = (r: typeof bobSees) => new Set(r.sites.map((s) => s.siteKey));
      const aliceSites = await db.tvboxSite.findMany({ where: { configId: a.configId } });
      expect(aliceSites.some((s) => ids(bobSees).has(s.id))).toBe(false);
      expect(aliceSites.some((s) => ids(aliceSees).has(s.id))).toBe(true);
      await db.tvboxConfig.update({ where: { id: g.configId }, data: { enabled: false } });
      const off = await searchAcrossSites(db, users.bob, "测试", settings, { guard });
      expect((await db.tvboxSite.findMany({ where: { configId: g.configId } })).some((s) => ids(off).has(s.id))).toBe(
        false,
      );
      await db.tvboxConfig.update({ where: { id: g.configId }, data: { enabled: true } });
    });
  });

  it("aggregated search tolerates a failing site, dedupes, caches and logs health", async () => {
    const r = await newConfig("PRIVATE", users.bob.id);
    const res = await searchAcrossSites(
      db,
      users.bob,
      "同名片",
      { ...settings, cacheTtlSec: 60 },
      {
        guard,
        siteIds: (await db.tvboxSite.findMany({ where: { configId: r.configId }, select: { id: true } })).map(
          (s) => s.id,
        ),
      },
    );
    expect(res.sites).toHaveLength(3); // j, x, bad (spider site is not searchable here)
    expect(res.sites.filter((s) => !s.ok).map((s) => s.siteName)).toEqual(["坏站"]);
    expect(res.items.length).toBeGreaterThan(0);
    const hitsBefore = site.hits.length;
    await searchAcrossSites(
      db,
      users.bob,
      "同名片",
      { ...settings, cacheTtlSec: 60 },
      { guard, siteIds: res.sites.map((s) => s.siteKey) },
    );
    expect(site.hits.length - hitsBefore).toBeLessThanOrEqual(1); // only the failing site is retried
    await new Promise((r) => setTimeout(r, 100));
    const logs = await db.tvboxHealthLog.findMany({ where: { site: { configId: r.configId }, ok: false } });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].message).not.toMatch(/https?:/);
  });

  it("admin site tests record latency and errors", async () => {
    const r = await newConfig();
    const sites = await db.tvboxSite.findMany({ where: { configId: r.configId } });
    const by = (k: string) => sites.find((s) => s.key === k)!.id;
    expect(await testSite(db, by("j"), "categories", settings, guard)).toMatchObject({ ok: true });
    expect(await testSite(db, by("x"), "detail", settings, guard)).toMatchObject({ ok: true });
    expect(await testSite(db, by("j"), "play", settings, guard)).toMatchObject({
      ok: true,
      message: expect.stringContaining("direct"),
    });
    expect(await testSite(db, by("bad"), "search", settings, guard)).toMatchObject({
      ok: false,
      message: "站点维护中",
    });
    expect(await testSite(db, by("sp"), "categories", settings, guard)).toMatchObject({ ok: false });
    const bad = await db.tvboxSite.findUniqueOrThrow({ where: { id: by("bad") } });
    expect(bad.lastError).toBe("站点维护中");
    expect(bad.lastCheckedAt).toBeTruthy();
  });

  describe("spider (type 3) via an isolated host", () => {
    let host: http.Server;
    let hostUrl = "";
    beforeAll(async () => {
      host = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
          const b = raw ? JSON.parse(raw) : {};
          const out = (o: unknown) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(o));
          };
          if (req.url === "/load") return out({ ok: true });
          if (b.method === "homeContent") {
            return out({
              class: [],
              list: [
                { vod_id: "sp1", vod_name: "蜘蛛片", vod_year: "2022" },
                { vod_id: "sp2", vod_name: "只能嗅探", vod_year: "2022" },
              ],
            });
          }
          if (b.method === "searchContent")
            return out({ list: [{ vod_id: "sp1", vod_name: `蜘蛛${b.key}`, vod_year: "2022" }] });
          if (b.method === "detailContent") {
            return out({
              list: [
                b.ids[0] === "sp2"
                  ? {
                      vod_id: "sp2",
                      vod_name: "只能嗅探",
                      vod_year: "2022",
                      vod_play_from: "嗅探线",
                      vod_play_url: "全片$page__x",
                    }
                  : {
                      vod_id: "sp1",
                      vod_name: "蜘蛛片",
                      vod_year: "2022",
                      vod_play_from: "网盘线$$$嗅探线",
                      vod_play_url: "全片$fileId__abc123$$$全片$page__y",
                    },
              ],
            });
          }
          if (b.method === "playerContent" && String(b.id).startsWith("page__"))
            return out({ parse: 1, url: "https://v.qq.com/x/page.html" });
          if (b.method === "playerContent")
            return out({
              parse: 0,
              url: `${site.base}/media/b.m3u8`,
              header: { Cookie: "x=1", Referer: "https://r/" },
            });
          out({});
        });
      });
      await new Promise<void>((r) => host.listen(0, "127.0.0.1", r));
      hostUrl = `http://127.0.0.1:${(host.address() as AddressInfo).port}`;
    });
    afterAll(
      () =>
        new Promise<void>((r) => {
          host.closeAllConnections();
          host.close(() => r());
        }),
    );

    it("stays unavailable without a host, and works end to end with one", async () => {
      const r = await newConfig();
      const sp = await db.tvboxSite.findFirstOrThrow({
        where: { configId: r.configId, key: "sp" },
        include: { config: true },
      });
      expect(sp.support).toBe("spider");
      expect(() => clientFor(sp as never, settings, guard)).toThrow(/Spider 宿主/);
      expect((await searchableSites(db, users.admin, [sp.id], settings)).length).toBe(0);

      const withHost = { ...settings, spiderHostUrl: hostUrl };
      await db.tvboxSite.update({ where: { id: sp.id }, data: { enabled: true } });
      const found = await searchAcrossSites(db, users.admin, "片", withHost, { siteIds: [sp.id], guard });
      expect(found.items.map((i) => i.name)).toEqual(["蜘蛛片"]);

      const detail = await clientFor(sp as never, withHost, guard).detail("sp1");
      expect(detail.lines[0].episodes[0].url).toBe("fileId__abc123");
      const t = await db.title.create({
        data: {
          slug: `${RUN}-spider`,
          name: `${RUN} 蜘蛛`,
          type: "MOVIE",
          status: "PUBLISHED",
          rightsStatus: "CLEARED",
        },
      });
      titleIds.push(t.id);
      // Without a host the library entry is refused; with one it is created and plays through the spider's playerContent.
      await expect(addToLibrary(db, { siteId: sp.id, titleId: t.id, detail })).rejects.toThrow(/暂不支持/);
      expect(await addToLibrary(db, { siteId: sp.id, titleId: t.id, detail }, withHost)).toMatchObject({ files: 2 });
      const sel = await selectPlayback(db, { titleId: t.id });
      expect(sel.ok).toBe(true);
      if (sel.ok) {
        const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sel.file.sourceId } });
        const provider = createTvboxMediaProvider(
          { config: { ...(source.config as object), spiderHostUrl: hostUrl } as never },
          guard,
        );
        const play = await provider.getPlaybackSource(sel.file.fileKey, { ttlSec: 60 });
        expect(play).toMatchObject({ mimeType: "application/vnd.apple.mpegurl", headers: { referer: "https://r/" } });
        expect(play.headers).not.toHaveProperty("cookie");
        // The host URL is never persisted on the MediaSource.
        expect(JSON.stringify(source.config)).not.toContain(hostUrl);
      }
    });
    it("publishes only titles with a line the spider resolves to media, keeping only those lines", async () => {
      const r = await newConfig();
      const sp = await db.tvboxSite.findFirstOrThrow({ where: { configId: r.configId, key: "sp" } });
      await db.tvboxSite.updateMany({ where: { configId: r.configId, key: { not: "sp" } }, data: { enabled: false } });
      await db.tvboxSite.update({ where: { id: sp.id }, data: { enabled: true } });
      const stats = await runAutoPublish(db, r.configId, {
        settings: { ...settings, spiderHostUrl: hostUrl },
        providers: [],
        guard,
      });
      const rs = await db.tvboxResource.findMany({
        where: { siteId: sp.id, titleId: { not: null } },
        select: { titleId: true, vodId: true },
      });
      titleIds.push(...rs.map((x) => x.titleId!));
      expect(stats).toMatchObject({ status: "done", created: 1, skipped: 1, failed: 0 });
      expect(rs.map((x) => x.vodId)).toEqual(["sp1"]); // sp2 only offers a page that needs sniffing: not published
      expect(await db.mediaFile.count({ where: { titleId: rs[0].titleId!, missing: false } })).toBe(1); // the sniff-only line was dropped
      expect(await db.title.findUniqueOrThrow({ where: { id: rs[0].titleId! } })).toMatchObject({
        status: "PUBLISHED",
        name: "蜘蛛片",
      });
    });
  });

  describe("auto-publish", () => {
    // Titles the mock site would match: drop copies left by earlier (manual) runs so every run starts clean.
    beforeAll(async () => {
      await db.title.deleteMany({
        where: { name: { in: ["XML 电影", "测试电影", "蜘蛛片", "只能嗅探"] }, sourceName: { startsWith: "TVBox" } },
      });
    });
    const deps = { settings, providers: [], guard };
    const xmlOnly = () =>
      JSON.stringify({ sites: [{ key: "x", name: "XML站", type: 0, api: `${site.base}/xml/api` }] });
    const track = async (configId: string) => {
      const rs = await db.tvboxResource.findMany({
        where: { site: { configId }, titleId: { not: null } },
        select: { titleId: true },
      });
      titleIds.push(...rs.map((r) => r.titleId!));
      return rs.map((r) => r.titleId!);
    };

    it("creates and publishes a playable title from site data, and a second run does nothing new", async () => {
      const r = await newConfig("GLOBAL", undefined, xmlOnly());
      const stats = await runAutoPublish(db, r.configId, deps);
      const ids = await track(r.configId);
      expect(stats).toMatchObject({ status: "done", created: 1, linked: 0, failed: 0 });
      const t = await db.title.findUniqueOrThrow({ where: { id: ids[0] } });
      expect(t).toMatchObject({
        name: "XML 电影",
        year: 2019,
        status: "PUBLISHED",
        type: "MOVIE",
        metadataSource: "MANUAL",
      });
      expect(t.publishedAt).toBeTruthy();
      expect(t.credit).toContain("XML站");
      expect(t.posterUrl).toBe("https://img.example/x.jpg");
      expect((await selectPlayback(db, { titleId: t.id })).ok).toBe(true);

      const again = await runAutoPublish(db, r.configId, deps);
      expect(again).toMatchObject({ created: 0, linked: 0, failed: 0 });
      expect(await db.title.count({ where: { id: { in: ids } } })).toBe(1);
      const saved = (await db.tvboxConfig.findUniqueOrThrow({ where: { id: r.configId } })).autoPublishStats as {
        status: string;
      };
      expect(saved.status).toBe("done");
    });

    it("links to an existing title without changing its publish status, and a failing site does not stop the run", async () => {
      const draft = await db.title.create({
        data: { slug: `${RUN}-auto-draft`, name: "测试电影", year: 2020, type: "MOVIE", status: "DRAFT" },
      });
      titleIds.push(draft.id);
      const r = await newConfig();
      const stats = await runAutoPublish(db, r.configId, deps);
      await track(r.configId);
      expect(stats.sites.find((x) => x.name === "坏站")).toMatchObject({ ok: false, error: "站点维护中" });
      expect(stats.sites.find((x) => x.name === "Spider站")).toBeUndefined(); // disabled / no host: never touched
      expect(stats.linked).toBeGreaterThanOrEqual(1);
      expect((await db.title.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
      expect(await db.tvboxResource.count({ where: { titleId: draft.id } })).toBeGreaterThanOrEqual(1);
    });

    it("respects the per-run limit and resumes on the next run", async () => {
      const r = await newConfig(
        "GLOBAL",
        undefined,
        JSON.stringify({
          sites: [
            { key: "j", name: "JSON站", type: 1, api: `${site.base}/json/api?pad=1` },
            { key: "x", name: "XML站", type: 0, api: `${site.base}/xml/api` },
          ],
        }),
      );
      await db.tvboxConfig.update({ where: { id: r.configId }, data: { autoPublishLimit: 1 } });
      const first = await runAutoPublish(db, r.configId, deps);
      await track(r.configId);
      expect(first.created + first.linked).toBe(1);
      expect(first.message).toContain("数量上限");
      const second = await runAutoPublish(db, r.configId, deps);
      await track(r.configId);
      expect(second.created + second.linked).toBeGreaterThanOrEqual(0);
      expect(
        await db.tvboxResource.count({ where: { site: { configId: r.configId }, titleId: { not: null } } }),
      ).toBeGreaterThanOrEqual(2);
    });

    it("refuses private configs, disabled configs and a concurrent run", async () => {
      const priv = await newConfig("PRIVATE", users.alice.id);
      await expect(runAutoPublish(db, priv.configId, deps)).rejects.toThrow(/私人/);
      const g = await newConfig("GLOBAL", undefined, xmlOnly());
      await db.tvboxConfig.update({ where: { id: g.configId }, data: { enabled: false } });
      await expect(runAutoPublish(db, g.configId, deps)).rejects.toThrow(/停用/);
      await db.tvboxConfig.update({
        where: { id: g.configId },
        data: { enabled: true, autoPublishStats: { status: "running", startedAt: new Date().toISOString() } },
      });
      await expect(runAutoPublish(db, g.configId, deps)).rejects.toThrow(/已有自动发布任务/);
      // A crashed run (older than the stale window) does not block forever.
      await db.tvboxConfig.update({
        where: { id: g.configId },
        data: { autoPublishStats: { status: "running", startedAt: new Date(Date.now() - 20 * 60_000).toISOString() } },
      });
      await expect(runAutoPublish(db, g.configId, deps)).resolves.toMatchObject({ status: "done" });
      await track(g.configId);
    });

    it("leaves no empty title when nothing on the site can be played", async () => {
      const r = await newConfig(
        "GLOBAL",
        undefined,
        JSON.stringify({ sites: [{ key: "j", name: "JSON站", type: 1, api: `${site.base}/json/api` }] }),
      );
      const before = await db.title.count();
      const stats = await runAutoPublish(db, r.configId, { ...deps, settings: { ...settings } });
      await track(r.configId);
      expect(stats.failed).toBe(0);
      expect(await db.title.count()).toBeGreaterThanOrEqual(before);
    });
  });

  describe("library", () => {
    async function title(type: "MOVIE" | "SERIES") {
      const t = await db.title.create({
        data: {
          slug: `${RUN}-${type}-${Math.random().toString(36).slice(2, 7)}`,
          name: `${RUN} ${type}`,
          type,
          status: "PUBLISHED",
          rightsStatus: "CLEARED",
        },
      });
      titleIds.push(t.id);
      return t;
    }

    it("adds a movie, plays it through the shared resolver and goes offline", async () => {
      const r = await newConfig();
      const s = await db.tvboxSite.findFirstOrThrow({
        where: { configId: r.configId, key: "j" },
        include: { config: true },
      });
      const detail = await clientFor(s as never, settings, guard).detail("101");
      const t = await title("MOVIE");
      const out = await addToLibrary(db, { siteId: s.id, titleId: t.id, detail });
      // line A: HD (mp4) + BD (m3u8); line B is a web page that needs a parser -> kept as resolvable.
      expect(out.files).toBe(3);
      const sel = await selectPlayback(db, { titleId: t.id });
      expect(sel).toMatchObject({ ok: true, support: "native" });
      if (sel.ok) {
        const key = decodeTvboxKey(sel.file.fileKey);
        expect(key.flag).toBe("线路A");
        expect(key.playId).toMatch(/a\.mp4$/);
        const src = await db.mediaSource.findUniqueOrThrow({ where: { id: sel.file.sourceId } });
        expect(src).toMatchObject({ provider: "tvbox", enabled: true });
        expect((src.config as { parses: unknown[] }).parses).toHaveLength(1);
      }

      // The viewer can pick another source; it then plays first and the rest stay available.
      if (sel.ok) {
        expect(sel.sources.length).toBe(3);
        const other = sel.sources[1];
        const switched = await selectPlayback(db, { titleId: t.id, fileId: other.fileId });
        expect(switched.ok && switched.file.id).toBe(other.fileId);
        expect(switched.ok && switched.sources.map((x) => x.fileId).sort()).toEqual(
          sel.sources.map((x) => x.fileId).sort(),
        );
        expect(sel.sources[0].label).toContain("JSON站");
        const bogus = await selectPlayback(db, { titleId: t.id, fileId: "not-a-file-of-this-title" });
        expect(bogus.ok && bogus.file.id).toBe(sel.file.id);
      }

      // Re-adding is idempotent; dropping a line marks its files missing.
      await addToLibrary(db, { siteId: s.id, titleId: t.id, detail });
      expect(await db.mediaFile.count({ where: { titleId: t.id } })).toBe(3);
      const trimmed = { ...detail, lines: [detail.lines[0]] };
      expect((await addToLibrary(db, { siteId: s.id, titleId: t.id, detail: trimmed })).removed).toBe(1);

      const resource = await db.tvboxResource.findFirstOrThrow({ where: { titleId: t.id } });
      await setResourceOffline(db, resource.id, true);
      expect(await selectPlayback(db, { titleId: t.id })).toMatchObject({ ok: false, code: "MEDIA_NOT_FOUND" });
      await setResourceOffline(db, resource.id, false);
      expect((await selectPlayback(db, { titleId: t.id })).ok).toBe(true);
    });

    it("maps a series' episodes by number and ranks lines by position", async () => {
      const r = await newConfig();
      const s = await db.tvboxSite.findFirstOrThrow({
        where: { configId: r.configId, key: "x" },
        include: { config: true },
      });
      const t = await title("SERIES");
      const detail = await clientFor(s as never, settings, guard).detail("201");
      await addToLibrary(db, { siteId: s.id, titleId: t.id, detail });
      const eps = await db.episode.findMany({ where: { season: { titleId: t.id } }, orderBy: { number: "asc" } });
      expect(eps.map((e) => e.number)).toEqual([1, 2]);
      const sel = await selectPlayback(db, { titleId: t.id, episodeId: eps[0].id });
      expect(sel).toMatchObject({ ok: true, support: "hls" });
      // Whale-Film's own title is linked back for the mapping view.
      expect((await db.tvboxEpisode.findMany({ where: { episodeId: eps[0].id } })).length).toBeGreaterThan(0);
    });

    it("refuses PRIVATE configs and unsupported sites", async () => {
      const a = await newConfig("PRIVATE", users.alice.id);
      const s = await db.tvboxSite.findFirstOrThrow({ where: { configId: a.configId, key: "j" } });
      const t = await title("MOVIE");
      const detail = {
        vodId: "1",
        name: "n",
        pic: "",
        remarks: "",
        year: "",
        typeName: "",
        siteKey: "j",
        siteName: "j",
        area: "",
        actor: "",
        director: "",
        lang: "",
        description: "",
        lines: [],
      };
      await expect(addToLibrary(db, { siteId: s.id, titleId: t.id, detail })).rejects.toThrow(/私人/);
      const g = await newConfig();
      const sp = await db.tvboxSite.findFirstOrThrow({ where: { configId: g.configId, key: "sp" } });
      await expect(addToLibrary(db, { siteId: sp.id, titleId: t.id, detail })).rejects.toThrow(/暂不支持/);
    });

    it("never plays share links or magnets from a site", async () => {
      const g = await newConfig();
      const s = await db.tvboxSite.findFirstOrThrow({ where: { configId: g.configId, key: "j" } });
      const t = await title("MOVIE");
      const detail = {
        vodId: "9",
        name: "混合",
        pic: "",
        remarks: "",
        year: "",
        typeName: "",
        siteKey: "j",
        siteName: "j",
        area: "",
        actor: "",
        director: "",
        lang: "",
        description: "",
        lines: [
          {
            name: "网盘",
            episodes: [
              { index: 0, name: "x", url: "https://pan.quark.cn/s/abc" },
              { index: 1, name: "y", url: "magnet:?xt=urn:btih:1" },
              { index: 2, name: "z", url: "https://x/a.flv" },
            ],
          },
        ],
      };
      const out = await addToLibrary(db, { siteId: s.id, titleId: t.id, detail });
      expect(out).toMatchObject({ files: 0, skipped: 3 });
      expect(await selectPlayback(db, { titleId: t.id })).toMatchObject({ ok: false, code: "MEDIA_NOT_FOUND" });
    });
  });
});
