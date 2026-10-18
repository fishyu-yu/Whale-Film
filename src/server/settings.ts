import "server-only";
import { db } from "@/lib/db";
import { decryptJson, encryptJson } from "./crypto";

// Operator settings stored in the database and edited in the admin console.
// Values are encrypted JSON; the token never reaches the browser.

export type TmdbSettings = {
  token?: string;
  language?: string;
  fallbackLanguages?: string[];
  commercialLicenseConfirmed?: boolean;
  /** Site path or https URL of the official TMDB logo shown on /credits. */
  attributionLogo?: string;
};

const TMDB_KEY = "tmdb";

export async function getTmdbSettings(): Promise<TmdbSettings> {
  const row = await db.appSetting.findUnique({ where: { key: TMDB_KEY } });
  if (!row) return {};
  try {
    return decryptJson<TmdbSettings>(row.value);
  } catch {
    return {};
  }
}

export async function saveTmdbSettings(settings: TmdbSettings) {
  const value = encryptJson(settings);
  await db.appSetting.upsert({
    where: { key: TMDB_KEY },
    create: { key: TMDB_KEY, value },
    update: { value },
  });
}
