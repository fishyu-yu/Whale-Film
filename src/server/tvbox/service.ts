import "server-only";
import { db } from "@/lib/db";
import { decryptJson, encryptJson } from "../crypto";
import { logger } from "@/lib/logger";
import { metadataProviders } from "../metadata/providers";
import { runAutoPublish, type AutoPublishStats } from "./auto-publish";
import { isAdmin } from "../session";
import { DEFAULT_SETTINGS, normaliseSettings, type TvboxSettings, type Viewer } from "./service-core";

// Operator settings for TVBox sources (admin console: /admin/tvbox). Stored like the other app settings.
const KEY = "tvbox";

export async function getTvboxSettings(): Promise<TvboxSettings> {
  const row = await db.appSetting.findUnique({ where: { key: KEY } });
  if (!row) return DEFAULT_SETTINGS;
  try {
    return normaliseSettings(decryptJson<Partial<TvboxSettings>>(row.value));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveTvboxSettings(settings: Partial<TvboxSettings>) {
  const value = encryptJson(normaliseSettings(settings));
  await db.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
}

export const viewerOf = (user: { id: string; role?: string | null }): Viewer => ({ id: user.id, admin: isAdmin(user) });

/** Runs one auto-publish crawl of a config with the current settings and metadata providers. */
export async function runAutoPublishNow(configId: string): Promise<AutoPublishStats> {
  const [settings, providers] = await Promise.all([getTvboxSettings(), metadataProviders()]);
  const stats = await runAutoPublish(db, configId, { settings, providers });
  logger.info(
    {
      configId,
      created: stats.created,
      linked: stats.linked,
      skipped: stats.skipped,
      failed: stats.failed,
      status: stats.status,
    },
    "tvbox auto-publish finished",
  );
  return stats;
}
