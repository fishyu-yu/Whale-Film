"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { audit } from "@/server/audit";
import { encryptJson } from "@/server/crypto";
import {
  confirmMatch,
  createDraftAndMatch,
  findMetadataCandidates,
  ignoreFiles,
  importAndMatch,
  reopenFiles,
} from "@/server/matching";
import {
  importTitle,
  linkTitle,
  MetadataConflictError,
  releaseOverride,
  runMetadataSyncJob,
  setProviderImages,
  syncTitle,
  unlinkTitle,
} from "@/server/metadata/import";
import { addOverrides, editedFields, TITLE_FIELDS, type TitleField } from "@/server/metadata/merge";
import { autoImportSource } from "@/server/metadata/auto";
import { getMetadataProvider } from "@/server/metadata/providers";
import { describeMetadataError, isUsable, parseRef } from "@/server/metadata/types";
import { probePlayback } from "@/server/playback-probe";
import { newDeviceId, QuarkClient } from "@/server/providers/quark-client";
import { getProviderDefinition } from "@/server/providers/registry";
import { providerFor, validateSource } from "@/server/sources";
import { requireAdmin } from "@/server/session";
import { getBackupSettings, getTmdbSettings, saveBackupSettings, saveTmdbSettings } from "@/server/settings";
import { autoMatchSource, failStaleJobs, runSyncJob, uniqueSlug } from "@/server/sync-core";

// Every action re-checks the admin role on the server and writes an audit
// entry. Form state is returned as { ok, message } for <ActionForm>.

export type ActionState = { ok: boolean; message?: string } | null;

const fail = (message: string): ActionState => ({ ok: false, message });
const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v.trim() : "";
};
const optStr = (fd: FormData, k: string) => str(fd, k) || null;

// ---------------------------------------------------------------- titles

// Artwork may be an https URL or a path under public/ (e.g. /media/x.jpg).
const imageRef = z
  .string()
  .max(2000)
  .refine(
    (v) => v.startsWith("https://") || (v.startsWith("/") && !v.startsWith("//")),
    "图片地址需为 https 链接或以 / 开头的站内路径",
  )
  .nullable();
const listOf = (fd: FormData, k: string) =>
  str(fd, k)
    .split(/[,，、]/)
    .map((v) => v.trim())
    .filter(Boolean);

const titleSchema = z.object({
  name: z.string().min(1, "请填写名称").max(200),
  originalName: z.string().max(200).nullable(),
  type: z.enum(["MOVIE", "SERIES"]),
  isAnime: z.boolean(),
  year: z.number().int().min(1880).max(2200).nullable(),
  runtimeMin: z.number().int().min(1).max(1000).nullable(),
  overview: z.string().max(5000).nullable(),
  genres: z.array(z.string().min(1).max(40)).max(20),
  countries: z.array(z.string().min(1).max(40)).max(20),
  language: z.string().max(40).nullable(),
  director: z.string().max(200).nullable(),
  posterUrl: imageRef,
  backdropUrl: imageRef,
  logoUrl: imageRef,
  sortOrder: z.number().int().min(0).max(1_000_000),
  featured: z.boolean(),
  sourceName: z.string().max(200).nullable(),
  sourceUrl: z
    .url({ protocol: /^https$/ })
    .max(2000)
    .nullable(),
  credit: z.string().max(1000).nullable(),
});

function readTitle(fd: FormData) {
  const num = (k: string) => (str(fd, k) ? Number(str(fd, k)) : null);
  return titleSchema.safeParse({
    name: str(fd, "name"),
    originalName: optStr(fd, "originalName"),
    type: str(fd, "type"),
    isAnime: fd.get("isAnime") === "on",
    year: num("year"),
    runtimeMin: num("runtimeMin"),
    overview: optStr(fd, "overview"),
    genres: listOf(fd, "genres"),
    countries: listOf(fd, "countries"),
    language: optStr(fd, "language"),
    director: optStr(fd, "director"),
    posterUrl: optStr(fd, "posterUrl"),
    backdropUrl: optStr(fd, "backdropUrl"),
    logoUrl: optStr(fd, "logoUrl"),
    sortOrder: num("sortOrder") ?? 0,
    featured: fd.get("featured") === "on",
    sourceName: optStr(fd, "sourceName"),
    sourceUrl: optStr(fd, "sourceUrl"),
    credit: optStr(fd, "credit"),
  });
}

export async function createTitle(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const parsed = readTitle(fd);
  if (!parsed.success) return fail(parsed.error.issues[0].message);
  const title = await db.title.create({
    data: {
      ...parsed.data,
      slug: await uniqueSlug(db, parsed.data.year ? `${parsed.data.name} ${parsed.data.year}` : parsed.data.name),
      metadataSource: "MANUAL",
    },
  });
  await audit(admin.id, "title.create", "Title", title.id, { name: title.name });
  redirect(`/admin/titles/${title.id}`);
}

export async function updateTitle(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const parsed = readTitle(fd);
  if (!parsed.success) return fail(parsed.error.issues[0].message);
  const current = await db.title.findUniqueOrThrow({ where: { id } });
  if (current.metadataProvider) {
    // Linked titles keep their provider link; edited fields become overrides
    // so later metadata syncs never undo the administrator's change.
    const edited = editedFields(current, parsed.data);
    await db.title.update({
      where: { id },
      data: { ...parsed.data, metadataOverrides: addOverrides(current.metadataOverrides, edited) },
    });
    await audit(admin.id, "title.update", "Title", id, { name: parsed.data.name, overrides: edited });
  } else {
    await db.title.update({ where: { id }, data: { ...parsed.data, metadataSource: "MANUAL" } });
    await audit(admin.id, "title.update", "Title", id, { name: parsed.data.name });
  }
  refresh();
  return { ok: true, message: "已保存" };
}

export async function setTitleStatus(id: string, status: "DRAFT" | "PUBLISHED" | "ARCHIVED") {
  const admin = await requireAdmin();
  const s = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).parse(status);
  const current = await db.title.findUniqueOrThrow({ where: { id }, select: { publishedAt: true } });
  await db.title.update({
    where: { id },
    data: { status: s, publishedAt: s === "PUBLISHED" ? (current.publishedAt ?? new Date()) : current.publishedAt },
  });
  await audit(
    admin.id,
    `title.${s === "PUBLISHED" ? "publish" : s === "ARCHIVED" ? "archive" : "unpublish"}`,
    "Title",
    id,
  );
  refresh();
}

export async function deleteTitle(id: string) {
  const admin = await requireAdmin();
  // Files stay in the index (mapping is set to null); send them back to review.
  await db.mediaFile.updateMany({ where: { titleId: id }, data: { matchStatus: "NEEDS_REVIEW", matchScore: null } });
  const t = await db.title.delete({ where: { id } });
  await audit(admin.id, "title.delete", "Title", id, { name: t.name });
  redirect("/admin/titles");
}

export async function addSeason(titleId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const number = Number(str(fd, "number"));
  if (!Number.isInteger(number) || number < 0 || number > 1000) return fail("季号无效");
  const exists = await db.season.findUnique({ where: { titleId_number: { titleId, number } } });
  if (exists) return fail(`第 ${number} 季已存在`);
  await db.season.create({ data: { titleId, number, name: optStr(fd, "name") } });
  await audit(admin.id, "season.create", "Title", titleId, { number });
  refresh();
  return { ok: true, message: "已添加" };
}

export async function addEpisode(seasonId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const number = Number(str(fd, "number"));
  if (!Number.isInteger(number) || number < 0 || number > 10000) return fail("集号无效");
  const exists = await db.episode.findUnique({ where: { seasonId_number: { seasonId, number } } });
  if (exists) return fail(`第 ${number} 集已存在`);
  await db.episode.create({ data: { seasonId, number, name: optStr(fd, "name"), overview: optStr(fd, "overview") } });
  await audit(admin.id, "episode.create", "Season", seasonId, { number });
  refresh();
  return { ok: true, message: "已添加" };
}

export async function updateEpisode(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const ep = await db.episode.findUniqueOrThrow({ where: { id } });
  const data = { name: optStr(fd, "name"), overview: optStr(fd, "overview") };
  // Edited episode fields are protected from metadata syncs.
  const edited = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (ep[k] ?? null) !== data[k]);
  await db.episode.update({
    where: { id },
    data: { ...data, metadataOverrides: addOverrides(ep.metadataOverrides, edited) },
  });
  await audit(admin.id, "episode.update", "Episode", id);
  refresh();
  return { ok: true, message: "已保存" };
}

// Deleting an episode only nulls MediaFile.episodeId (onDelete: SetNull). The
// file would keep its titleId, so the title looks playable while no episode
// plays, and auto-match skips it. Unmap such files in the same transaction
// and send them back to match review.
export async function deleteEpisode(id: string) {
  const admin = await requireAdmin();
  const [unmapped] = await db.$transaction([
    db.mediaFile.updateMany({
      where: { episodeId: id },
      data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW" },
    }),
    db.episode.delete({ where: { id } }),
  ]);
  await audit(admin.id, "episode.delete", "Episode", id, { unmappedFiles: unmapped.count });
  refresh();
}

export async function deleteSeason(id: string) {
  const admin = await requireAdmin();
  const [unmapped] = await db.$transaction([
    db.mediaFile.updateMany({
      where: { episode: { seasonId: id } },
      data: { titleId: null, episodeId: null, matchStatus: "NEEDS_REVIEW" },
    }),
    db.season.delete({ where: { id } }),
  ]);
  await audit(admin.id, "season.delete", "Season", id, { unmappedFiles: unmapped.count });
  refresh();
}

// ---------------------------------------------------------------- file mapping

export async function mapFile(fileId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const target = str(fd, "target"); // "", "title:<id>" or "episode:<id>"
  let titleId: string | null = null;
  let episodeId: string | null = null;
  if (target.startsWith("title:")) {
    const t = await db.title.findUnique({ where: { id: target.slice(6) }, select: { id: true, type: true } });
    if (!t || t.type !== "MOVIE") return fail("请选择电影，剧集请选择具体某一集");
    titleId = t.id;
  } else if (target.startsWith("episode:")) {
    const ep = await db.episode.findUnique({
      where: { id: target.slice(8) },
      select: { id: true, season: { select: { titleId: true } } },
    });
    if (!ep) return fail("剧集不存在");
    titleId = ep.season.titleId;
    episodeId = ep.id;
  } else if (target !== "") {
    return fail("无效的映射目标");
  }
  const priority = Number(str(fd, "priority") || 0);
  await db.mediaFile.update({
    where: { id: fileId },
    data: {
      titleId,
      episodeId,
      priority: Number.isFinite(priority) ? priority : 0,
      matchStatus: titleId ? "CONFIRMED" : "NEEDS_REVIEW",
    },
  });
  await audit(admin.id, titleId ? "file.map" : "file.unmap", "MediaFile", fileId, { titleId, episodeId });
  refresh();
  return { ok: true, message: titleId ? "已关联" : "已取消关联" };
}

export async function autoMatch(sourceId: string) {
  const admin = await requireAdmin();
  const n = (await autoMatchSource(db, sourceId)) + (await autoImportSource(sourceId).catch(() => 0));
  await audit(admin.id, "source.automatch", "MediaSource", sourceId, { matched: n });
  refresh();
}

// ---------------------------------------------------------------- sources

function sourceStatusFor(caps: { supported: boolean; authorizationRequired?: boolean }) {
  if (caps.supported) return "UNVERIFIED" as const;
  return caps.authorizationRequired ? ("AUTHORIZATION_REQUIRED" as const) : ("UNSUPPORTED" as const);
}

/** Minutes between scheduled syncs; empty or 0 = manual only. */
function readInterval(fd: FormData): number | null {
  const n = Number(str(fd, "syncIntervalMin"));
  return Number.isInteger(n) && n >= 5 && n <= 7 * 24 * 60 ? n : null;
}

function readSourceForm(providerId: string, fd: FormData) {
  const def = getProviderDefinition(providerId);
  const config: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const f of def.fields) {
    const v = str(fd, f.name);
    if (!v) continue;
    (f.secret ? secrets : config)[f.name] = v;
  }
  return { def, config, secrets };
}

export async function createSource(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const providerId = str(fd, "provider");
  const name = str(fd, "name");
  if (!name) return fail("请填写名称");
  let def;
  try {
    def = getProviderDefinition(providerId);
  } catch {
    return fail("未知的媒体提供方");
  }
  const { config, secrets } = readSourceForm(providerId, fd);
  const c = def.configSchema.safeParse(config);
  if (!c.success) return fail(`配置无效：${c.error.issues[0].path.join(".")} ${c.error.issues[0].message}`);
  // QR-code providers get their credentials after creation, by scanning.
  const deferSecrets = def.capabilities.authorization === "qrcode" && Object.keys(secrets).length === 0;
  const s = deferSecrets ? null : def.secretsSchema.safeParse(secrets);
  if (s && !s.success) return fail(`凭证无效：${s.error.issues[0].path.join(".")}`);

  const source = await db.mediaSource.create({
    data: {
      name,
      provider: def.id,
      config: c.data as object,
      secrets: s?.success && Object.keys(secrets).length ? encryptJson(s.data) : null,
      rootPath: str(fd, "rootPath"),
      status: sourceStatusFor(def.capabilities),
      statusMessage: def.capabilities.supported ? null : (def.capabilities.note ?? null),
      syncIntervalMin: readInterval(fd),
    },
  });
  await audit(admin.id, "source.create", "MediaSource", source.id, { name, provider: def.id });
  redirect(`/admin/sources/${source.id}`);
}

export async function updateSource(id: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id } });
  const { def, config, secrets } = readSourceForm(source.provider, fd);
  const c = def.configSchema.safeParse(config);
  if (!c.success) return fail(`配置无效：${c.error.issues[0].path.join(".")}`);
  const data: Record<string, unknown> = {
    name: str(fd, "name") || source.name,
    rootPath: str(fd, "rootPath"),
    enabled: fd.get("enabled") === "on",
    config: c.data as object,
    status: sourceStatusFor(def.capabilities),
    syncIntervalMin: readInterval(fd),
  };
  // Secrets are write-only: empty fields keep the stored value.
  if (Object.keys(secrets).length) {
    const s = def.secretsSchema.safeParse(secrets);
    if (!s.success) return fail("凭证不完整，请同时填写全部凭证字段");
    data.secrets = encryptJson(s.data);
  }
  await db.mediaSource.update({ where: { id }, data });
  await audit(admin.id, "source.update", "MediaSource", id, { secretsChanged: Object.keys(secrets).length > 0 });
  refresh();
  return { ok: true, message: "已保存" };
}

// ---- Quark QR-code login (unofficial; see src/server/providers/quark-client.ts)

export type QuarkLoginStart =
  { ok: true; qrData: string; queryToken: string; deviceId: string } | { ok: false; message: string };
export type QuarkLoginPoll = { state: "pending" } | { state: "done" } | { state: "error"; message: string };

export async function quarkBeginLogin(sourceId: string): Promise<QuarkLoginStart> {
  await requireAdmin();
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  if (source.provider !== "quark") return { ok: false, message: "该来源不是夸克网盘" };
  try {
    const deviceId = newDeviceId();
    const { qrData, queryToken } = await new QuarkClient({ deviceId }).beginLogin();
    return { ok: true, qrData, queryToken, deviceId };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

export async function quarkPollLogin(sourceId: string, queryToken: string, deviceId: string): Promise<QuarkLoginPoll> {
  const admin = await requireAdmin();
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  if (source.provider !== "quark") return { state: "error", message: "该来源不是夸克网盘" };
  try {
    const client = new QuarkClient({ deviceId });
    const code = await client.pollLogin(queryToken);
    if (!code) return { state: "pending" };
    const { refreshToken } = await client.exchangeCode(code);
    await db.mediaSource.update({
      where: { id: sourceId },
      data: { secrets: encryptJson({ deviceId, refreshToken }), enabled: true },
    });
    await audit(admin.id, "source.quark-login", "MediaSource", sourceId);
    await validateSource(sourceId);
    refresh();
    return { state: "done" };
  } catch (err) {
    return { state: "error", message: (err as Error).message };
  }
}

export async function testSource(id: string) {
  const admin = await requireAdmin();
  const s = await validateSource(id);
  await audit(admin.id, "source.validate", "MediaSource", id, { status: s.status });
  refresh();
}

export async function disconnectSource(id: string) {
  const admin = await requireAdmin();
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id } });
  try {
    await providerFor(source).disconnect();
  } catch (err) {
    logger.warn({ err, id }, "provider disconnect failed");
  }
  await db.mediaSource.update({
    where: { id },
    data: { secrets: null, enabled: false, status: "DISCONNECTED", statusMessage: "凭证已清除" },
  });
  await audit(admin.id, "source.disconnect", "MediaSource", id);
  refresh();
}

export async function deleteSource(id: string) {
  const admin = await requireAdmin();
  const s = await db.mediaSource.delete({ where: { id } });
  await audit(admin.id, "source.delete", "MediaSource", id, { name: s.name });
  redirect("/admin/sources");
}

export async function startSync(sourceId: string, autoMatchFiles = true) {
  const admin = await requireAdmin();
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  await failStaleJobs(db, sourceId);
  const running = await db.syncJob.findFirst({ where: { sourceId, status: { in: ["QUEUED", "RUNNING"] } } });
  if (running) return;
  const job = await db.syncJob.create({ data: { sourceId, triggeredById: admin.id, autoMatch: autoMatchFiles } });
  await audit(admin.id, "source.sync", "MediaSource", sourceId, { jobId: job.id });
  runJobAfterResponse(job.id, source);
  refresh();
}

/** Continues a failed or interrupted sync job from its stored cursor. */
export async function resumeSync(jobId: string) {
  const admin = await requireAdmin();
  const job = await db.syncJob.findUniqueOrThrow({ where: { id: jobId }, include: { source: true } });
  await failStaleJobs(db, job.sourceId);
  const fresh = await db.syncJob.findUniqueOrThrow({ where: { id: jobId } });
  if (fresh.status !== "FAILED") return;
  const running = await db.syncJob.findFirst({
    where: { sourceId: job.sourceId, status: { in: ["QUEUED", "RUNNING"] } },
  });
  if (running) return;
  await db.syncJob.update({ where: { id: jobId }, data: { status: "QUEUED" } });
  await audit(admin.id, "source.sync.resume", "MediaSource", job.sourceId, { jobId, cursor: fresh.cursor });
  runJobAfterResponse(jobId, job.source);
  refresh();
}

function runJobAfterResponse(jobId: string, source: Parameters<typeof providerFor>[0]) {
  const job = { id: jobId };
  // Lightweight in-process job: runs after the response is sent.
  after(async () => {
    try {
      await runSyncJob(db, job.id, providerFor(source), { autoImport: autoImportSource });
    } catch (err) {
      logger.error({ err, jobId: job.id }, "sync job failed");
      await db.syncJob
        .updateMany({
          where: { id: job.id, status: { in: ["QUEUED", "RUNNING"] } },
          data: { status: "FAILED", error: (err as Error).message, finishedAt: new Date() },
        })
        .catch(() => {});
    }
  });
}

// ---------------------------------------------------------------- users

export async function setUserRole(userId: string, role: "user" | "admin") {
  const admin = await requireAdmin();
  if (userId === admin.id) return;
  await auth.api.setRole({ body: { userId, role: z.enum(["user", "admin"]).parse(role) }, headers: await headers() });
  await audit(admin.id, "user.setRole", "User", userId, { role });
  refresh();
}

export async function setUserBanned(userId: string, banned: boolean) {
  const admin = await requireAdmin();
  if (userId === admin.id) return;
  const h = await headers();
  if (banned) await auth.api.banUser({ body: { userId, banReason: "管理员操作" }, headers: h });
  else await auth.api.unbanUser({ body: { userId }, headers: h });
  await audit(admin.id, banned ? "user.ban" : "user.unban", "User", userId);
  refresh();
}

// ---------------------------------------------------------------- metadata (TMDB / open movies)

const LANG = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** TMDB settings (stored encrypted in the database). An empty token keeps the saved one. */
export async function saveTmdbSettingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const current = await getTmdbSettings();
  const language = str(fd, "language") || "zh-CN";
  const fallbackLanguages = str(fd, "fallbackLanguages")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!LANG.test(language)) return fail("主语言格式应类似 zh-CN");
  if (fallbackLanguages.some((l) => l !== "original" && !LANG.test(l))) {
    return fail("备用语言用逗号分隔，格式如 en-US，或 original");
  }
  const attributionLogo = str(fd, "attributionLogo");
  if (
    attributionLogo &&
    !(attributionLogo.startsWith("https://") || (attributionLogo.startsWith("/") && !attributionLogo.startsWith("//")))
  ) {
    return fail("徽标需为 https 链接或以 / 开头的站内路径");
  }
  const newToken = str(fd, "token");
  const clearToken = fd.get("clearToken") === "on";
  await saveTmdbSettings({
    token: clearToken ? undefined : newToken || current.token,
    language,
    fallbackLanguages: fallbackLanguages.length ? fallbackLanguages : ["en-US", "original"],
    commercialLicenseConfirmed: fd.get("commercialLicenseConfirmed") === "on",
    attributionLogo: attributionLogo || undefined,
  });
  await audit(admin.id, "settings.tmdb", "AppSetting", "tmdb", {
    tokenChanged: clearToken || !!newToken,
    commercialLicenseConfirmed: fd.get("commercialLicenseConfirmed") === "on",
  });
  refresh();
  return { ok: true, message: "TMDB 设置已保存" };
}

/** Backup metadata sources (TVmaze, Wikidata, OMDb) and automatic matching. An empty OMDb key keeps the saved one. */
export async function saveBackupSettingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const current = await getBackupSettings();
  const newKey = str(fd, "omdbApiKey");
  const clearKey = fd.get("clearOmdbKey") === "on";
  const next = {
    tvmazeEnabled: fd.get("tvmazeEnabled") === "on",
    wikidataEnabled: fd.get("wikidataEnabled") === "on",
    omdbEnabled: fd.get("omdbEnabled") === "on",
    autoImport: fd.get("autoImport") === "on",
    omdbApiKey: clearKey ? undefined : newKey || current.omdbApiKey,
  };
  await saveBackupSettings(next);
  await audit(admin.id, "settings.metadata-backup", "AppSetting", "metadata-backup", {
    ...next,
    omdbApiKey: undefined,
    omdbKeyChanged: clearKey || !!newKey,
  });
  refresh();
  return { ok: true, message: "备用来源设置已保存" };
}

async function metadataProviderFor(id: string) {
  try {
    const p = await getMetadataProvider(id);
    const status = p.status();
    if (!isUsable(status)) return { error: status.message };
    return { provider: p };
  } catch {
    return { error: "未知的元数据提供方" };
  }
}

const ids = (fd: FormData) =>
  str(fd, "fileIds")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 500);

export async function importMetadata(
  providerId: string,
  refKey: string,
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const ref = parseRef(refKey);
  if (!ref) return fail("无效的元数据编号");
  const { provider, error } = await metadataProviderFor(providerId);
  if (!provider) return fail(error!);
  let result;
  try {
    result = await importTitle(db, provider, ref, {
      images: provider.providesImages && fd.get("images") === "on",
      seasons: fd.get("seasons") === "on",
    });
  } catch (err) {
    return fail(`导入失败：${describeMetadataError(err)}`);
  }
  await audit(admin.id, result.created ? "metadata.import" : "metadata.import.duplicate", "Title", result.titleId, {
    provider: providerId,
    ref: refKey,
  });
  redirect(`/admin/titles/${result.titleId}`);
}

export async function linkMetadata(
  providerId: string,
  refKey: string,
  _: ActionState,
  fd: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const ref = parseRef(refKey);
  const titleId = str(fd, "titleId");
  if (!ref || !titleId) return fail("请选择要关联的作品");
  const { provider, error } = await metadataProviderFor(providerId);
  if (!provider) return fail(error!);
  const apply = fd
    .getAll("apply")
    .filter((v): v is TitleField => typeof v === "string" && (TITLE_FIELDS as readonly string[]).includes(v));
  try {
    const r = await linkTitle(db, provider, ref, titleId, {
      apply,
      images: provider.providesImages && fd.get("images") === "on",
      seasons: fd.get("seasons") === "on",
    });
    await audit(admin.id, "metadata.link", "Title", titleId, { provider: providerId, ref: refKey, changed: r.changed });
  } catch (err) {
    if (err instanceof MetadataConflictError) return fail(err.message);
    return fail(`关联失败：${describeMetadataError(err)}`);
  }
  redirect(`/admin/titles/${titleId}`);
}

export async function syncTitleMetadata(titleId: string): Promise<ActionState> {
  const admin = await requireAdmin();
  const title = await db.title.findUniqueOrThrow({ where: { id: titleId }, select: { metadataProvider: true } });
  if (!title.metadataProvider) return fail("作品未关联元数据");
  const { provider, error } = await metadataProviderFor(title.metadataProvider);
  if (!provider) return fail(error!);
  try {
    const r = await syncTitle(db, provider, titleId);
    await audit(admin.id, "metadata.sync", "Title", titleId, { changed: r.changed, kept: r.skippedOverrides });
    refresh();
    const kept = r.skippedOverrides.length ? `，保留 ${r.skippedOverrides.length} 个手动修改` : "";
    const eps = r.episodes ? `，同步 ${r.episodes} 集` : "";
    return { ok: true, message: `已更新 ${r.changed.length} 个字段${kept}${eps}` };
  } catch (err) {
    refresh();
    return fail(`更新失败：${describeMetadataError(err)}`);
  }
}

/** Queues a background refresh of linked titles (all, or one status). */
export async function startMetadataBatch(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const providerId = str(fd, "provider") || "tmdb";
  const { provider, error } = await metadataProviderFor(providerId);
  if (!provider) return fail(error!);
  const status = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]).safeParse(str(fd, "status"));
  const running = await db.metadataSyncJob.findFirst({ where: { status: { in: ["QUEUED", "RUNNING"] } } });
  if (running) return fail("已有批量更新任务在运行");
  const titles = await db.title.findMany({
    where: { metadataProvider: providerId, ...(status.success ? { status: status.data } : {}) },
    select: { id: true },
    take: 5000,
  });
  if (titles.length === 0) return fail("没有关联该提供方的作品");
  const job = await db.metadataSyncJob.create({
    data: { provider: providerId, titleIds: titles.map((t) => t.id), total: titles.length, triggeredById: admin.id },
  });
  await audit(admin.id, "metadata.batch", "MetadataSyncJob", job.id, { provider: providerId, total: titles.length });
  after(async () => {
    try {
      await runMetadataSyncJob(db, job.id, provider);
    } catch (err) {
      logger.error({ err, jobId: job.id }, "metadata batch failed");
    }
  });
  refresh();
  return { ok: true, message: `已开始更新 ${titles.length} 部作品` };
}

export async function releaseTitleOverride(titleId: string, field: string) {
  const admin = await requireAdmin();
  if (!(TITLE_FIELDS as readonly string[]).includes(field)) return;
  await releaseOverride(db, titleId, field as TitleField);
  await audit(admin.id, "metadata.override.release", "Title", titleId, { field });
  refresh();
}

export async function setTitleProviderImages(titleId: string, enabled: boolean) {
  const admin = await requireAdmin();
  await setProviderImages(db, titleId, enabled);
  await audit(admin.id, enabled ? "metadata.images.enable" : "metadata.images.disable", "Title", titleId);
  refresh();
}

export async function unlinkMetadata(titleId: string) {
  const admin = await requireAdmin();
  await unlinkTitle(db, titleId);
  await audit(admin.id, "metadata.unlink", "Title", titleId);
  refresh();
}

export async function updateRights(titleId: string, _: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const status = z.enum(["UNSPECIFIED", "CLEARED", "RESTRICTED"]).safeParse(str(fd, "rightsStatus"));
  const date = str(fd, "rightsExpiresAt");
  const expires = date ? new Date(`${date}T23:59:59`) : null;
  if (!status.success || (expires && Number.isNaN(expires.getTime()))) return fail("播放权利设置无效");
  await db.title.update({ where: { id: titleId }, data: { rightsStatus: status.data, rightsExpiresAt: expires } });
  await audit(admin.id, "title.rights", "Title", titleId, {
    rightsStatus: status.data,
    rightsExpiresAt: expires?.toISOString() ?? null,
  });
  refresh();
  return { ok: true, message: "已保存" };
}

// ---------------------------------------------------------------- match review

export async function reviewConfirm(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const fileIds = ids(fd);
  const titleId = str(fd, "titleId");
  if (!fileIds.length || !titleId) return fail("请选择作品");
  try {
    const n = await confirmMatch(db, fileIds, titleId);
    await audit(admin.id, "match.confirm", "Title", titleId, { files: fileIds });
    refresh();
    return { ok: true, message: `已关联 ${n} 个文件` };
  } catch (err) {
    return fail((err as Error).message);
  }
}

export async function reviewImport(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const fileIds = ids(fd);
  const ref = parseRef(str(fd, "ref"));
  if (!fileIds.length || !ref) return fail("请选择元数据");
  const { provider, error } = await metadataProviderFor(str(fd, "provider"));
  if (!provider) return fail(error!);
  try {
    const r = await importAndMatch(db, provider, ref, fileIds, {
      images: provider.providesImages && fd.get("images") === "on",
    });
    await audit(admin.id, "match.import", "Title", r.titleId, {
      provider: provider.id,
      ref: str(fd, "ref"),
      files: fileIds,
    });
    refresh();
    return { ok: true, message: r.created ? "已导入资料并关联（草稿）" : "已关联到已导入的作品" };
  } catch (err) {
    return fail(err instanceof MetadataConflictError ? err.message : `导入失败：${describeMetadataError(err)}`);
  }
}

export async function reviewSearch(_: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const fileIds = ids(fd);
  const { provider, error } = await metadataProviderFor(str(fd, "provider"));
  if (!provider) return fail(error!);
  const year = Number(str(fd, "year"));
  try {
    const found = await findMetadataCandidates(db, provider, fileIds, {
      query: str(fd, "query") || undefined,
      year: Number.isInteger(year) && year > 1800 ? year : undefined,
    });
    refresh();
    return { ok: true, message: found.length ? `找到 ${found.length} 个候选` : "没有找到候选" };
  } catch (err) {
    return fail(`搜索失败：${describeMetadataError(err)}`);
  }
}

export async function reviewDraft(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const titleId = await createDraftAndMatch(db, ids(fd));
    await audit(admin.id, "match.draft", "Title", titleId, { files: ids(fd) });
    refresh();
    return { ok: true, message: "已新建草稿作品并关联" };
  } catch (err) {
    return fail((err as Error).message);
  }
}

export async function reviewIgnore(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const n = await ignoreFiles(db, ids(fd));
  await audit(admin.id, "match.ignore", "MediaFile", null, { files: ids(fd) });
  refresh();
  return { ok: true, message: `已忽略 ${n} 个文件` };
}

export async function reviewReopen(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  await reopenFiles(db, ids(fd));
  await audit(admin.id, "match.reopen", "MediaFile", null, { files: ids(fd) });
  refresh();
  return { ok: true, message: "已放回待审核" };
}

// ---------------------------------------------------------------- playback probe

export async function probeFile(fileId: string): Promise<ActionState> {
  const admin = await requireAdmin();
  const file = await db.mediaFile.findUniqueOrThrow({ where: { id: fileId }, include: { source: true } });
  let result: { ok: boolean; issues: string[] } & Record<string, unknown>;
  try {
    const provider = providerFor(file.source);
    const src = await provider.getPlaybackSource(file.fileKey, { ttlSec: 300 });
    await provider.disconnect();
    result = await probePlayback(src.url, {
      mimeType: file.mimeType ?? src.mimeType,
      path: file.path,
      origin: new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000").origin,
    });
  } catch (err) {
    result = {
      ok: false,
      checkedAt: new Date().toISOString(),
      host: null,
      issues: [`无法获取播放地址：${(err as Error).message}`],
    };
  }
  await db.mediaFile.update({ where: { id: fileId }, data: { probe: result as object, probedAt: new Date() } });
  await audit(admin.id, "file.probe", "MediaFile", fileId, { ok: result.ok });
  refresh();
  return result.ok ? { ok: true, message: "检测通过" } : { ok: false, message: result.issues[0] ?? "检测未通过" };
}
