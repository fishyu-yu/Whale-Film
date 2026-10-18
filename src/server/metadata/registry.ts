import type { TmdbConfig } from "./tmdb";

// TMDB configuration helpers. The live configuration comes from the admin
// console (src/server/settings.ts); environment variables are only a fallback.
// TMDB_BEARER_TOKEN must never use a NEXT_PUBLIC_ prefix.

export function tmdbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TmdbConfig {
  const list = (v: string | undefined, fallback: string[]) =>
    v
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : fallback;
  return {
    token: env.TMDB_BEARER_TOKEN?.trim() || undefined,
    language: env.TMDB_LANGUAGE?.trim() || "zh-CN",
    fallbackLanguages: list(env.TMDB_FALLBACK_LANGUAGES, ["en-US", "original"]),
    commercialLicenseConfirmed: env.TMDB_COMMERCIAL_LICENSE_CONFIRMED === "true",
    production: env.NODE_ENV === "production",
  };
}

/** Settings saved in the admin console win over the environment fallback. */
export function mergeTmdbConfig(
  base: TmdbConfig,
  stored: {
    token?: string;
    language?: string;
    fallbackLanguages?: string[];
    commercialLicenseConfirmed?: boolean;
  },
): TmdbConfig {
  return {
    ...base,
    token: stored.token?.trim() || base.token,
    language: stored.language?.trim() || base.language,
    fallbackLanguages: stored.fallbackLanguages?.length ? stored.fallbackLanguages : base.fallbackLanguages,
    commercialLicenseConfirmed: stored.commercialLicenseConfirmed ?? base.commercialLicenseConfirmed,
  };
}
