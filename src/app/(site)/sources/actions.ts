"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { MAX_CONFIG_BYTES } from "@/server/tvbox/config";
import { fetchConfigText, importConfig, refreshConfig, requireManagedConfig } from "@/server/tvbox/service-core";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import { requireUser } from "@/server/session";

// Private TVBox configs: owned by one user, visible to nobody else (administrators included).
// Every action re-checks ownership and that the operator allows private configs.

const back = (kind: "notice" | "error", msg: string): never => redirect(`/sources?${kind}=${encodeURIComponent(msg)}`);
const field = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string).trim() : "");

export async function addPrivateConfig(fd: FormData) {
  const user = await requireUser("/sources");
  const settings = await getTvboxSettings();
  if (!settings.allowPrivateConfigs && !viewerOf(user).admin) return back("error", "管理员未开放私人影视源。");
  const name = field(fd, "name") || "我的影视源";
  let text = field(fd, "text");
  const url = field(fd, "url");
  // redirect() throws, so it must stay outside the try block.
  const error = await (async () => {
    try {
      if (url) text = (await fetchConfigText(url)).text;
      if (!text) return "请填写配置地址或粘贴配置内容。";
      if (text.length > MAX_CONFIG_BYTES) return "配置过大。";
      await importConfig(db, { name, scope: "PRIVATE", ownerId: user.id, sourceUrl: url || null, text });
      return null;
    } catch (e) {
      return `导入失败：${(e as Error).message}`;
    }
  })();
  return error ? back("error", error) : back("notice", "已添加私人影视源（仅你自己可见）。");
}

async function owned(id: string) {
  const user = await requireUser("/sources");
  const settings = await getTvboxSettings();
  const config = await requireManagedConfig(db, viewerOf(user), id, settings);
  if (config.scope !== "PRIVATE") throw new Error("not private");
  return config;
}

async function attempt(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    return null;
  } catch (e) {
    return `${label}失败：${(e as Error).message}`;
  }
}

export async function refreshPrivateConfig(id: string) {
  const error = await attempt("刷新", async () => {
    await owned(id);
    await refreshConfig(db, id);
  });
  return error ? back("error", error) : back("notice", "已刷新。");
}

export async function deletePrivateConfig(id: string) {
  const error = await attempt("删除", async () => {
    await owned(id);
    await db.tvboxConfig.delete({ where: { id } });
  });
  return error ? back("error", error) : back("notice", "已删除。");
}
