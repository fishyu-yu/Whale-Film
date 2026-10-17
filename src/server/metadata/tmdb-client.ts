import type { z } from "zod";
import { MetadataError } from "./types";

// Minimal server-side client for the TMDB API v3 (https://developer.themoviedb.org/).
// No SDK: the endpoints used are few, and we need our own retry, error
// mapping and an injectable fetch for contract tests. The Bearer token is a
// server-only secret (TMDB_BEARER_TOKEN) and is never sent to the browser.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type TmdbClientOptions = {
  token: string;
  fetch?: FetchLike;
  baseUrl?: string;
  /** Retries for 429 and 5xx / network errors. */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
};

export type TmdbParams = Record<string, string | number | boolean | undefined | null>;

export type TmdbClient = {
  get<S extends z.ZodType>(path: string, params: TmdbParams, schema: S): Promise<z.infer<S>>;
};

const MAX_RETRY_AFTER_MS = 10_000;

export function createTmdbClient(opts: TmdbClientOptions): TmdbClient {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const base = (opts.baseUrl ?? "https://api.themoviedb.org/3").replace(/\/+$/, "");
  const maxRetries = opts.maxRetries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  return {
    async get(path, params, schema) {
      const url = new URL(`${base}${path}`);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
      }

      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await doFetch(url.toString(), {
            headers: { Authorization: `Bearer ${opts.token}`, Accept: "application/json" },
            cache: "no-store",
          });
        } catch (err) {
          if (attempt < maxRetries) {
            await sleep(500 * 2 ** attempt);
            continue;
          }
          throw new MetadataError(`TMDB request failed: ${(err as Error).message}`, "UPSTREAM");
        }

        if (res.ok) {
          const parsed = schema.safeParse(await res.json().catch(() => null));
          if (!parsed.success) throw new MetadataError(`Unexpected TMDB response for ${path}`, "INVALID_RESPONSE");
          return parsed.data;
        }
        if (res.status === 401) throw new MetadataError("TMDB rejected the token", "AUTH", 401);
        if (res.status === 404) throw new MetadataError(`TMDB resource not found: ${path}`, "NOT_FOUND", 404);
        if (res.status === 429) {
          if (attempt < maxRetries) {
            const retryAfter = Number(res.headers.get("retry-after"));
            await sleep(
              Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS) : 1000,
            );
            continue;
          }
          throw new MetadataError("TMDB rate limit exceeded", "RATE_LIMITED", 429);
        }
        if (res.status >= 500 && attempt < maxRetries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new MetadataError(`TMDB returned HTTP ${res.status}`, "UPSTREAM", res.status);
      }
    },
  };
}
