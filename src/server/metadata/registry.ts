import { openMoviesProvider } from "./open-movies";
import { createTmdbProvider, type TmdbConfig } from "./tmdb";
import { MetadataError, type MetadataProvider } from "./types";

// Metadata providers, configured from server-side environment variables.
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

let tmdb: MetadataProvider | null = null;

export function metadataProviders(): MetadataProvider[] {
  tmdb ??= createTmdbProvider(tmdbConfigFromEnv());
  return [tmdb, openMoviesProvider];
}

export function getMetadataProvider(id: string): MetadataProvider {
  const p = metadataProviders().find((x) => x.id === id);
  if (!p) throw new MetadataError(`Unknown metadata provider: ${id}`, "NOT_FOUND");
  return p;
}
