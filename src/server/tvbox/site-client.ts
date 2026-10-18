// HTTP adapters for TVBox site types 0 (XML), 1 and 4 (JSON): home, category, search, detail.
// Request shapes follow FlyTV SiteService.java (MIT, https://github.com/LanLanff/FlyTV @ 807a915).
// The response format is detected from the body, not from `type`: MacCMS mirrors often serve
// JSON for type 0 and XML for type 1.
import { XMLParser } from "fast-xml-parser";
import { guardedText, NetGuardError, type GuardOptions } from "./net-guard";
import { parsePlayLines } from "./play-parse";
import {
  TvboxError,
  type ListResult,
  type PageInfo,
  type TvboxSiteDef,
  type VodCategory,
  type VodDetail,
  type VodItem,
} from "./types";

type Rec = Record<string, unknown>;

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  trimValues: true,
  isArray: (name) => ["video", "ty", "dd"].includes(name),
});

/** Plain text of a value that may be a string, number, or {#text, @_attr} node. */
function txt(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object" && "#text" in (v as Rec)) return txt((v as Rec)["#text"]);
  return "";
}

const num = (v: unknown, d: number) => {
  const n = parseInt(txt(v), 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

const stripHtml = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

/** Same as in config.ts: DOCTYPE/ENTITY are never legitimate in a site response. */
function parseXml(text: string): Rec {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new TvboxError("站点返回了不安全的 XML", "FORMAT");
  try {
    return xml.parse(text) as Rec;
  } catch {
    throw new TvboxError("站点返回的 XML 无法解析", "FORMAT");
  }
}

export type Normalised = {
  records: Rec[];
  categories: VodCategory[];
  page: PageInfo;
  /** Set when the site answered but reported an error. */
  error?: string;
};

function fromJson(text: string): Normalised {
  let root: Rec;
  try {
    root = JSON.parse(text.replace(/^﻿/, "")) as Rec;
  } catch {
    throw new TvboxError("站点返回的内容不是有效的 JSON", "FORMAT");
  }
  if (!root || typeof root !== "object" || Array.isArray(root))
    throw new TvboxError("站点返回的 JSON 结构不正确", "FORMAT");
  const list = Array.isArray(root.list)
    ? (root.list as unknown[]).filter((x): x is Rec => !!x && typeof x === "object")
    : [];
  const cls = Array.isArray(root.class)
    ? (root.class as unknown[]).filter((x): x is Rec => !!x && typeof x === "object")
    : [];
  const hasList = Array.isArray(root.list) || Array.isArray(root.class);
  const code = root.code == null ? null : txt(root.code);
  return {
    records: list,
    categories: cls.map((c) => ({ id: txt(c.type_id), name: txt(c.type_name) })).filter((c) => c.id && c.name),
    page: {
      page: num(root.page, 1),
      pageCount: num(root.pagecount, 1),
      limit: num(root.limit, list.length || 20),
      total: num(root.total, list.length),
    },
    error: !hasList
      ? txt(root.msg) || "站点返回了空结果"
      : code && !["1", "200", "0"].includes(code) && list.length === 0
        ? txt(root.msg) || undefined
        : undefined,
  };
}

function fromXml(text: string): Normalised {
  const doc = parseXml(text);
  const rss = (doc.rss ?? doc) as Rec;
  const list = (rss.list ?? {}) as Rec;
  const videos = ((list.video ?? rss.video ?? []) as Rec[]).filter((v) => v && typeof v === "object");
  const tys = ((((rss.class ?? {}) as Rec).ty ?? []) as unknown[]).map((t) => ({
    id: txt((t as Rec)["@_id"]),
    name: txt(t),
  }));
  const records: Rec[] = videos.map((v) => {
    const dds = ((v.dl as Rec | undefined)?.dd ?? []) as unknown[];
    const from: string[] = [];
    const urls: string[] = [];
    for (const dd of dds) {
      from.push(txt((dd as Rec)["@_flag"]) || "线路");
      urls.push(txt(dd));
    }
    return {
      vod_id: txt(v.id),
      vod_name: txt(v.name),
      vod_pic: txt(v.pic),
      vod_remarks: txt(v.note),
      vod_year: txt(v.year),
      vod_area: txt(v.area),
      vod_lang: txt(v.lang),
      vod_actor: txt(v.actor),
      vod_director: txt(v.director),
      type_name: txt(v.type),
      vod_content: txt(v.des),
      vod_play_from: from.join("$$$"),
      vod_play_url: urls.join("$$$"),
    };
  });
  return {
    records,
    categories: tys.filter((c) => c.id && c.name),
    page: {
      page: num(list["@_page"] ?? rss.page, 1),
      pageCount: num(list["@_pagecount"] ?? rss.pagecount, 1),
      limit: num(list["@_pagesize"] ?? rss.limit, records.length || 20),
      total: num(list["@_recordcount"] ?? rss.total, records.length),
    },
  };
}

export function normaliseBody(text: string): Normalised {
  const t = text.trimStart();
  return t.startsWith("<") ? fromXml(t) : fromJson(t);
}

function toItem(r: Rec, site: TvboxSiteDef): VodItem {
  return {
    vodId: txt(r.vod_id),
    name: txt(r.vod_name),
    pic: txt(r.vod_pic),
    remarks: txt(r.vod_remarks),
    year: txt(r.vod_year),
    typeName: txt(r.type_name),
    siteKey: site.key,
    siteName: site.name,
  };
}

function toDetail(r: Rec, site: TvboxSiteDef): VodDetail {
  return {
    ...toItem(r, site),
    area: txt(r.vod_area),
    actor: txt(r.vod_actor),
    director: txt(r.vod_director),
    lang: txt(r.vod_lang),
    description: stripHtml(txt(r.vod_content) || txt(r.vod_blurb)),
    lines: parsePlayLines(txt(r.vod_play_from), txt(r.vod_play_url)),
  };
}

export function mapNetError(e: unknown): TvboxError {
  if (e instanceof TvboxError) return e;
  if (e instanceof NetGuardError) {
    const code =
      e.code === "TIMEOUT"
        ? "TIMEOUT"
        : e.code === "BLOCKED_URL" || e.code === "BLOCKED_ADDRESS"
          ? "BLOCKED"
          : "UPSTREAM";
    return new TvboxError(e.message, code);
  }
  return new TvboxError((e as Error).message || "未知错误", "UPSTREAM");
}

export type SiteClient = {
  home(): Promise<{ categories: VodCategory[]; list: ListResult }>;
  category(tid: string, page?: number): Promise<ListResult>;
  search(keyword: string, page?: number): Promise<ListResult>;
  detail(vodId: string): Promise<VodDetail>;
};

export type SiteClientOptions = { guard?: GuardOptions };

export function createSiteClient(site: TvboxSiteDef, options: SiteClientOptions = {}): SiteClient {
  if (![0, 1, 4].includes(site.type)) throw new TvboxError(`站点类型 ${site.type} 不由 HTTP 适配器处理`, "UNSUPPORTED");
  if (!/^https?:\/\//i.test(site.api)) throw new TvboxError("站点接口地址不是 http(s)", "UNSUPPORTED");
  const acList = site.type === 0 ? "videolist" : "detail";

  async function call(params: Record<string, string | undefined>): Promise<Normalised> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v != null) q.set(k, v);
    if (site.ext && !/^(\.|\/|https?:)/.test(site.ext)) q.set("extend", site.ext);
    const qs = q.toString();
    const url = site.api + (qs ? (site.api.includes("?") ? "&" : "?") + qs : "");
    let body: string;
    try {
      body = (await guardedText(url, { timeoutMs: 15_000, ...options.guard })).text;
    } catch (e) {
      throw mapNetError(e);
    }
    const n = normaliseBody(body);
    if (n.error) throw new TvboxError(n.error, "UPSTREAM");
    return n;
  }
  return createSiteClientFromNormalised(site, {
    home: () => call({ filter: "true" }),
    category: (tid, page) => call({ ac: acList, t: tid, pg: String(page) }),
    search: (keyword, page) => call({ wd: keyword, quick: "false", pg: page > 1 ? String(page) : undefined }),
    detail: (vodId) => call({ ac: acList, ids: vodId }),
  });
}

/** What a transport (HTTP API or spider host) provides: normalised records per operation. */
export type NormalisedSource = {
  home(): Promise<Normalised>;
  category(tid: string, page: number): Promise<Normalised>;
  search(keyword: string, page: number): Promise<Normalised>;
  detail(vodId: string): Promise<Normalised>;
};

/** Turns a transport into the SiteClient the rest of the system uses (shared by HTTP and spider sites). */
export function createSiteClientFromNormalised(site: TvboxSiteDef, src: NormalisedSource): SiteClient {
  const checked = async (p: Promise<Normalised>) => {
    const n = await p.catch((e) => {
      throw mapNetError(e);
    });
    if (n.error) throw new TvboxError(n.error, "UPSTREAM");
    return n;
  };
  const toList = (n: Normalised): ListResult => ({
    items: n.records.map((r) => toItem(r, site)).filter((i) => i.vodId && i.name),
    page: n.page,
  });
  return {
    async home() {
      const n = await checked(src.home());
      return { categories: n.categories, list: toList(n) };
    },
    async category(tid, page = 1) {
      return toList(await checked(src.category(tid, page)));
    },
    async search(keyword, page = 1) {
      if (!site.searchable) return { items: [], page: { page: 1, pageCount: 1, limit: 0, total: 0 } };
      return toList(await checked(src.search(keyword, page)));
    },
    async detail(vodId) {
      const n = await checked(src.detail(vodId));
      const rec = n.records[0];
      if (!rec) throw new TvboxError("详情获取失败：站点没有返回该影片", "NOT_FOUND");
      return toDetail(rec, site);
    },
  };
}
