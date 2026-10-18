import { describe, expect, it } from "vitest";
import { parseTvboxConfig, resolveRef, siteSupport, stripJsonComments } from "../config";
import { parsePlayLines } from "../play-parse";
import { TvboxError } from "../types";

const JSON_CFG = `{
  // 影视仓配置，带注释
  "spider": "./spider.jar;md5;abc",
  "wallpaper": "https://example.com/wp.jpg",
  "sites": [
    {"key":"a","name":"站A","type":1,"api":"./api.php","searchable":1,"quickSearch":0,"ext":{"token":"t"},"custom":"keep"},
    {"key":"b","name":"站B","type":0,"api":"https://b.example/xml","hide":1},
    {"key":"c","type":3,"api":"csp_Demo","jar":"./c.jar","ext":"./ext.json"},
    {"key":"a","name":"重复","type":1,"api":"https://dup.example"},
    {"name":"no key","type":1,"api":"https://nokey.example"},
  ],
  "parses": [{"name":"解析1","type":1,"url":"https://jx.example/?url=","ext":{"flag":["qq"]}},{"name":"x"}],
  "flags": ["youku","qq"],
  "lives": [{"name":"live"}],
  "rules": [{"host":"x"}],
  "doh": [{"name":"d","url":"https://dns.example/dns-query"}],
}`;

describe("parseTvboxConfig (JSON)", () => {
  const cfg = parseTvboxConfig(JSON_CFG, "https://cfg.example/path/tv.json");
  it("reads sites with defaults and resolves relative references", () => {
    expect(cfg.sites.map((s) => s.key)).toEqual(["a", "b", "c"]);
    const a = cfg.sites[0];
    expect(a).toMatchObject({
      name: "站A",
      type: 1,
      api: "https://cfg.example/path/api.php",
      searchable: true,
      quickSearch: false,
    });
    expect(a.ext).toBe('{"token":"t"}');
    expect(cfg.sites[1].hidden).toBe(true);
    expect(cfg.sites[2]).toMatchObject({
      type: 3,
      api: "csp_Demo",
      jar: "https://cfg.example/path/c.jar",
      ext: "https://cfg.example/path/ext.json",
      name: "c",
    });
  });
  it("keeps unknown fields", () => {
    expect(cfg.extra.wallpaper).toBe("https://example.com/wp.jpg");
    expect(cfg.sites[0].raw.custom).toBe("keep");
  });
  it("reads spider (without md5 suffix), parses, flags, lives, rules, doh", () => {
    expect(cfg.spider).toBe("https://cfg.example/path/spider.jar");
    expect(cfg.parses).toHaveLength(1);
    expect(cfg.parses[0]).toMatchObject({ name: "解析1", type: 1, url: "https://jx.example/?url=" });
    expect(cfg.flags).toEqual(["youku", "qq"]);
    expect(cfg.lives).toHaveLength(1);
    expect(cfg.rules).toHaveLength(1);
    expect(cfg.doh).toHaveLength(1);
  });
  it("warns about duplicate and key-less sites", () => {
    expect(cfg.warnings.join("|")).toMatch(/重复/);
    expect(cfg.warnings.join("|")).toMatch(/缺少 key/);
  });
  it("tolerates a UTF-8 BOM and base64 wrapper", () => {
    expect(parseTvboxConfig("﻿" + '{"sites":[{"key":"k","type":1,"api":"https://x/"}]}').sites).toHaveLength(1);
    const b64 = Buffer.from('{"sites":[{"key":"k","type":1,"api":"https://x/"}]}').toString("base64");
    expect(parseTvboxConfig(`ABCD**${b64}`).sites).toHaveLength(1);
  });
  it("flags a multi-repo index", () => {
    const c = parseTvboxConfig('{"urls":[{"url":"./a.json","name":"A"}]}', "https://h.example/x/i.json");
    expect(c.repository).toEqual([{ name: "A", url: "https://h.example/x/a.json" }]);
  });
});

describe("parseTvboxConfig (XML)", () => {
  const xml = `<?xml version="1.0"?><config><spider>./s.jar</spider><sites>
    <site key="x1" name="XML站" type="0" api="/api/xml" searchable="1"/>
    <site key="x2" name="JSON站" type="1" api="https://x2.example/api"/></sites>
    <parses><parse name="p" type="1" url="https://jx/?url="/></parses><flags><flag>qq</flag></flags></config>`;
  it("parses sites, parses and flags", () => {
    const c = parseTvboxConfig(xml, "https://cfg.example/a/b.xml");
    expect(c.format).toBe("xml");
    expect(c.sites.map((s) => [s.key, s.type, s.api])).toEqual([
      ["x1", 0, "https://cfg.example/api/xml"],
      ["x2", 1, "https://x2.example/api"],
    ]);
    expect(c.parses[0].url).toBe("https://jx/?url=");
    expect(c.flags).toEqual(["qq"]);
  });
  it("rejects DOCTYPE/ENTITY (XXE)", () => {
    expect(() =>
      parseTvboxConfig(
        '<?xml version="1.0"?><!DOCTYPE c [<!ENTITY x SYSTEM "file:///etc/passwd">]><config><sites/></config>',
      ),
    ).toThrow(/DOCTYPE/);
  });
});

describe("invalid configs", () => {
  it.each(["", "   ", "not json", "[1,2]", "null", '{"sites":'])("rejects %j", (text) => {
    expect(() => parseTvboxConfig(text)).toThrow(TvboxError);
  });
  it("rejects over-deep nesting", () => {
    expect(() => parseTvboxConfig("[".repeat(100) + "]".repeat(100))).toThrow(TvboxError);
    expect(() => parseTvboxConfig('{"a":'.repeat(50) + "1" + "}".repeat(50))).toThrow(/层级/);
  });
  it("rejects oversized input", () => {
    expect(() => parseTvboxConfig(`{"x":"${"a".repeat(5 * 1024 * 1024)}"}`)).toThrow(/过大/);
  });
  it("accepts a config with no sites but warns", () => {
    expect(parseTvboxConfig("{}").warnings.join()).toMatch(/没有任何站点/);
  });
});

describe("helpers", () => {
  it("strips comments but not URLs inside strings", () => {
    expect(JSON.parse(stripJsonComments('{"u":"http://a//b", /* c */ "x":1, // d\n}'))).toEqual({
      u: "http://a//b",
      x: 1,
    });
  });
  it("resolves refs", () => {
    expect(resolveRef("./a.jar", "https://h/x/y.json")).toBe("https://h/x/a.jar");
    expect(resolveRef("assets://js/a.js", "https://h/x/y.json")).toBe("assets://js/a.js");
  });
  it("reports support status", () => {
    expect(siteSupport({ type: 1, api: "https://a" }).status).toBe("supported");
    expect(siteSupport({ type: 0, api: "https://a" }).status).toBe("supported");
    expect(siteSupport({ type: 4, api: "https://a" }).status).toBe("supported");
    expect(siteSupport({ type: 3, api: "csp_X" }).status).toBe("spider");
    expect(siteSupport({ type: 1, api: "clan://x" }).status).toBe("unsupported");
    expect(siteSupport({ type: 2, api: "https://a" }).status).toBe("unsupported");
  });
});

describe("parsePlayLines", () => {
  it("splits lines, episodes and names", () => {
    const lines = parsePlayLines("A$$$B", "第1集$http://x/1.m3u8#第2集$http://x/2.m3u8$$$全片$http://y/a.mp4");
    expect(lines).toEqual([
      {
        name: "A",
        episodes: [
          { index: 0, name: "第1集", url: "http://x/1.m3u8" },
          { index: 1, name: "第2集", url: "http://x/2.m3u8" },
        ],
      },
      { name: "B", episodes: [{ index: 0, name: "全片", url: "http://y/a.mp4" }] },
    ]);
  });
  it("handles missing names, empty parts and a missing line name", () => {
    const lines = parsePlayLines("", "http://x/1.mp4##http://x/2.mp4#$$$$$$第3集$http://z/3.mp4");
    expect(lines).toHaveLength(2);
    expect(lines[0].name).toBe("线路1");
    expect(lines[0].episodes.map((e) => e.name)).toEqual(["第1集", "第2集"]);
    expect(lines[1].name).toBe("线路3");
  });
  it("keeps '$' inside URLs and special characters in names", () => {
    const [l] = parsePlayLines("L", "http://x/a$b.mp4#《名$字》$https://x/中文 path.m3u8?a=1&b=2");
    expect(l.episodes[0]).toMatchObject({ name: "第1集", url: "http://x/a$b.mp4" });
    expect(l.episodes[1].name).toBe("《名");
  });
  it("returns nothing for empty input and tolerates surplus names", () => {
    expect(parsePlayLines("A", "")).toEqual([]);
    expect(parsePlayLines(null, undefined)).toEqual([]);
    expect(parsePlayLines("A$$$B$$$C", "1$http://x/1.mp4")).toHaveLength(1);
  });
});
