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

// Backup metadata providers and automatic matching (stored under "metadata-backup").
export type BackupSettings = {
  tvmazeEnabled?: boolean;
  wikidataEnabled?: boolean;
  omdbEnabled?: boolean;
  omdbApiKey?: string;
  /** Import unmatched files from online metadata automatically (as DRAFT titles). Default on. */
  autoImport?: boolean;
};

const BACKUP_KEY = "metadata-backup";

export async function getBackupSettings(): Promise<BackupSettings> {
  const row = await db.appSetting.findUnique({ where: { key: BACKUP_KEY } });
  if (!row) return {};
  try {
    return decryptJson<BackupSettings>(row.value);
  } catch {
    return {};
  }
}

export async function saveBackupSettings(settings: BackupSettings) {
  const value = encryptJson(settings);
  await db.appSetting.upsert({
    where: { key: BACKUP_KEY },
    create: { key: BACKUP_KEY, value },
    update: { value },
  });
}
