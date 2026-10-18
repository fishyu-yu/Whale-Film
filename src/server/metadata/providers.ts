import "server-only";
import { getBackupSettings, getTmdbSettings } from "../settings";
import { createOmdbProvider } from "./omdb";
import { openMoviesProvider } from "./open-movies";
import { mergeTmdbConfig, tmdbConfigFromEnv } from "./registry";
import { createTmdbProvider } from "./tmdb";
import { createTvmazeProvider } from "./tvmaze";
import { MetadataError, type MetadataProvider } from "./types";
import { createWikidataProvider } from "./wikidata";

// Metadata providers, in automatic-matching priority order: TMDB first, then the
// free backups, then the offline open-movies set. TMDB and the backup sources
// are configured in the admin console (stored encrypted in the database);
// TMDB environment variables are only a fallback for unset fields.

let cached: { key: string; list: MetadataProvider[] } | null = null;

export async function metadataProviders(): Promise<MetadataProvider[]> {
  const [stored, backup] = await Promise.all([getTmdbSettings(), getBackupSettings()]);
  const tmdb = mergeTmdbConfig(tmdbConfigFromEnv(), stored);
  const key = JSON.stringify([tmdb, backup]);
  if (cached?.key !== key) {
    cached = {
      key,
      list: [
        createTmdbProvider(tmdb),
        createTvmazeProvider({ enabled: backup.tvmazeEnabled ?? true }),
        createWikidataProvider({ enabled: backup.wikidataEnabled ?? true }),
        createOmdbProvider({ enabled: backup.omdbEnabled ?? true, apiKey: backup.omdbApiKey?.trim() || undefined }),
        openMoviesProvider,
      ],
    };
  }
  return cached.list;
}

export async function getMetadataProvider(id: string): Promise<MetadataProvider> {
  const p = (await metadataProviders()).find((x) => x.id === id);
  if (!p) throw new MetadataError(`Unknown metadata provider: ${id}`, "NOT_FOUND");
  return p;
}
