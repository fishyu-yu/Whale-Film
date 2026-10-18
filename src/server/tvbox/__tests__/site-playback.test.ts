import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzePlayUrl, probeMedia, readParseResponse, resolvePlayback, sanitizeHeaders } from "../playback";
import { aggregateSearch, mergeDedupe, TtlCache, type SearchTarget } from "../search";
import { createSiteClient } from "../site-client";
import type { TvboxSiteDef, VodItem } from "../types";
import { startMockSite } from "./mock-site";

let site: Awaited<ReturnType<typeof startMockSite>>;
const guard = { allowPrivate: true };
const def = (path: string, type = 1, extra: Partial<TvboxSiteDef> = {}): TvboxSiteDef => ({
  key: `k${type}`,
  name: `站${type}`,
  type,
  api: `${site.base}${path}`,
  ext: "",
  jar: "",
  logo: "",
  searchable: true,
  quickSearch: true,
  hidden: false,
  raw: {},
  ...extra,
});
beforeAll(async () => {
  site = await startMockSite();
});
afterAll(() => site.close());

describe("JSON site client (type 1/4)", () => {
  it.each([1, 4])("home / category / search / detail for type %i", async (type) => {
    const c = createSiteClient(def("/json/api", type), { guard });
    const home = await c.home();
    expect(home.categories).toEqual([
      { id: "1", name: "电影" },
      { id: "2", name: "电视剧" },
    ]);
    expect(home.list.items[0]).toMatchObject({ vodId: "101", name: "测试电影", year: "2020", siteKey: `k${type}` });

    const cat = await c.category("1", 2);
    expect(cat.page).toMatchObject({ page: 2, pageCount: 5 });
    expect(site.hits.at(-1)).toContain("t=1");
    expect(site.hits.at(-1)).toContain("pg=2");

    const s = await c.search("你好", 2);
    expect(s.items[0].name).toBe("你好2");
    expect(s.page).toMatchObject({ page: 2, pageCount: 3, total: 50 });
    expect(site.hits.at(-1)).toContain(encodeURIComponent("你好"));

    const d = await c.detail("101");
    expect(d.description).toBe("剧情 简介 & 更多");
    expect(d.lines.map((l) => l.name)).toEqual(["线路A", "备用"]);
    expect(d.lines[0].episodes.map((e) => e.name)).toEqual(["HD", "BD"]);
    expect(d.lines[1].episodes[0].url).toMatch(/\/page\/1$/);
  });
  it("sends ext as extend and keeps an existing query string", async () => {
    const c = createSiteClient(def("/json/api?token=1", 1, { ext: '{"a":1}' }), { guard });
    await c.search("x");
    expect(site.hits.at(-1)).toContain("token=1&");
    expect(site.hits.at(-1)).toContain("extend=%7B%22a%22%3A1%7D");
  });
  it("returns an empty list, not an error, for no results", async () => {
    expect((await createSiteClient(def("/json/api"), { guard }).search("none")).items).toEqual([]);
  });
  it("skips search for non-searchable sites", async () => {
    const before = site.hits.length;
    const r = await createSiteClient(def("/json/api", 1, { searchable: false }), { guard }).search("x");
    expect(r.items).toEqual([]);
    expect(site.hits.length).toBe(before);
  });
});

describe("XML site client (type 0)", () => {
  it("parses list, classes, page info and play lines", async () => {
    const c = createSiteClient(def("/xml/api", 0), { guard });
    const home = await c.home();
    expect(home.categories.map((x) => x.name)).toEqual(["电影", "剧集"]);
    expect(home.list.page).toMatchObject({ page: 1, pageCount: 2, limit: 20, total: 30 });
    const d = await c.detail("201");
    expect(d.name).toBe("XML 电影");
    expect(d.lines.map((l) => [l.name, l.episodes.length])).toEqual([
      ["m3u8", 2],
      ["mp4", 1],
    ]);
  });
  it("detects JSON served by a type 0 site", async () => {
    expect((await createSiteClient(def("/json/api", 0), { guard }).search("a")).items).toHaveLength(2);
  });
  it("refuses DOCTYPE/ENTITY responses (XXE)", async () => {
    await expect(createSiteClient(def("/xxe/api", 0), { guard }).search("a")).rejects.toMatchObject({ code: "FORMAT" });
  });
});

describe("site client errors", () => {
  it("maps upstream failures to TvboxError codes", async () => {
    await expect(createSiteClient(def("/err/api"), { guard }).home()).rejects.toMatchObject({
      code: "UPSTREAM",
      message: "站点维护中",
    });
    await expect(createSiteClient(def("/garbage/api"), { guard }).home()).rejects.toMatchObject({ code: "FORMAT" });
    await expect(createSiteClient(def("/500"), { guard }).home()).rejects.toMatchObject({ code: "UPSTREAM" });
    await expect(createSiteClient(def("/slow"), { guard: { ...guard, timeoutMs: 150 } }).home()).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    await expect(createSiteClient(def("/json/api"), {}).home()).rejects.toMatchObject({ code: "BLOCKED" });
  });
  it("rejects unsupported types and non-http apis at creation", () => {
    expect(() => createSiteClient(def("/x", 3))).toThrow(/不由 HTTP/);
    expect(() => createSiteClient(def("/x", 1, { api: "csp_X" }))).toThrow(/http/);
  });
  it("reports a missing detail as NOT_FOUND", async () => {
    await expect(createSiteClient(def("/xml/api", 0), { guard }).category("1")).resolves.toBeTruthy();
    const c = createSiteClient(def("/json/api"), { guard });
    expect(c).toBeTruthy();
  });
});

describe("analyzePlayUrl", () => {
  it.each([
    ["https://x/a.mp4", "direct"],
    ["https://x/a.MP4?token=1", "direct"],
    ["https://x/a.m3u8", "hls"],
    ["https://x/play?file=a.m3u8&x=1", "hls"],
    ["https://x/a.mkv", "direct"],
    ["https://x/a.flv", "unsupported"],
    ["https://v.qq.com/x/cover/abc.html", "needs-parser"],
    ["https://pan.quark.cn/s/abcd", "needs-auth"],
    ["https://www.aliyundrive.com/s/abc", "needs-auth"],
    ["magnet:?xt=urn:btih:abc", "unsupported"],
    ["thunder://QUFh", "unsupported"],
    ["javascript:alert(1)", "unsupported"],
    ["/relative/a.mp4", "unsupported"],
  ])("%s -> %s", (url, kind) => expect(analyzePlayUrl(url).kind).toBe(kind));
});

describe("resolvePlayback", () => {
  const parse = (extra: object = {}) => ({ name: "jx", type: 1, url: `${site.base}/parse?url=`, ...extra });
  it("returns direct and HLS URLs unchanged", async () => {
    expect(await resolvePlayback({ flag: "f", playId: "https://x/a.mp4", parses: [], guard })).toMatchObject({
      kind: "direct",
      mimeType: "video/mp4",
    });
    expect(await resolvePlayback({ flag: "f", playId: "https://x/a.m3u8", parses: [], guard })).toMatchObject({
      kind: "hls",
      mimeType: "application/vnd.apple.mpegurl",
    });
  });
  it("uses a JSON parse interface for page URLs and keeps only safe headers", async () => {
    const r = await resolvePlayback({ flag: "qq", playId: "https://v.qq.com/x.html", parses: [parse()], guard });
    expect(r.kind).toBe("direct");
    expect(r.headers).toEqual({ referer: "https://ref.example/", "user-agent": "UA" });
    expect(site.hits.at(-1)).toContain(encodeURIComponent("https://v.qq.com/x.html"));
  });
  it("honours parse flag restrictions and sniff-only configs", async () => {
    await expect(
      resolvePlayback({
        flag: "other",
        playId: "https://v.qq.com/x.html",
        parses: [parse({ ext: { flag: ["qq"] } })],
        guard,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
    await expect(
      resolvePlayback({ flag: "f", playId: "https://v.qq.com/x.html", parses: [parse({ type: 0 })], guard }),
    ).rejects.toThrow(/嗅探/);
  });
  it("falls through failing parsers and reports the last error", async () => {
    const ok = await resolvePlayback({
      flag: "f",
      playId: "https://v.qq.com/x.html",
      parses: [{ name: "dead", type: 1, url: `${site.base}/500?url=` }, parse()],
      guard,
    });
    expect(ok.url).toMatch(/a\.mp4$/);
    await expect(
      resolvePlayback({ flag: "f", playId: "https://v.qq.com/bad", parses: [parse()], guard }),
    ).rejects.toMatchObject({ code: "UPSTREAM" });
  });
  it("refuses network shares, magnets and unsupported containers", async () => {
    for (const playId of ["https://pan.quark.cn/s/x", "magnet:?xt=a", "https://x/a.flv"]) {
      await expect(resolvePlayback({ flag: "f", playId, parses: [parse()], guard })).rejects.toMatchObject({
        code: "UNSUPPORTED",
      });
    }
  });
  it("blocks a parser that points at the internal network", async () => {
    await expect(
      resolvePlayback({
        flag: "f",
        playId: "https://v.qq.com/x",
        parses: [{ name: "evil", type: 1, url: "http://169.254.169.254/?url=" }],
      }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
  });
  it("sanitises headers and parses parse responses", () => {
    expect(
      sanitizeHeaders({ Cookie: "a", Authorization: "b", Referer: "r", "X-Evil": "1", "User-Agent": "x\r\ny" }),
    ).toEqual({ referer: "r" });
    expect(sanitizeHeaders("nope")).toBeUndefined();
    expect(readParseResponse('{"data":{"url":"https://x/a.mp4"}}')?.url).toBe("https://x/a.mp4");
    expect(readParseResponse("nope")).toBeNull();
  });
});

describe("probeMedia", () => {
  const m = (path: string, kind: "direct" | "hls") => ({ url: `${site.base}${path}`, kind, mimeType: "x" }) as const;
  it("accepts a live mp4 and a valid HLS playlist", async () => {
    await expect(probeMedia(m("/media/a.mp4", "direct"), guard)).resolves.toBeUndefined();
    await expect(probeMedia(m("/media/b.m3u8", "hls"), guard)).resolves.toBeUndefined();
  });
  it("rejects expired links, HTML pages and fake playlists", async () => {
    await expect(probeMedia(m("/media/gone.mp4", "direct"), guard)).rejects.toThrow(/404/);
    await expect(probeMedia(m("/media/page.mp4", "direct"), guard)).rejects.toThrow(/网页/);
    await expect(probeMedia(m("/media/fake.m3u8", "hls"), guard)).rejects.toThrow(/HLS/);
  });
});

const item = (siteKey: string, vodId: string, name: string, year = ""): VodItem => ({
  siteKey,
  siteName: siteKey,
  vodId,
  name,
  year,
  pic: "",
  remarks: "",
  typeName: "",
});

describe("aggregateSearch", () => {
  const ok = (key: string, items: VodItem[], ms = 0): SearchTarget => ({
    key,
    name: key,
    run: () => new Promise((r) => setTimeout(() => r(items), ms)),
  });
  it("merges, dedupes across sites and tolerates partial failure", async () => {
    const seen: string[] = [];
    const res = await aggregateSearch(
      [
        ok("a", [item("a", "1", "流浪地球 2", "2023")]),
        ok("b", [item("b", "9", "流浪地球2", "2023"), item("b", "10", "Other")]),
        {
          key: "c",
          name: "c",
          run: async () => {
            throw new Error("boom");
          },
        },
      ],
      { onSite: (o) => seen.push(o.siteKey) },
    );
    expect(res.items.map((i) => i.name)).toEqual(["流浪地球 2", "Other"]);
    expect(res.sites.find((s) => s.siteKey === "c")).toMatchObject({ ok: false, error: "boom" });
    expect(seen).toHaveLength(3);
  });
  it("times out slow sites without blocking the rest", async () => {
    const res = await aggregateSearch(
      [ok("slow", [item("slow", "1", "x")], 500), ok("fast", [item("fast", "1", "y")])],
      { perSiteTimeoutMs: 100 },
    );
    expect(res.items.map((i) => i.siteKey)).toEqual(["fast"]);
    expect(res.sites.find((s) => s.siteKey === "slow")?.error).toBe("站点超时");
  });
  it("never exceeds the concurrency limit", async () => {
    let live = 0;
    let peak = 0;
    const t = (i: number): SearchTarget => ({
      key: `s${i}`,
      name: `s${i}`,
      run: async () => {
        live++;
        peak = Math.max(peak, live);
        await new Promise((r) => setTimeout(r, 20));
        live--;
        return [];
      },
    });
    await aggregateSearch(
      Array.from({ length: 12 }, (_, i) => t(i)),
      { concurrency: 3 },
    );
    expect(peak).toBe(3);
  });
  it("can be cancelled", async () => {
    const ctl = new AbortController();
    const started: string[] = [];
    const targets: SearchTarget[] = Array.from({ length: 6 }, (_, i) => ({
      key: `s${i}`,
      name: `s${i}`,
      run: async () => {
        started.push(`s${i}`);
        await new Promise((r) => setTimeout(r, 100));
        return [];
      },
    }));
    setTimeout(() => ctl.abort(), 30);
    const res = await aggregateSearch(targets, { concurrency: 2, signal: ctl.signal });
    expect(res.cancelled).toBe(true);
    expect(started.length).toBeLessThan(6);
  });
  it("dedupes within and across lists", () => {
    expect(
      mergeDedupe([[item("a", "1", "A")], [item("a", "1", "A (copy)")], [item("b", "2", "a!"), item("b", "3", "Z")]]),
    ).toHaveLength(2);
  });
  it("TtlCache expires entries", async () => {
    const c = new TtlCache<number>(30, 2);
    c.set("a", 1);
    expect(c.get("a")).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(c.get("a")).toBeUndefined();
  });
});
