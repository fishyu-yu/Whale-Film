import "server-only";
import { getTmdbSettings } from "../settings";
import { openMoviesProvider } from "./open-movies";
import { mergeTmdbConfig, tmdbConfigFromEnv } from "./registry";
import { createTmdbProvider } from "./tmdb";
import { MetadataError, type MetadataProvider } from "./types";

// Metadata providers. TMDB is configured in the admin console (stored encrypted
// in the database); environment variables are only a fallback for unset fields.

let cached: { key: string; provider: MetadataProvider } | null = null;

export async function metadataProviders(): Promise<MetadataProvider[]> {
  const config = mergeTmdbConfig(tmdbConfigFromEnv(), await getTmdbSettings());
  const key = JSON.stringify(config);
  if (cached?.key !== key) cached = { key, provider: createTmdbProvider(config) };
  return [cached.provider, openMoviesProvider];
}

export async function getMetadataProvider(id: string): Promise<MetadataProvider> {
  const p = (await metadataProviders()).find((x) => x.id === id);
  if (!p) throw new MetadataError(`Unknown metadata provider: ${id}`, "NOT_FOUND");
  return p;
}
