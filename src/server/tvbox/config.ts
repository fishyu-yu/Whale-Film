// Parses TVBox / 影视仓 configuration files (JSON, JSON with comments, base64-wrapped, XML).
// Field semantics follow FlyTV's VodConfig.java (MIT, https://github.com/LanLanff/FlyTV @ 807a915).
import { XMLParser } from "fast-xml-parser";
import { TvboxError, type ParsedConfig, type TvboxParseDef, type TvboxSiteDef } from "./types";

export const MAX_CONFIG_BYTES = 5 * 1024 * 1024;
const MAX_DEPTH = 32;
const MAX_SITES = 2000;

/** Removes // and /* *\/ comments and trailing commas without touching string contents. */
export function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function checkDepth(value: unknown) {
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (d > MAX_DEPTH) throw new TvboxError("配置嵌套层级过深", "CONFIG");
    if (v && typeof v === "object") for (const x of Object.values(v)) stack.push([x, d + 1]);
  }
}

/** Some distributors publish `xxxx**<base64>`; decode that wrapper. */
function unwrap(text: string): string {
  const t = text.replace(/^﻿/, "").trim();
  const m = /^[^{[<]*\*\*([A-Za-z0-9+/=\s]+)$/.exec(t);
  if (m) {
    try {
      return Buffer.from(m[1].replace(/\s+/g, ""), "base64").toString("utf8").trim();
    } catch {
      /* not base64 */
    }
  }
  return t;
}

const str = (v: unknown, d = ""): string =>
  v == null ? d : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : d;
const flag = (v: unknown, d: boolean): boolean => {
  if (v == null || v === "") return d;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toLowerCase();
  if (s === "false" || s === "0" || s === "no") return false;
  if (s === "true" || s === "1" || s === "yes") return true;
  return d;
};
const int = (v: unknown, d: number): number => {
  const n = typeof v === "number" ? v : parseInt(str(v), 10);
  return Number.isFinite(n) ? n : d;
};

/** Resolves `./x`, `/x` and bare relative paths against the config URL; other schemes pass through. */
export function resolveRef(ref: string, baseUrl?: string): string {
  const r = ref.trim();
  if (!r) return r;
  if (/^[a-z][a-z0-9+.-]*:/i.test(r)) return r;
  if (!baseUrl) return r;
  try {
    return new URL(r, baseUrl).toString();
  } catch {
    return r;
  }
}

const looksPathLike = (s: string) => /^(\.{1,2}\/|\/)/.test(s);

function parseSite(o: Record<string, unknown>, baseUrl: string | undefined, warnings: string[]): TvboxSiteDef | null {
  const key = str(o.key).trim();
  if (!key) return null;
  const type = int(o.type, 3);
  let api = str(o.api).trim();
  if (type !== 3 && api) api = resolveRef(api, baseUrl);
  let ext = "";
  if (o.ext != null) {
    ext = typeof o.ext === "string" ? o.ext : JSON.stringify(o.ext);
    if (typeof o.ext === "string" && looksPathLike(ext)) ext = resolveRef(ext, baseUrl);
  }
  let jar = str(o.jar).trim();
  if (jar) jar = resolveRef(jar, baseUrl);
  if (!api) warnings.push(`站点 ${key} 缺少 api`);
  return {
    key,
    name: str(o.name, key) || key,
    type,
    api,
    ext,
    jar,
    logo: str(o.logo),
    searchable: int(o.searchable, 1) !== 0,
    quickSearch: int(o.quickSearch, 1) !== 0,
    hidden: flag(o.hide, false),
    raw: o,
  };
}

function parseParse(o: Record<string, unknown>, baseUrl?: string): TvboxParseDef | null {
  const url = resolveRef(str(o.url), baseUrl);
  if (!url) return null;
  return {
    name: str(o.name, url),
    type: int(o.type, 0),
    url,
    ext: o.ext && typeof o.ext === "object" ? (o.ext as Record<string, unknown>) : undefined,
  };
}

const KNOWN = new Set(["spider", "sites", "parses", "flags", "lives", "rules", "doh", "depot", "urls"]);

function fromObject(root: Record<string, unknown>, baseUrl: string | undefined, format: "json" | "xml"): ParsedConfig {
  const warnings: string[] = [];
  const sitesRaw = Array.isArray(root.sites) ? root.sites : [];
  if (sitesRaw.length > MAX_SITES) throw new TvboxError(`站点数量超过上限 ${MAX_SITES}`, "CONFIG");

  const sites: TvboxSiteDef[] = [];
  const seen = new Set<string>();
  for (const s of sitesRaw) {
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const site = parseSite(s as Record<string, unknown>, baseUrl, warnings);
    if (!site) {
      warnings.push("已跳过缺少 key 的站点");
      continue;
    }
    if (seen.has(site.key)) {
      warnings.push(`站点 key 重复，已忽略后者：${site.key}`);
      continue;
    }
    seen.add(site.key);
    sites.push(site);
  }

  const parses = (Array.isArray(root.parses) ? root.parses : [])
    .map((p) => (p && typeof p === "object" ? parseParse(p as Record<string, unknown>, baseUrl) : null))
    .filter((p): p is TvboxParseDef => !!p);
  const flags = (Array.isArray(root.flags) ? root.flags : []).map((f) => str(f)).filter(Boolean);

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(root)) if (!KNOWN.has(k)) extra[k] = v;

  let repository: ParsedConfig["repository"];
  if (Array.isArray(root.urls) && sites.length === 0) {
    repository = root.urls
      .filter((u): u is Record<string, unknown> => !!u && typeof u === "object")
      .map((u) => ({ name: str(u.name, str(u.url)), url: resolveRef(str(u.url), baseUrl) }))
      .filter((u) => u.url);
    warnings.push("这是一个多仓库索引（urls），请选择其中一个配置地址导入。");
  }
  if (!sites.length && !repository) warnings.push("配置中没有任何站点");

  const spiderRaw = str(root.spider).trim();
  return {
    format,
    spider: spiderRaw ? resolveRef(spiderRaw.split(";")[0], baseUrl) : null,
    sites,
    parses,
    flags,
    lives: Array.isArray(root.lives) ? root.lives : [],
    rules: Array.isArray(root.rules) ? root.rules : [],
    doh: Array.isArray(root.doh) ? root.doh : [],
    extra,
    warnings,
    repository,
  };
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
});

function xmlToObject(text: string): Record<string, unknown> {
  // DOCTYPE / ENTITY declarations are the vector for XXE and entity-expansion attacks. TVBox
  // configs never need them, so they are refused outright rather than "safely" interpreted.
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new TvboxError("XML 配置不允许包含 DOCTYPE/ENTITY", "CONFIG");
  const doc = xmlParser.parse(text) as Record<string, unknown>;
  const root = (doc.config ?? doc.tvbox ?? doc.root ?? doc) as Record<string, unknown>;
  const list = (v: unknown): Record<string, unknown>[] =>
    (v == null ? [] : Array.isArray(v) ? v : [v]) as Record<string, unknown>[];
  const unwrapList = (v: unknown, child: string) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return list((v as Record<string, unknown>)[child]);
    return list(v);
  };
  const out: Record<string, unknown> = { ...root };
  out.sites = unwrapList(root.sites ?? root.site, "site");
  out.parses = unwrapList(root.parses ?? root.parse, "parse");
  const fl = root.flags ?? root.flag;
  out.flags =
    fl && typeof fl === "object" && !Array.isArray(fl)
      ? list((fl as Record<string, unknown>).flag).map((f) => f["#text"] ?? f)
      : list(fl);
  return out;
}

/** Parses config text. `baseUrl` resolves relative references (the URL the config was fetched from). */
export function parseTvboxConfig(input: string, baseUrl?: string): ParsedConfig {
  if (Buffer.byteLength(input) > MAX_CONFIG_BYTES) throw new TvboxError("配置文件过大", "CONFIG");
  const text = unwrap(input);
  if (!text) throw new TvboxError("配置内容为空", "CONFIG");

  if (text.startsWith("<")) {
    try {
      return fromObject(xmlToObject(text), baseUrl, "xml");
    } catch (e) {
      if (e instanceof TvboxError) throw e;
      throw new TvboxError("XML 配置解析失败", "CONFIG");
    }
  }
  let root: unknown;
  try {
    root = JSON.parse(stripJsonComments(text));
    checkDepth(root);
  } catch (e) {
    if (e instanceof TvboxError) throw e;
    throw new TvboxError("配置不是有效的 JSON", "CONFIG");
  }
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new TvboxError("配置根节点必须是对象", "CONFIG");
  return fromObject(root as Record<string, unknown>, baseUrl, "json");
}

export type SiteSupport = {
  status: "supported" | "spider" | "unsupported";
  /** Chinese label shown in the admin UI. */
  label: string;
};

/** What Whale-Film can do with a site today (HTTP types natively; type 3 only with a Spider host). */
export function siteSupport(site: Pick<TvboxSiteDef, "type" | "api">): SiteSupport {
  if (site.type === 0 || site.type === 1 || site.type === 4) {
    if (/^https?:\/\//i.test(site.api))
      return { status: "supported", label: site.type === 0 ? "XML 接口" : "JSON 接口" };
    return { status: "unsupported", label: "接口地址不是 http(s)" };
  }
  if (site.type === 3) return { status: "spider", label: "Spider/JAR（需要隔离宿主）" };
  return { status: "unsupported", label: `暂不支持 type ${site.type}` };
}
