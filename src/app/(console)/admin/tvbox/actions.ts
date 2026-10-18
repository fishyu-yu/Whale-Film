/* eslint-disable @typescript-eslint/no-unused-vars -- trailing (state, formData) params are required by <ActionForm> when an action is bound to ids */
"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { after } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { importTitle } from "@/server/metadata/import";
import { getMetadataProvider } from "@/server/metadata/providers";
import { parseRef } from "@/server/metadata/types";
import { requireAdmin } from "@/server/session";
import { MAX_CONFIG_BYTES } from "@/server/tvbox/config";
import {
  AccessError,
  addToLibrary,
  clientFor,
  fetchConfigText,
  importConfig,
  previewConfig,
  refreshConfig,
  requireManagedConfig,
  rollbackConfig,
  setResourceOffline,
  supportOk,
  testSite,
  type SiteCheck,
} from "@/server/tvbox/service-core";
import { getTvboxSettings, runAutoPublishNow, saveTvboxSettings, viewerOf } from "@/server/tvbox/service";
import { logger } from "@/lib/logger";
import { TvboxError } from "@/server/tvbox/types";
import type { ActionState } from "../actions";

const ok = (message: string): ActionState => ({ ok: true, message });
const fail = (message: string): ActionState => ({ ok: false, message });
const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string).trim() : "");

function describe(err: unknown): string {
  if (err instanceof TvboxError || err instanceof AccessError) return err.message;
  if (err instanceof Error && "code" in err && (err as { code?: string }).code === "P2025") return "记录不存在";
  return err instanceof Error ? err.message : "操作失败";
}

/** Resolves the config text from the form: pasted text, an uploaded file, or a URL. */
async function readConfigInput(fd: FormData): Promise<{ text: string; url: string | null } | string> {
  const mode = str(fd, "mode");
  if (mode === "url") {
    const url = str(fd, "url");
    if (!url) return "请填写配置地址";
    try {
      const r = await fetchConfigText(url);
      return { text: r.text, url };
    } catch (e) {
      return `读取配置失败：${describe(e)}`;
    }
  }
  if (mode === "file") {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) return "请选择配置文件";
    if (file.size > MAX_CONFIG_BYTES) return "配置文件过大（上限 5 MB）";
    return { text: await file.text(), url: null };
  }
  const text = str(fd, "text");
  return text ? { text, url: null } : "请粘贴配置内容";
}

export async function importConfigAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const input = await readConfigInput(fd);
  if (typeof input === "string") return fail(input);
  const name = str(fd, "name") || "TVBox 配置";
  let configId: string;
  try {
    if (fd.get("previewOnly") === "on") {
      const p = previewConfig(input.text, input.url ?? undefined);
      const w = p.config.warnings.length ? `；提示：${p.config.warnings.slice(0, 2).join("、")}` : "";
      return ok(
        `预览：共 ${p.counts.total} 个站点（可用 ${p.counts.supported}，Spider ${p.counts.spider}，不支持 ${p.counts.unsupported}），${p.config.parses.length} 个解析器${w}。尚未保存。`,
      );
    }
    const result = await importConfig(db, { name, scope: "GLOBAL", sourceUrl: input.url, text: input.text });
    await audit(admin.id, "tvbox.config.import", "TvboxConfig", result.configId, { name, sites: result.sites });
    configId = result.configId;
  } catch (e) {
    return fail(describe(e));
  }
  redirect(`/admin/tvbox/${configId}`);
}

async function guardConfig(id: string) {
  const admin = await requireAdmin();
  const settings = await getTvboxSettings();
  const config = await requireManagedConfig(db, viewerOf(admin), id, settings);
  return { admin, config, settings };
}

export async function refreshConfigAction(id: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const { admin } = await guardConfig(id);
    const r = await refreshConfig(db, id);
    await audit(admin.id, "tvbox.config.refresh", "TvboxConfig", id, { version: r.version, unchanged: r.unchanged });
    refresh();
    return ok(r.unchanged ? "配置没有变化" : `已更新到版本 ${r.version}（${r.sites} 个站点）`);
  } catch (e) {
    refresh();
    return fail(`刷新失败，继续使用上一个成功版本：${describe(e)}`);
  }
}

export async function rollbackConfigAction(
  id: string,
  version: number,
  _s?: ActionState,
  _f?: FormData,
): Promise<ActionState> {
  try {
    const { admin } = await guardConfig(id);
    const r = await rollbackConfig(db, id, version);
    await audit(admin.id, "tvbox.config.rollback", "TvboxConfig", id, { from: version, to: r.version });
    refresh();
    return ok(`已回滚：版本 ${version} 的内容现为版本 ${r.version}`);
  } catch (e) {
    return fail(describe(e));
  }
}

export async function updateConfigAction(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { admin } = await guardConfig(id);
    const name = str(fd, "name");
    if (!name) return fail("请填写名称");
    const raw = str(fd, "refreshIntervalMin");
    const interval = raw ? Number(raw) : null;
    if (interval != null && (!Number.isInteger(interval) || interval < 5 || interval > 10_080))
      return fail("刷新间隔需在 5–10080 分钟之间");
    await db.tvboxConfig.update({ where: { id }, data: { name, refreshIntervalMin: interval } });
    await audit(admin.id, "tvbox.config.update", "TvboxConfig", id, { name });
    refresh();
    return ok("已保存");
  } catch (e) {
    return fail(describe(e));
  }
}

export async function toggleConfigAction(id: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const { admin, config } = await guardConfig(id);
    await db.tvboxConfig.update({ where: { id }, data: { enabled: !config.enabled } });
    await audit(admin.id, config.enabled ? "tvbox.config.disable" : "tvbox.config.enable", "TvboxConfig", id);
    refresh();
    return ok(config.enabled ? "已停用该配置" : "已启用该配置");
  } catch (e) {
    return fail(describe(e));
  }
}

export async function deleteConfigAction(id: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const { admin, config } = await guardConfig(id);
    // Library files that came from this config's sites stop playing; watch history and favourites stay on their titles.
    const sites = await db.tvboxSite.findMany({ where: { configId: id }, select: { mediaSourceId: true } });
    const sourceIds = sites.map((s) => s.mediaSourceId).filter((x): x is string => !!x);
    await db.mediaFile.updateMany({ where: { sourceId: { in: sourceIds } }, data: { missing: true } });
    await db.mediaSource.updateMany({ where: { id: { in: sourceIds } }, data: { enabled: false } });
    await db.tvboxConfig.delete({ where: { id } });
    await audit(admin.id, "tvbox.config.delete", "TvboxConfig", id, { name: config.name });
  } catch (e) {
    return fail(describe(e));
  }
  redirect("/admin/tvbox");
}

export async function toggleSiteAction(siteId: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const admin = await requireAdmin();
    const site = await db.tvboxSite.findUniqueOrThrow({ where: { id: siteId }, include: { config: true } });
    await requireManagedConfig(db, viewerOf(admin), site.configId, await getTvboxSettings());
    if (!site.enabled && !supportOk(site.support, await getTvboxSettings()))
      return fail("该站点类型暂不支持，无法启用");
    await db.tvboxSite.update({ where: { id: siteId }, data: { enabled: !site.enabled } });
    if (site.mediaSourceId)
      await db.mediaSource.update({ where: { id: site.mediaSourceId }, data: { enabled: !site.enabled } });
    await audit(admin.id, site.enabled ? "tvbox.site.disable" : "tvbox.site.enable", "TvboxSite", siteId, {
      key: site.key,
    });
    refresh();
    return ok(site.enabled ? "已禁用站点" : "已启用站点");
  } catch (e) {
    return fail(describe(e));
  }
}

export async function testSiteAction(
  siteId: string,
  check: SiteCheck,
  _s?: ActionState,
  _f?: FormData,
): Promise<ActionState> {
  try {
    const admin = await requireAdmin();
    const site = await db.tvboxSite.findUniqueOrThrow({ where: { id: siteId } });
    const settings = await getTvboxSettings();
    await requireManagedConfig(db, viewerOf(admin), site.configId, settings);
    const r = await testSite(db, siteId, check, settings);
    refresh();
    return r.ok ? ok(`${r.message}（${r.ms} ms）`) : fail(`${r.message}（${r.ms} ms）`);
  } catch (e) {
    return fail(describe(e));
  }
}

export async function saveSettingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const n = (k: string) => (str(fd, k) ? Number(str(fd, k)) : undefined);
  const spiderHostUrl = str(fd, "spiderHostUrl");
  if (spiderHostUrl && !/^https?:\/\//.test(spiderHostUrl)) return fail("Spider 宿主地址必须是 http(s) 地址");
  await saveTvboxSettings({
    requestTimeoutMs: (n("requestTimeoutSec") ?? 15) * 1000,
    searchTimeoutMs: (n("searchTimeoutSec") ?? 10) * 1000,
    maxConcurrency: n("maxConcurrency"),
    cacheTtlSec: n("cacheTtlSec"),
    allowPrivateConfigs: fd.get("allowPrivateConfigs") === "on",
    autoRefreshMin: n("autoRefreshMin") ?? null,
    spiderHostUrl,
  });
  await audit(admin.id, "tvbox.settings.update", "AppSetting", "tvbox");
  refresh();
  return ok("设置已保存");
}

/**
 * Maps a site's title to a Whale-Film Title (existing, or imported as a DRAFT from a metadata provider) and
 * publishes its playable lines. The detail is re-fetched from the site here: the browser never supplies play ids.
 */
export async function linkResourceAction(
  siteId: string,
  vodId: string,
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  try {
    const admin = await requireAdmin();
    const settings = await getTvboxSettings();
    const site = await db.tvboxSite.findUniqueOrThrow({ where: { id: siteId }, include: { config: true } });
    await requireManagedConfig(db, viewerOf(admin), site.configId, settings);

    const choice = str(fd, "target");
    let titleId: string | null = null;
    if (choice.startsWith("title:")) {
      titleId = choice.slice(6);
    } else if (choice.startsWith("meta:")) {
      const [providerId, refKey] = choice.slice(5).split("|");
      const ref = refKey ? parseRef(refKey) : null;
      if (!providerId || !ref) return fail("元数据选择无效");
      const provider = await getMetadataProvider(providerId);
      titleId = (await importTitle(db, provider, ref, { images: true, seasons: true })).titleId;
    } else if (choice === "new") {
      return fail("请先选择一个匹配项，或在“影视作品”中新建作品后再关联");
    }
    if (!titleId) return fail("请选择要关联的作品");

    const detail = await clientFor(site as never, settings).detail(vodId);
    const out = await addToLibrary(db, { siteId, titleId, detail }, settings);
    await audit(admin.id, "tvbox.resource.link", "TvboxResource", out.resourceId, {
      titleId,
      files: out.files,
      skipped: out.skipped,
    });
    refresh();
    return ok(
      `已关联：${out.files} 个播放源已加入影视库${out.skipped ? `，${out.skipped} 个不可播放条目已跳过` : ""}。作品为草稿时请到“影视作品”发布。`,
    );
  } catch (e) {
    return fail(describe(e));
  }
}

export async function setOfflineAction(
  resourceId: string,
  offline: boolean,
  _s?: ActionState,
  _f?: FormData,
): Promise<ActionState> {
  try {
    const admin = await requireAdmin();
    const res = await db.tvboxResource.findUniqueOrThrow({ where: { id: resourceId }, include: { site: true } });
    await requireManagedConfig(db, viewerOf(admin), res.site.configId, await getTvboxSettings());
    await setResourceOffline(db, resourceId, offline);
    await audit(admin.id, offline ? "tvbox.resource.offline" : "tvbox.resource.online", "TvboxResource", resourceId);
    refresh();
    return ok(offline ? "资源已下架" : "资源已重新上架");
  } catch (e) {
    return fail(describe(e));
  }
}

export async function toggleLineAction(lineId: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const admin = await requireAdmin();
    const line = await db.tvboxLine.findUniqueOrThrow({
      where: { id: lineId },
      include: { resource: { include: { site: true } }, episodes: true },
    });
    await requireManagedConfig(db, viewerOf(admin), line.resource.site.configId, await getTvboxSettings());
    const enabled = !line.enabled;
    await db.tvboxLine.update({ where: { id: lineId }, data: { enabled } });
    const ids = line.episodes.map((e) => e.mediaFileId).filter((x): x is string => !!x);
    await db.mediaFile.updateMany({ where: { id: { in: ids } }, data: { missing: !enabled } });
    await audit(admin.id, enabled ? "tvbox.line.enable" : "tvbox.line.disable", "TvboxLine", lineId);
    refresh();
    return ok(enabled ? "线路已启用" : "线路已停用");
  } catch (e) {
    return fail(describe(e));
  }
}

/** Turns automatic publishing on/off for a GLOBAL config and sets the per-run title limit. */
export async function setAutoPublishAction(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const { admin, config } = await guardConfig(id);
    if (config.scope !== "GLOBAL") return fail("只有全局配置可以自动发布");
    const enabled = fd.get("autoPublish") === "on";
    const limit = Number(str(fd, "autoPublishLimit") || 60);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return fail("单次上限需在 1–500 之间");
    await db.tvboxConfig.update({ where: { id }, data: { autoPublish: enabled, autoPublishLimit: limit } });
    await audit(admin.id, enabled ? "tvbox.autopublish.enable" : "tvbox.autopublish.disable", "TvboxConfig", id, {
      limit,
    });
    refresh();
    return ok(enabled ? `已开启自动发布（每次最多 ${limit} 部新作品）` : "已关闭自动发布");
  } catch (e) {
    return fail(describe(e));
  }
}

/** Starts a crawl-and-publish run in the background; progress and results show on the config page. */
export async function runAutoPublishAction(id: string, _s?: ActionState, _f?: FormData): Promise<ActionState> {
  try {
    const { admin, config } = await guardConfig(id);
    if (config.scope !== "GLOBAL") return fail("只有全局配置可以自动发布");
    const prev = config.autoPublishStats as { status?: string; startedAt?: string } | null;
    if (prev?.status === "running" && prev.startedAt && Date.now() - Date.parse(prev.startedAt) < 15 * 60_000) {
      return fail("已有任务在运行，请稍后查看结果");
    }
    await audit(admin.id, "tvbox.autopublish.run", "TvboxConfig", id);
    after(async () => {
      await runAutoPublishNow(id).catch((err) => logger.warn({ err, configId: id }, "tvbox auto-publish failed"));
    });
    return ok("已开始抓取并发布，稍后刷新页面查看结果");
  } catch (e) {
    return fail(describe(e));
  }
}
