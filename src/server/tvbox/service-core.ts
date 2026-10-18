// TVBox configuration, site and library management. Framework-agnostic: the Prisma client is injected
// (no "server-only", no "@/lib/db"), so scripts and integration tests can use it.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { encodeTvboxKey } from "../providers/tvbox";
import { parseTvboxConfig, siteSupport, MAX_CONFIG_BYTES } from "./config";
import { guardedText, type GuardOptions } from "./net-guard";
import { analyzePlayUrl, mimeFor } from "./playback";
import { aggregateSearch, TtlCache, type AggregateOptions, type AggregateResult, type SearchTarget } from "./search";
import { createSiteClient, mapNetError, type SiteClient } from "./site-client";
import { createSpiderSiteClient, spiderHostFor, spiderPlayer } from "./spider-client";
import {
  TvboxError,
  type PlaybackAnalysis,
  type ParsedConfig,
  type TvboxParseDef,
  type TvboxSiteDef,
  type VodDetail,
} from "./types";

type Db = PrismaClient;
const json = (v: unknown) => v as Prisma.InputJsonValue;

// ---------------------------------------------------------------------------
// Settings and access control
// ---------------------------------------------------------------------------

export type TvboxSettings = {
  /** Per-request timeout for site APIs. */
  requestTimeoutMs: number;
  /** Maximum simultaneous site requests in an aggregated search. */
  maxConcurrency: number;
  /** How long search / category results are cached. */
  cacheTtlSec: number;
  /** Per-site budget inside an aggregated search. */
  searchTimeoutMs: number;
  /** Whether non-admin users may add their own PRIVATE configs. */
  allowPrivateConfigs: boolean;
  /** Minutes between automatic refreshes of remote configs (cron). */
  autoRefreshMin: number | null;
  /** Spider host (Java) base URL; empty = Spider/JAR sites stay unsupported. */
  spiderHostUrl: string;
};

export const DEFAULT_SETTINGS: TvboxSettings = {
  requestTimeoutMs: 15_000,
  maxConcurrency: 4,
  cacheTtlSec: 300,
  searchTimeoutMs: 10_000,
  allowPrivateConfigs: false,
  autoRefreshMin: null,
  spiderHostUrl: "",
};

export function normaliseSettings(input: Partial<TvboxSettings> | null | undefined): TvboxSettings {
  const clamp = (v: unknown, lo: number, hi: number, d: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d;
  const s = input ?? {};
  return {
    requestTimeoutMs: clamp(s.requestTimeoutMs, 1_000, 60_000, DEFAULT_SETTINGS.requestTimeoutMs),
    maxConcurrency: clamp(s.maxConcurrency, 1, 16, DEFAULT_SETTINGS.maxConcurrency),
    cacheTtlSec: clamp(s.cacheTtlSec, 0, 86_400, DEFAULT_SETTINGS.cacheTtlSec),
    searchTimeoutMs: clamp(s.searchTimeoutMs, 1_000, 60_000, DEFAULT_SETTINGS.searchTimeoutMs),
    allowPrivateConfigs: !!s.allowPrivateConfigs,
    autoRefreshMin: s.autoRefreshMin == null ? null : clamp(s.autoRefreshMin, 5, 10_080, 1_440),
    spiderHostUrl: typeof s.spiderHostUrl === "string" ? s.spiderHostUrl.trim() : "",
  };
}

export type Viewer = { id: string; admin: boolean };

/** Configs the viewer may USE (search, browse, play): enabled GLOBAL ones plus their own PRIVATE ones. */
export const usableConfigWhere = (v: Viewer): Prisma.TvboxConfigWhereInput => ({
  enabled: true,
  OR: [{ scope: "GLOBAL" }, { scope: "PRIVATE", ownerId: v.id }],
});

/** Configs the viewer may SEE in a management list. Administrators do not see other users' PRIVATE configs. */
export const visibleConfigWhere = (v: Viewer): Prisma.TvboxConfigWhereInput =>
  v.admin ? { OR: [{ scope: "GLOBAL" }, { scope: "PRIVATE", ownerId: v.id }] } : { scope: "PRIVATE", ownerId: v.id };

export function canManageConfig(
  v: Viewer,
  config: { scope: "GLOBAL" | "PRIVATE"; ownerId: string | null },
  settings: Pick<TvboxSettings, "allowPrivateConfigs">,
): boolean {
  if (config.scope === "GLOBAL") return v.admin;
  return config.ownerId === v.id && (v.admin || settings.allowPrivateConfigs);
}

export class AccessError extends Error {
  constructor(message = "没有权限访问该影视源") {
    super(message);
    this.name = "AccessError";
  }
}

/** Loads a config the viewer may manage, or throws AccessError (also for ids that do not exist). */
export async function requireManagedConfig(db: Db, v: Viewer, id: string, settings: TvboxSettings) {
  const config = await db.tvboxConfig.findUnique({ where: { id } });
  if (!config || !canManageConfig(v, config, settings)) throw new AccessError();
  return config;
}

/** Loads a site the viewer may use, or throws AccessError. */
export async function requireUsableSite(db: Db, v: Viewer, siteId: string) {
  const site = await db.tvboxSite.findFirst({
    where: { id: siteId, enabled: true, config: usableConfigWhere(v) },
    include: { config: true },
  });
  if (!site) throw new AccessError();
  return site;
}

// ---------------------------------------------------------------------------
// Config import, refresh and rollback
// ---------------------------------------------------------------------------

export async function fetchConfigText(url: string, guard: GuardOptions = {}): Promise<{ text: string; url: string }> {
  try {
    const r = await guardedText(url, { timeoutMs: 20_000, maxBytes: MAX_CONFIG_BYTES, ...guard });
    return { text: r.text, url: r.url };
  } catch (e) {
    throw mapNetError(e);
  }
}

export type ConfigPreview = {
  config: ParsedConfig;
  sites: (TvboxSiteDef & { support: ReturnType<typeof siteSupport> })[];
  counts: { total: number; supported: number; spider: number; unsupported: number };
};

/** Parses without saving: what the admin sees before pressing "保存". */
export function previewConfig(text: string, baseUrl?: string): ConfigPreview {
  const config = parseTvboxConfig(text, baseUrl);
  const sites = config.sites.map((s) => ({ ...s, support: siteSupport(s) }));
  return {
    config,
    sites,
    counts: {
      total: sites.length,
      supported: sites.filter((s) => s.support.status === "supported").length,
      spider: sites.filter((s) => s.support.status === "spider").length,
      unsupported: sites.filter((s) => s.support.status === "unsupported").length,
    },
  };
}

export const siteDefFromRow = (s: {
  key: string;
  name: string;
  type: number;
  api: string;
  ext: string;
  jar: string;
  logo: string;
  searchable: boolean;
  quickSearch: boolean;
  hidden: boolean;
  raw: unknown;
}): TvboxSiteDef => ({ ...s, raw: (s.raw ?? {}) as Record<string, unknown> });

export const parsesFromMeta = (meta: unknown): TvboxParseDef[] => {
  const p = (meta as { parses?: unknown } | null)?.parses;
  return Array.isArray(p) ? (p as TvboxParseDef[]) : [];
};

/** What the TVBox media provider needs to play one site's episodes (stored on its MediaSource; no secrets). */
export function mediaSourceConfig(
  site: Parameters<typeof siteDefFromRow>[0],
  parses: TvboxParseDef[],
  spider?: { jar: string; flags: string[] },
) {
  const base = { siteKey: site.key, siteName: site.name, type: site.type, api: site.api, ext: site.ext, parses };
  return site.type === 3 ? { ...base, jar: spider?.jar ?? site.jar, flags: spider?.flags ?? [] } : base;
}

/** Jar and vip flags of a spider site: the site's own jar, else the config's global `spider`. */
export const spiderInfo = (site: { jar: string; config: { spider: string | null; meta: unknown } }) => ({
  jar: site.jar || site.config.spider || "",
  flags: ((site.config.meta as { flags?: unknown } | null)?.flags as string[] | undefined) ?? [],
});

/** A site can be used when it is an HTTP type, or a spider type and a Spider host is configured. */
export const supportOk = (support: string, settings: Pick<TvboxSettings, "spiderHostUrl">) =>
  support === "supported" || (support === "spider" && !!settings.spiderHostUrl);

const REMOVED_NOTE = "站点已从最新配置中移除";

export type ImportInput = {
  name: string;
  scope: "GLOBAL" | "PRIVATE";
  ownerId?: string | null;
  sourceUrl?: string | null;
  text: string;
  /** Existing config to update in place (refresh / re-import). */
  configId?: string;
};

export type ImportResult = { configId: string; version: number; unchanged: boolean; sites: number; warnings: string[] };

/**
 * Imports config text as a new version. Parsing happens before anything is written, so a bad config never
 * replaces the last good one (it is only recorded as a failed version). Sites keep their ids, enabled flags,
 * resources and library links across updates; sites that disappeared from the config are disabled, not deleted.
 */
export async function importConfig(db: Db, input: ImportInput): Promise<ImportResult> {
  if (input.scope === "PRIVATE" && !input.ownerId) throw new TvboxError("私人配置必须有所有者", "CONFIG");

  let parsed: ParsedConfig;
  try {
    parsed = parseTvboxConfig(input.text, input.sourceUrl ?? undefined);
  } catch (e) {
    if (input.configId) await recordFailure(db, input.configId, input.text, (e as Error).message);
    throw e;
  }
  if (parsed.repository) throw new TvboxError("这是多仓库索引，请选择其中一个配置地址再导入", "CONFIG");
  if (parsed.sites.length === 0) {
    const err = new TvboxError("配置中没有可用站点", "CONFIG");
    if (input.configId) await recordFailure(db, input.configId, input.text, err.message);
    throw err;
  }

  const checksum = createHash("sha256").update(input.text).digest("hex");
  const meta = {
    format: parsed.format,
    parses: parsed.parses,
    flags: parsed.flags,
    lives: parsed.lives,
    rules: parsed.rules,
    doh: parsed.doh,
    extra: parsed.extra,
    warnings: parsed.warnings,
  };

  return db.$transaction(async (tx) => {
    let config = input.configId ? await tx.tvboxConfig.findUniqueOrThrow({ where: { id: input.configId } }) : null;
    if (config) {
      const last = await tx.tvboxConfigVersion.findFirst({
        where: { configId: config.id, version: config.currentVersion },
      });
      if (last?.checksum === checksum) {
        await tx.tvboxConfig.update({ where: { id: config.id }, data: { lastSyncedAt: new Date(), lastError: null } });
        return {
          configId: config.id,
          version: config.currentVersion,
          unchanged: true,
          sites: parsed.sites.length,
          warnings: parsed.warnings,
        };
      }
    } else {
      config = await tx.tvboxConfig.create({
        data: {
          name: input.name,
          scope: input.scope,
          ownerId: input.ownerId ?? null,
          sourceUrl: input.sourceUrl ?? null,
        },
      });
    }

    const top = await tx.tvboxConfigVersion.aggregate({ where: { configId: config.id }, _max: { version: true } });
    const version = (top._max.version ?? 0) + 1;
    await tx.tvboxConfigVersion.create({
      data: { configId: config.id, version, raw: input.text, checksum, siteCount: parsed.sites.length, ok: true },
    });
    await tx.tvboxConfig.update({
      where: { id: config.id },
      data: {
        currentVersion: version,
        spider: parsed.spider,
        meta: json(meta),
        lastSyncedAt: new Date(),
        lastError: null,
        sourceUrl: input.sourceUrl ?? config.sourceUrl,
      },
    });

    const existing = await tx.tvboxSite.findMany({ where: { configId: config.id } });
    const byKey = new Map(existing.map((s) => [s.key, s]));
    const keep = new Set<string>();
    for (const s of parsed.sites) {
      keep.add(s.key);
      const data = {
        name: s.name,
        type: s.type,
        api: s.api,
        ext: s.ext,
        jar: s.jar,
        logo: s.logo,
        searchable: s.searchable,
        quickSearch: s.quickSearch,
        hidden: s.hidden,
        raw: json(s.raw),
        support: siteSupport(s).status,
      };
      const prev = byKey.get(s.key);
      // A site that was disabled only because an earlier config dropped it comes back with the config.
      const revived =
        prev?.lastError === REMOVED_NOTE ? { enabled: siteSupport(s).status === "supported", lastError: null } : {};
      const row = prev
        ? await tx.tvboxSite.update({ where: { id: prev.id }, data: { ...data, ...revived } })
        : await tx.tvboxSite.create({
            data: { ...data, configId: config.id, key: s.key, enabled: siteSupport(s).status === "supported" },
          });
      if (row.mediaSourceId) {
        await tx.mediaSource.update({
          where: { id: row.mediaSourceId },
          data: {
            config: json(
              mediaSourceConfig(
                row,
                parsed.parses,
                row.type === 3 ? { jar: row.jar || parsed.spider || "", flags: parsed.flags } : undefined,
              ),
            ),
          },
        });
      }
    }
    for (const prev of existing) {
      if (!keep.has(prev.key)) {
        await tx.tvboxSite.update({
          where: { id: prev.id },
          data: { enabled: false, lastError: REMOVED_NOTE },
        });
      }
    }
    return { configId: config.id, version, unchanged: false, sites: parsed.sites.length, warnings: parsed.warnings };
  });
}

async function recordFailure(db: Db, configId: string, raw: string, error: string) {
  const top = await db.tvboxConfigVersion.aggregate({ where: { configId }, _max: { version: true } });
  await db.tvboxConfigVersion.create({
    data: {
      configId,
      version: (top._max.version ?? 0) + 1,
      raw: raw.slice(0, 200_000),
      checksum: "",
      ok: false,
      error: error.slice(0, 500),
    },
  });
  await db.tvboxConfig.update({ where: { id: configId }, data: { lastError: error.slice(0, 500) } });
}

/** Re-fetches a remote config. On failure the previous good version stays active and the error is recorded. */
export async function refreshConfig(db: Db, configId: string, guard: GuardOptions = {}): Promise<ImportResult> {
  const config = await db.tvboxConfig.findUniqueOrThrow({ where: { id: configId } });
  if (!config.sourceUrl) throw new TvboxError("该配置不是从 URL 导入的，无法刷新", "CONFIG");
  let fetched;
  try {
    fetched = await fetchConfigText(config.sourceUrl, guard);
  } catch (e) {
    await db.tvboxConfig.update({ where: { id: configId }, data: { lastError: (e as Error).message.slice(0, 500) } });
    throw e;
  }
  return importConfig(db, {
    name: config.name,
    scope: config.scope,
    ownerId: config.ownerId,
    sourceUrl: fetched.url === config.sourceUrl ? config.sourceUrl : config.sourceUrl,
    text: fetched.text,
    configId,
  });
}

/** Re-activates an older successful version by importing its saved text as a new version. */
export async function rollbackConfig(db: Db, configId: string, version: number): Promise<ImportResult> {
  const config = await db.tvboxConfig.findUniqueOrThrow({ where: { id: configId } });
  const target = await db.tvboxConfigVersion.findUnique({ where: { configId_version: { configId, version } } });
  if (!target || !target.ok) throw new TvboxError("该版本不可用于回滚", "CONFIG");
  return importConfig(db, {
    name: config.name,
    scope: config.scope,
    ownerId: config.ownerId,
    sourceUrl: config.sourceUrl,
    text: target.raw,
    configId,
  });
}

/** Configs whose automatic refresh is due (global default interval or per-config interval). */
export async function dueConfigs(db: Db, settings: TvboxSettings, now = new Date()) {
  const configs = await db.tvboxConfig.findMany({ where: { enabled: true, sourceUrl: { not: null } } });
  return configs.filter((c) => {
    const every = c.refreshIntervalMin ?? settings.autoRefreshMin;
    return every != null && (!c.lastSyncedAt || now.getTime() - c.lastSyncedAt.getTime() >= every * 60_000);
  });
}

// ---------------------------------------------------------------------------
// Site clients, health and search
// ---------------------------------------------------------------------------

export type SiteRow = Awaited<ReturnType<typeof requireUsableSite>>;

export function clientFor(site: SiteRow, settings: TvboxSettings, guard: GuardOptions = {}): SiteClient {
  if (site.type === 3) {
    if (!settings.spiderHostUrl)
      throw new TvboxError("Spider/JAR 站点需要隔离的 Spider 宿主（管理员尚未配置）", "SPIDER");
    return createSpiderSiteClient(
      siteDefFromRow(site),
      spiderInfo(site).jar,
      spiderHostFor(settings.spiderHostUrl, { guard }),
    );
  }
  return createSiteClient(siteDefFromRow(site), { guard: { timeoutMs: settings.requestTimeoutMs, ...guard } });
}

const sanitize = (m: string) => m.replace(/https?:\/\/\S+/g, "[url]").slice(0, 300);

export async function recordHealth(
  db: Db,
  siteId: string,
  check: string,
  ok: boolean,
  latencyMs: number,
  message?: string,
) {
  await db.tvboxHealthLog.create({
    data: { siteId, check, ok, latencyMs, message: message ? sanitize(message) : null },
  });
  await db.tvboxSite.update({
    where: { id: siteId },
    data: { lastLatencyMs: latencyMs, lastCheckedAt: new Date(), lastError: ok ? null : sanitize(message ?? "失败") },
  });
  // Keep the log bounded.
  const old = await db.tvboxHealthLog.findMany({
    where: { siteId },
    orderBy: { createdAt: "desc" },
    skip: 100,
    select: { id: true },
  });
  if (old.length) await db.tvboxHealthLog.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
}

export type SiteCheck = "categories" | "search" | "detail" | "play";

/** Admin "测试" buttons: runs one check against a site and logs the result. */
export async function testSite(
  db: Db,
  siteId: string,
  check: SiteCheck,
  settings: TvboxSettings,
  guard: GuardOptions = {},
  probe?: string,
) {
  const site = await db.tvboxSite.findUniqueOrThrow({ where: { id: siteId }, include: { config: true } });
  const started = Date.now();
  try {
    const client = clientFor(site as SiteRow, settings, guard);
    let message = "";
    if (check === "categories") {
      const home = await client.home();
      message = `${home.categories.length} 个分类，首页 ${home.list.items.length} 条`;
    } else if (check === "search") {
      const r = await client.search(probe || "a");
      message = `${r.items.length} 条结果`;
    } else if (check === "detail") {
      const home = await client.home();
      const first = home.list.items[0] ?? (await client.search(probe || "a")).items[0];
      if (!first) throw new TvboxError("站点没有可用于测试详情的影片", "NOT_FOUND");
      const d = await client.detail(first.vodId);
      message = `${d.name}：${d.lines.length} 条线路`;
    } else {
      const home = await client.home();
      const first = home.list.items[0] ?? (await client.search(probe || "a")).items[0];
      if (!first) throw new TvboxError("站点没有可用于测试播放的影片", "NOT_FOUND");
      const d = await client.detail(first.vodId);
      const ep = d.lines[0]?.episodes[0];
      if (!ep) throw new TvboxError("影片没有播放线路", "NOT_FOUND");
      // Spider play ids are opaque: ask the spider (playerContent) what they resolve to, then classify that.
      let playUrl = ep.url;
      if (site.type === 3) {
        const info = spiderInfo(site as never);
        const r = await spiderPlayer(
          spiderHostFor(settings.spiderHostUrl, { guard }),
          siteDefFromRow(site),
          info.jar,
          d.lines[0].name,
          ep.url,
          info.flags,
        );
        playUrl = r.url;
      }
      const a = analyzePlayUrl(playUrl);
      message = `${d.name} / ${d.lines[0].name} / ${ep.name}：${a.kind}${a.reason ? `（${a.reason}）` : ""}`;
    }
    const ms = Date.now() - started;
    await recordHealth(db, siteId, check, true, ms, message);
    return { ok: true as const, ms, message };
  } catch (e) {
    const ms = Date.now() - started;
    const message = (e as Error).message;
    await recordHealth(db, siteId, check, false, ms, message);
    return { ok: false as const, ms, message };
  }
}

const searchCache = new TtlCache<import("./types").VodItem[]>(300_000, 500);

export type SearchOptions = {
  siteIds?: string[];
  page?: number;
  signal?: AbortSignal;
  guard?: GuardOptions;
  onSite?: AggregateOptions["onSite"];
};

/** Sites the viewer can search right now: enabled, supported, not hidden, searchable. */
export async function searchableSites(
  db: Db,
  v: Viewer,
  siteIds?: string[],
  settings: Pick<TvboxSettings, "spiderHostUrl"> = DEFAULT_SETTINGS,
) {
  return db.tvboxSite.findMany({
    where: {
      enabled: true,
      hidden: false,
      searchable: true,
      support: settings.spiderHostUrl ? { in: ["supported", "spider"] } : "supported",
      config: usableConfigWhere(v),
      ...(siteIds?.length ? { id: { in: siteIds } } : {}),
    },
    include: { config: true },
    orderBy: [{ config: { scope: "asc" } }, { name: "asc" }],
  });
}

export async function searchAcrossSites(
  db: Db,
  v: Viewer,
  keyword: string,
  settings: TvboxSettings,
  opts: SearchOptions = {},
): Promise<AggregateResult> {
  const q = keyword.trim().slice(0, 100);
  if (!q) return { items: [], sites: [], cancelled: false };
  const page = opts.page ?? 1;
  const sites = await searchableSites(db, v, opts.siteIds, settings);
  const ttl = settings.cacheTtlSec * 1000;
  const targets: SearchTarget[] = sites.map((s) => ({
    key: s.id,
    name: s.name,
    run: async () => {
      const ck = `${s.id}|${s.config.currentVersion}|${page}|${q.toLowerCase()}`;
      const hit = ttl > 0 ? searchCache.get(ck) : undefined;
      if (hit) return hit;
      const started = Date.now();
      try {
        const res = await clientFor(s as SiteRow, settings, opts.guard).search(q, page);
        // The row id, not the config key, identifies the site everywhere downstream.
        const items = res.items.map((i) => ({ ...i, siteKey: s.id }));
        if (ttl > 0) searchCache.set(ck, items);
        db.tvboxSite
          .update({
            where: { id: s.id },
            data: { lastLatencyMs: Date.now() - started, lastCheckedAt: new Date(), lastError: null },
          })
          .catch(() => {});
        return items;
      } catch (e) {
        recordHealth(db, s.id, "search", false, Date.now() - started, (e as Error).message).catch(() => {});
        throw e;
      }
    },
  }));
  return aggregateSearch(targets, {
    concurrency: settings.maxConcurrency,
    perSiteTimeoutMs: settings.searchTimeoutMs,
    signal: opts.signal,
    onSite: opts.onSite,
  });
}

// ---------------------------------------------------------------------------
// Library: resource -> Title, lines -> MediaFiles
// ---------------------------------------------------------------------------

/** Episode number from a TVBox episode name ("第12集", "EP03", "12"), else its 1-based position. */
export function episodeNumber(name: string, index: number): number {
  const m =
    /第\s*(\d{1,4})\s*[集话話期]/.exec(name) ??
    /(?:^|[^a-z])(?:ep?|e)\s*(\d{1,4})(?![0-9])/i.exec(name) ??
    /^\s*(\d{1,4})\s*$/.exec(name);
  const n = m ? parseInt(m[1], 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : index + 1;
}

async function ensureMediaSource(
  db: Db,
  site: {
    id: string;
    name: string;
    mediaSourceId: string | null;
    key: string;
    type: number;
    api: string;
    ext: string;
    jar: string;
    logo: string;
    searchable: boolean;
    quickSearch: boolean;
    hidden: boolean;
    raw: unknown;
    config: { meta: unknown; name: string; spider: string | null };
  },
) {
  const config = json(
    mediaSourceConfig(
      site as never,
      parsesFromMeta(site.config.meta),
      site.type === 3 ? spiderInfo(site as never) : undefined,
    ),
  );
  if (site.mediaSourceId) {
    await db.mediaSource.update({ where: { id: site.mediaSourceId }, data: { config, enabled: true } });
    return site.mediaSourceId;
  }
  const source = await db.mediaSource.create({
    data: {
      name: `TVBox · ${site.config.name} · ${site.name}`,
      provider: "tvbox",
      config,
      status: "CONNECTED",
      statusMessage: "TVBox HTTP 站点",
      lastValidatedAt: new Date(),
    },
  });
  await db.tvboxSite.update({ where: { id: site.id }, data: { mediaSourceId: source.id } });
  return source.id;
}

export type AddToLibraryResult = { resourceId: string; files: number; skipped: number; removed: number };

/**
 * Stores a resource's lines/episodes and maps them to a Whale-Film Title as MediaFiles, so the existing
 * SourceResolver, progress tracking and player handle them. Only GLOBAL configs may feed the shared library;
 * only media / HLS / parser-resolvable entries become files (share links, magnets and unsupported containers are skipped).
 */
export async function addToLibrary(
  db: Db,
  input: { siteId: string; titleId: string; detail: VodDetail },
  settings: Pick<TvboxSettings, "spiderHostUrl"> = DEFAULT_SETTINGS,
): Promise<AddToLibraryResult> {
  const site = await db.tvboxSite.findUniqueOrThrow({ where: { id: input.siteId }, include: { config: true } });
  if (site.config.scope !== "GLOBAL") throw new TvboxError("私人配置不能加入共享影视库", "CONFIG");
  if (!supportOk(site.support, settings)) throw new TvboxError("该站点类型暂不支持播放", "UNSUPPORTED");
  const title = await db.title.findUniqueOrThrow({ where: { id: input.titleId }, select: { id: true, type: true } });
  const sourceId = await ensureMediaSource(db, site);
  const { detail } = input;

  const resource = await db.tvboxResource.upsert({
    where: { siteId_vodId: { siteId: site.id, vodId: detail.vodId } },
    create: {
      siteId: site.id,
      vodId: detail.vodId,
      name: detail.name,
      year: detail.year || null,
      pic: detail.pic || null,
      remarks: detail.remarks || null,
      typeName: detail.typeName || null,
      titleId: title.id,
      matchStatus: "CONFIRMED",
    },
    update: {
      name: detail.name,
      year: detail.year || null,
      pic: detail.pic || null,
      remarks: detail.remarks || null,
      typeName: detail.typeName || null,
      titleId: title.id,
      matchStatus: "CONFIRMED",
      offline: false,
      lastSyncedAt: new Date(),
    },
  });

  const previous = await db.tvboxEpisode.findMany({
    where: { line: { resourceId: resource.id }, mediaFileId: { not: null } },
    select: { mediaFileId: true },
  });
  const season =
    title.type === "SERIES"
      ? await db.season.upsert({
          where: { titleId_number: { titleId: title.id, number: 1 } },
          create: { titleId: title.id, number: 1 },
          update: {},
        })
      : null;

  const used = new Set<string>();
  let files = 0;
  let skipped = 0;
  await db.tvboxLine.deleteMany({ where: { resourceId: resource.id } });
  for (const [li, line] of detail.lines.entries()) {
    const lineRow = await db.tvboxLine.create({ data: { resourceId: resource.id, name: line.name, position: li } });
    for (const ep of line.episodes) {
      // Spider play ids are opaque (resolved by the spider at playback time), not URLs.
      const analysis: PlaybackAnalysis = site.type === 3 ? { kind: "needs-parser" } : analyzePlayUrl(ep.url);
      const playable = analysis.kind === "direct" || analysis.kind === "hls" || analysis.kind === "needs-parser";
      let episodeId: string | null = null;
      let mediaFileId: string | null = null;
      if (playable) {
        if (season) {
          const number = episodeNumber(ep.name, ep.index);
          const e = await db.episode.upsert({
            where: { seasonId_number: { seasonId: season.id, number } },
            create: { seasonId: season.id, number },
            update: {},
            select: { id: true },
          });
          episodeId = e.id;
        }
        const fileKey = encodeTvboxKey(line.name, ep.url, `${li}.${ep.index}`);
        if (!used.has(`${episodeId}|${fileKey}`)) {
          used.add(`${episodeId}|${fileKey}`);
          const mime =
            analysis.kind === "hls" || analysis.kind === "direct" ? mimeFor(ep.url, analysis.kind) : "video/mp4";
          const file = await db.mediaFile.upsert({
            where: { sourceId_fileKey: { sourceId, fileKey } },
            create: {
              sourceId,
              fileKey,
              name: `${line.name} · ${ep.name}`,
              path: `${detail.name}/${line.name}/${ep.name}`,
              mimeType: mime,
              titleId: title.id,
              episodeId,
              matchStatus: "CONFIRMED",
              matchScore: 1,
              priority: season ? li : li * 100 + ep.index,
            },
            update: {
              name: `${line.name} · ${ep.name}`,
              path: `${detail.name}/${line.name}/${ep.name}`,
              mimeType: mime,
              titleId: title.id,
              episodeId,
              matchStatus: "CONFIRMED",
              missing: false,
              priority: season ? li : li * 100 + ep.index,
              lastSeenAt: new Date(),
            },
          });
          mediaFileId = file.id;
          files++;
        } else skipped++;
      } else skipped++;
      await db.tvboxEpisode.create({
        data: { lineId: lineRow.id, index: ep.index, name: ep.name, playId: ep.url, episodeId, mediaFileId },
      });
    }
  }
  const keep = new Set(
    (
      await db.tvboxEpisode.findMany({
        where: { line: { resourceId: resource.id }, mediaFileId: { not: null } },
        select: { mediaFileId: true },
      })
    ).map((e) => e.mediaFileId!),
  );
  const stale = previous.map((p) => p.mediaFileId!).filter((id) => !keep.has(id));
  if (stale.length) await db.mediaFile.updateMany({ where: { id: { in: stale } }, data: { missing: true } });
  return { resourceId: resource.id, files, skipped, removed: stale.length };
}

/** Takes a resource offline: its files stop playing, links and history stay. */
export async function setResourceOffline(db: Db, resourceId: string, offline: boolean) {
  const files = await db.tvboxEpisode.findMany({
    where: { line: { resourceId }, mediaFileId: { not: null } },
    select: { mediaFileId: true },
  });
  await db.mediaFile.updateMany({
    where: { id: { in: files.map((f) => f.mediaFileId!) } },
    data: { missing: offline },
  });
  await db.tvboxResource.update({ where: { id: resourceId }, data: { offline } });
}
