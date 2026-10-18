import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSpiderSiteClient, spiderPlayer, SpiderHost } from "../spider-client";
import type { TvboxSiteDef } from "../types";

// A fake host speaking the FlyTV jar-host contract (/load, /call). It can be told to hang, crash or fail.
type Mode = "ok" | "hang" | "crash" | "badload" | "slow";
let mode: Mode;
let loads: string[];
let live: number;
let peak: number;
let server: http.Server;
let hostUrl: string;

const site: TvboxSiteDef = {
  key: "sp",
  name: "Spider站",
  type: 3,
  api: "csp_Demo",
  ext: "",
  jar: "",
  logo: "",
  searchable: true,
  quickSearch: true,
  hidden: false,
  raw: {},
};
const JAR = "https://cdn.example.com/spider.jar";
const guard = { allowPrivate: true };

beforeEach(async () => {
  mode = "ok";
  loads = [];
  live = 0;
  peak = 0;
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const json = (o: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(typeof o === "string" ? o : JSON.stringify(o));
      };
      if (req.url === "/load") {
        loads.push(body.siteKey);
        if (mode === "badload") return json("java.lang.ClassNotFoundException: Spider");
        return json({ ok: true });
      }
      live++;
      peak = Math.max(peak, live);
      const done = () => {
        live--;
      };
      if (mode === "hang") return void setTimeout(() => (done(), json("{}")), 2000);
      if (mode === "crash") return void (done(), req.socket.destroy());
      const answer = () => {
        done();
        switch (body.method) {
          case "homeContent":
            return json({
              class: [{ type_id: "1", type_name: "电影" }],
              list: body.siteKey === "emptyvideo" ? [{ vod_id: "own", vod_name: "自带列表" }] : [],
            });
          case "homeVideoContent":
            if (body.siteKey === "novideo") return json("not json at all");
            if (body.siteKey === "emptyvideo") return json({ list: [] });
            return json({ list: [{ vod_id: "h1", vod_name: "首页片" }] });
          case "categoryContent":
            return json({
              page: Number(body.pg),
              pagecount: 9,
              list: [{ vod_id: `c${body.tid}`, vod_name: "分类片" }],
            });
          case "searchContent":
            return json({ list: [{ vod_id: "s1", vod_name: `${body.key}!`, vod_pic: "", vod_remarks: "HD" }] });
          case "detailContent":
            return json({
              list: [
                {
                  vod_id: body.ids[0],
                  vod_name: "详情片",
                  vod_play_from: "线路1",
                  vod_play_url: "第1集$https://x/1.m3u8",
                },
              ],
            });
          case "playerContent":
            return json({ parse: 0, url: "https://x/real.m3u8", header: { Referer: "https://r/" } });
          default:
            return json({});
        }
      };
      if (mode === "slow") return void setTimeout(answer, 80);
      answer();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  hostUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(
  () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    }),
);

describe("Spider host gateway", () => {
  it("loads once and serves home / category / search / detail through the normal SiteClient", async () => {
    const host = new SpiderHost({ hostUrl, guard });
    const c = createSpiderSiteClient(site, JAR, host);
    const home = await c.home();
    expect(home.categories).toEqual([{ id: "1", name: "电影" }]);
    expect(home.list.items[0].vodId).toBe("h1");
    expect((await c.category("7", 2)).page).toMatchObject({ page: 2, pageCount: 9 });
    expect((await c.search("你好")).items[0].name).toBe("你好!");
    const d = await c.detail("42");
    expect(d.lines[0].episodes[0]).toMatchObject({ name: "第1集", url: "https://x/1.m3u8" });
    expect(loads).toEqual(["sp"]);
  });

  it("still returns the home page when the optional homeVideoContent is not JSON", async () => {
    const host = new SpiderHost({ hostUrl, guard });
    const c = createSpiderSiteClient({ ...site, key: "novideo" }, JAR, host);
    const home = await c.home();
    expect(home.categories).toEqual([{ id: "1", name: "电影" }]);
  });

  it("keeps the homeContent list when homeVideoContent is valid but empty", async () => {
    const host = new SpiderHost({ hostUrl, guard });
    const home = await createSpiderSiteClient({ ...site, key: "emptyvideo" }, JAR, host).home();
    expect(home.list.items.map((i) => i.vodId)).toEqual(["own"]);
  });

  it("returns the spider's own player resolution", async () => {
    const host = new SpiderHost({ hostUrl, guard });
    const r = await spiderPlayer(host, site, JAR, "线路1", "https://v/1", ["qq"]);
    expect(r).toMatchObject({ url: "https://x/real.m3u8", parse: 0, headers: { Referer: "https://r/" } });
  });

  it("reports a spider that fails to load without marking it loaded", async () => {
    mode = "badload";
    const host = new SpiderHost({ hostUrl, guard });
    const c = createSpiderSiteClient(site, JAR, host);
    await expect(c.home()).rejects.toMatchObject({ code: "SPIDER", message: expect.stringContaining("加载失败") });
    mode = "ok";
    await expect(c.home()).resolves.toBeTruthy();
    expect(loads).toHaveLength(2);
  });

  it("times out a hung spider", async () => {
    mode = "hang";
    const host = new SpiderHost({ hostUrl, guard, callTimeoutMs: 150 });
    await expect(createSpiderSiteClient(site, JAR, host).search("x")).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("survives a crashing host: errors, breaker fails fast, then recovers after the cooldown and reloads", async () => {
    let t = 1000;
    const host = new SpiderHost({ hostUrl, guard, failureThreshold: 2, cooldownMs: 5000, now: () => t });
    const c = createSpiderSiteClient(site, JAR, host);
    await c.search("a"); // loaded
    mode = "crash";
    await expect(c.search("a")).rejects.toMatchObject({ code: "SPIDER" });
    await expect(c.search("a")).rejects.toMatchObject({ code: "SPIDER" });
    // Breaker is open: no request reaches the host.
    const before = live;
    await expect(c.search("a")).rejects.toThrow(/暂时不可用/);
    expect(live).toBe(before);
    // Host restarted and the cooldown has passed: it works again and the spider is loaded afresh.
    mode = "ok";
    t += 6000;
    expect((await c.search("back")).items[0].name).toBe("back!");
    expect(loads).toEqual(["sp", "sp", "sp"]); // initial, after each crash
  });

  it("limits concurrent calls into the host", async () => {
    mode = "slow";
    const host = new SpiderHost({ hostUrl, guard, maxConcurrency: 2 });
    const c = createSpiderSiteClient(site, JAR, host);
    await c.home(); // load first
    peak = 0;
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => c.search(`q${i}`)));
    expect(results.map((r) => r.items[0].name)).toEqual(Array.from({ length: 8 }, (_, i) => `q${i}!`));
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("refuses private or non-http jar URLs and a missing jar before contacting the host", async () => {
    const host = new SpiderHost({ hostUrl, guard });
    const hits = () => loads.length;
    await expect(host.load(site, "http://169.254.169.254/spider.jar")).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.load(site, "file:///etc/passwd")).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(host.load(site, "")).rejects.toMatchObject({ code: "SPIDER" });
    expect(hits()).toBe(0);
  });

  it("rejects a non-http host URL", () => {
    expect(() => new SpiderHost({ hostUrl: "file:///tmp/sock" })).toThrow();
  });
});
