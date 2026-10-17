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
import { getProviderDefinition } from "@/server/providers/registry";
import { providerFor, validateSource } from "@/server/sources";
import { requireAdmin } from "@/server/session";
import { autoMatchSource, runSyncJob, uniqueSlug } from "@/server/sync-core";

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
  await db.title.update({ where: { id }, data: { ...parsed.data, metadataSource: "MANUAL" } });
  await audit(admin.id, "title.update", "Title", id, { name: parsed.data.name });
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
  await db.episode.update({ where: { id }, data: { name: optStr(fd, "name"), overview: optStr(fd, "overview") } });
  await audit(admin.id, "episode.update", "Episode", id);
  refresh();
  return { ok: true, message: "已保存" };
}

// Deleting an episode only nulls MediaFile.episodeId (onDelete: SetNull). The
// file would keep its titleId, so the title looks playable while no episode
// plays, and auto-match skips it. Unmap such files in the same transaction.
export async function deleteEpisode(id: string) {
  const admin = await requireAdmin();
  const [unmapped] = await db.$transaction([
    db.mediaFile.updateMany({ where: { episodeId: id }, data: { titleId: null, episodeId: null } }),
    db.episode.delete({ where: { id } }),
  ]);
  await audit(admin.id, "episode.delete", "Episode", id, { unmappedFiles: unmapped.count });
  refresh();
}

export async function deleteSeason(id: string) {
  const admin = await requireAdmin();
  const [unmapped] = await db.$transaction([
    db.mediaFile.updateMany({ where: { episode: { seasonId: id } }, data: { titleId: null, episodeId: null } }),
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
    data: { titleId, episodeId, priority: Number.isFinite(priority) ? priority : 0 },
  });
  await audit(admin.id, titleId ? "file.map" : "file.unmap", "MediaFile", fileId, { titleId, episodeId });
  refresh();
  return { ok: true, message: titleId ? "已关联" : "已取消关联" };
}

export async function autoMatch(sourceId: string) {
  const admin = await requireAdmin();
  const n = await autoMatchSource(db, sourceId);
  await audit(admin.id, "source.automatch", "MediaSource", sourceId, { matched: n });
  refresh();
}

// ---------------------------------------------------------------- sources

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
  const s = def.secretsSchema.safeParse(secrets);
  if (!s.success) return fail(`凭证无效：${s.error.issues[0].path.join(".")}`);

  const source = await db.mediaSource.create({
    data: {
      name,
      provider: def.id,
      config: c.data as object,
      secrets: Object.keys(secrets).length ? encryptJson(s.data) : null,
      rootPath: str(fd, "rootPath"),
      status: def.capabilities.supported ? "UNVERIFIED" : "UNSUPPORTED",
      statusMessage: def.capabilities.supported ? null : (def.capabilities.note ?? null),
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
    status: def.capabilities.supported ? "UNVERIFIED" : "UNSUPPORTED",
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
  const running = await db.syncJob.findFirst({ where: { sourceId, status: { in: ["QUEUED", "RUNNING"] } } });
  if (running) return;
  const job = await db.syncJob.create({ data: { sourceId, triggeredById: admin.id, autoMatch: autoMatchFiles } });
  await audit(admin.id, "source.sync", "MediaSource", sourceId, { jobId: job.id });

  // Lightweight in-process job: runs after the response is sent.
  after(async () => {
    try {
      await runSyncJob(db, job.id, providerFor(source));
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
  refresh();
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
