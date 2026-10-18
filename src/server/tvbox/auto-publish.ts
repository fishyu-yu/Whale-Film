// Automatic publishing of TVBox site content (opt-in per GLOBAL config, decided by the site owner).
//
// For every enabled, usable site of the config: list the home page and the first pages of each category,
// fetch details of titles not seen before, match them (catalogue first, then TMDB / backup metadata; no
// confident match -> a title built from the site's own data), add the playable lines to the library and
// publish the titles this run created. Titles an administrator already has (published, draft, archived)
// are linked to but never published or un-archived. Bounded by a per-run title limit and a time budget;
// one failing site or title never stops the run. Framework-agnostic (Prisma client and providers injected).
import type { PrismaClient } from "@/generated/prisma/client";
import { importTitle } from "../metadata/import";
import type { MetadataProvider } from "../metadata/types";
import { uniqueSlug } from "../slug";
import type { GuardOptions } from "./net-guard";
import { guessKind, cleanName, suggestMatches } from "./match";
import { analyzePlayUrl } from "./playback";
import {
  addToLibrary,
  clientFor,
  siteDefFromRow,
  spiderInfo,
  supportOk,
  type SiteRow,
  type TvboxSettings,
} from "./service-core";
import { spiderHostFor, spiderPlayer } from "./spider-client";
import { TvboxError, type VodDetail, type VodItem } from "./types";

export type AutoPublishStats = {
  status: "running" | "done" | "error";
  startedAt: string;
  finishedAt?: string;
  /** New titles created and published by this run. */
  created: number;
  /** Resources linked to titles that already existed. */
  linked: number;
  skipped: number;
  failed: number;
  sites: { name: string; ok: boolean; found: number; error?: string }[];
  message?: string;
};

export type AutoPublishDeps = {
  settings: TvboxSettings;
  providers: MetadataProvider[];
  guard?: GuardOptions;
  signal?: AbortSignal;
  /** Wall-clock budget for the whole run. */
  budgetMs?: number;
  now?: () => number;
};

const STALE_RUN_MS = 15 * 60_000;
const MAX_CATEGORIES = 8;
const PAGES_PER_CATEGORY = 2;

const httpsOnly = (u: string) => (/^https:\/\//i.test(u) && u.length < 2000 ? u : null);
const hasPlayable = (d: VodDetail) =>
  d.lines.some((l) => l.episodes.some((e) => ["direct", "hls", "needs-parser"].includes(analyzePlayUrl(e.url).kind)));

const SPIDER_PROBE_LINES = 6;
const BARREN_LIMIT = 5;

/**
 * Spider play ids are opaque, so "playable" is only known after the spider resolves them. Probes the first episode of
 * each of the first lines and keeps only the lines that resolve to a media / HLS URL (not a page that needs sniffing).
 */
async function playableSpiderLines(site: SiteRow, detail: VodDetail, deps: AutoPublishDeps): Promise<VodDetail> {
  const info = spiderInfo(site);
  const host = spiderHostFor(deps.settings.spiderHostUrl, { guard: deps.guard });
  const def = siteDefFromRow(site);
  const lines: VodDetail["lines"] = [];
  for (const line of detail.lines.slice(0, SPIDER_PROBE_LINES)) {
    const ep = line.episodes[0];
    if (!ep) continue;
    try {
      const r = await spiderPlayer(host, def, info.jar, line.name, ep.url, info.flags);
      const kind = analyzePlayUrl(r.url).kind;
      if (kind === "direct" || kind === "hls") lines.push(line);
    } catch {
      /* this line does not resolve: leave it out */
    }
  }
  return { ...detail, lines };
}

/** Candidate list for one site: home page + the first pages of the first categories, deduplicated. */
async function candidates(site: SiteRow, deps: AutoPublishDeps, cap: number): Promise<VodItem[]> {
  const client = clientFor(site, deps.settings, deps.guard);
  const home = await client.home();
  const seen = new Map<string, VodItem>();
  const add = (items: VodItem[]) => items.forEach((i) => seen.size < cap && !seen.has(i.vodId) && seen.set(i.vodId, i));
  add(home.list.items);
  for (const cat of home.categories.slice(0, MAX_CATEGORIES)) {
    for (let page = 1; page <= PAGES_PER_CATEGORY && seen.size < cap; page++) {
      if (deps.signal?.aborted) return [...seen.values()];
      try {
        const r = await client.category(cat.id, page);
        add(r.items);
        if (page >= r.page.pageCount) break;
      } catch {
        break; // a broken category must not hide the others
      }
    }
  }
  return [...seen.values()];
}

/** A title built only from what the site knows. Published later, once playable files are attached. */
async function createFromSite(db: PrismaClient, d: VodDetail): Promise<string> {
  const kind = guessKind(d, d);
  const year = /^\d{4}$/.test(d.year) ? Number(d.year) : null;
  const name = cleanName(d.name) || d.name;
  const t = await db.title.create({
    data: {
      slug: await uniqueSlug(db, year ? `${name} ${year}` : name),
      type: kind === "movie" ? "MOVIE" : "SERIES",
      isAnime: /动漫|动画|anime/i.test(d.typeName),
      name,
      year,
      overview: d.description || null,
      genres: d.typeName
        ? d.typeName
            .split(/[,，/、\s]+/)
            .filter(Boolean)
            .slice(0, 5)
        : [],
      countries: d.area
        ? d.area
            .split(/[,，/、\s]+/)
            .filter(Boolean)
            .slice(0, 3)
        : [],
      language: d.lang || null,
      director: d.director ? d.director.split(/[,，/、]/)[0].trim() || null : null,
      posterUrl: httpsOnly(d.pic),
      sourceName: `TVBox · ${d.siteName}`,
      credit: `资料来自 TVBox 站点「${d.siteName}」`,
      status: "DRAFT",
      metadataSource: "MANUAL",
    },
    select: { id: true },
  });
  return t.id;
}

export async function runAutoPublish(
  db: PrismaClient,
  configId: string,
  deps: AutoPublishDeps,
): Promise<AutoPublishStats> {
  const now = deps.now ?? Date.now;
  const config = await db.tvboxConfig.findUniqueOrThrow({
    where: { id: configId },
    include: { sites: { where: { enabled: true }, orderBy: { name: "asc" }, include: { config: true } } },
  });
  if (config.scope !== "GLOBAL") throw new TvboxError("私人配置不能自动发布到共享影视库", "CONFIG");
  if (!config.enabled) throw new TvboxError("配置已停用", "CONFIG");
  const prev = config.autoPublishStats as Partial<AutoPublishStats> | null;
  if (prev?.status === "running" && prev.startedAt && now() - Date.parse(prev.startedAt) < STALE_RUN_MS) {
    throw new TvboxError("已有自动发布任务在运行", "CONFIG");
  }

  const stats: AutoPublishStats = {
    status: "running",
    startedAt: new Date(now()).toISOString(),
    created: 0,
    linked: 0,
    skipped: 0,
    failed: 0,
    sites: [],
  };
  const save = (s: AutoPublishStats) =>
    db.tvboxConfig.update({ where: { id: configId }, data: { autoPublishStats: s as never } });
  await save(stats);

  const limit = Math.max(1, config.autoPublishLimit);
  const deadline = now() + (deps.budgetMs ?? 4 * 60_000);
  const stop = () => !!deps.signal?.aborted || now() > deadline || stats.created + stats.linked >= limit;

  try {
    for (const site of config.sites) {
      if (stop()) break;
      if (!supportOk(site.support, deps.settings) || site.hidden) continue;
      const entry: AutoPublishStats["sites"][number] = { name: site.name, ok: true, found: 0 };
      stats.sites.push(entry);
      try {
        const list = await candidates(site as SiteRow, deps, Math.max(limit * 3, 100));
        entry.found = list.length;
        const known = new Set(
          (
            await db.tvboxResource.findMany({
              where: { siteId: site.id, vodId: { in: list.map((i) => i.vodId) }, titleId: { not: null } },
              select: { vodId: true },
            })
          ).map((r) => r.vodId),
        );
        const client = clientFor(site as SiteRow, deps.settings, deps.guard);
        let barren = 0; // spider titles in a row with no resolvable line
        for (const item of list) {
          if (stop()) break;
          if (known.has(item.vodId)) continue;
          if (barren >= BARREN_LIMIT) {
            entry.ok = false;
            entry.error = `连续 ${BARREN_LIMIT} 部都没有可直接播放的线路（多半需要网页嗅探），本次已放弃该站点`;
            break;
          }
          try {
            let detail = await client.detail(item.vodId);
            // Spider play ids are opaque: keep only lines the spider can actually resolve to media / HLS.
            if (site.type === 3 && detail.lines.length)
              detail = await playableSpiderLines(site as SiteRow, detail, deps);
            if (site.type === 3 ? detail.lines.length === 0 : !hasPlayable(detail)) {
              stats.skipped++;
              barren++;
              continue;
            }
            barren = 0;
            const sug = await suggestMatches(db, deps.providers, detail, detail);
            let titleId: string;
            let created = false;
            if (sug.best?.kind === "catalog") {
              titleId = sug.best.id;
            } else if (sug.best?.kind === "metadata") {
              const provider = deps.providers.find((p) => p.id === (sug.best as { provider: string }).provider);
              if (!provider) throw new TvboxError("元数据提供方不可用", "UPSTREAM");
              const r = await importTitle(db, provider, sug.best.ref, { images: true, seasons: true });
              titleId = r.titleId;
              created = r.created;
            } else {
              titleId = await createFromSite(db, detail);
              created = true;
            }
            const out = await addToLibrary(db, { siteId: site.id, titleId, detail }, deps.settings);
            if (out.files === 0) {
              if (created) await db.title.delete({ where: { id: titleId } }); // nothing playable: leave no empty title
              stats.skipped++;
              continue;
            }
            if (created) {
              await db.title.update({ where: { id: titleId }, data: { status: "PUBLISHED", publishedAt: new Date() } });
              stats.created++;
            } else {
              stats.linked++;
            }
          } catch {
            stats.failed++;
          }
        }
      } catch (e) {
        entry.ok = false;
        entry.error = (e as Error).message.slice(0, 200);
      }
      await save(stats);
    }
    stats.status = "done";
    stats.message = deps.signal?.aborted
      ? "已取消"
      : now() > deadline
        ? "达到单次时间上限，下次继续"
        : stats.created + stats.linked >= limit
          ? "达到单次数量上限，下次继续"
          : undefined;
  } catch (e) {
    stats.status = "error";
    stats.message = (e as Error).message.slice(0, 300);
  }
  stats.finishedAt = new Date(now()).toISOString();
  await save(stats);
  return stats;
}
