import { MetadataError } from "./types";

// Small JSON fetch helper shared by the backup metadata providers (TVmaze,
// Wikidata, OMDb). Maps HTTP failures to MetadataError and accepts an injected
// fetch so contract tests never touch the network. Framework-agnostic.

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const USER_AGENT = "Whale-Film/0.1 (self-hosted video site; metadata lookup)";

const MAX_RETRY_WAIT_MS = 6_000;

/** GET + JSON. Retries 429 / 5xx with a short, capped back-off before giving up. */
export async function getJson(
  doFetch: FetchLike | undefined,
  url: string,
  init: { headers?: Record<string, string>; sleep?: (ms: number) => Promise<void>; retries?: number } = {},
): Promise<unknown> {
  const sleep = init.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = init.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await (doFetch ?? ((u, i) => fetch(u, i)))(url, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...init.headers },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      if (attempt < retries) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      throw new MetadataError(`Metadata request failed: ${(err as Error).message}`, "UPSTREAM");
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(
        Math.min(Number.isFinite(after) && after > 0 ? after * 1000 : 1500 * (attempt + 1), MAX_RETRY_WAIT_MS),
      );
      continue;
    }
    if (res.status === 401 || res.status === 403)
      throw new MetadataError("Metadata service denied access", "AUTH", res.status);
    if (res.status === 404) throw new MetadataError("Not found", "NOT_FOUND", 404);
    if (res.status === 429) throw new MetadataError("Metadata service rate limit", "RATE_LIMITED", 429);
    if (!res.ok) throw new MetadataError(`Metadata service error ${res.status}`, "UPSTREAM", res.status);
    try {
      return await res.json();
    } catch {
      throw new MetadataError("Metadata service returned invalid JSON", "INVALID_RESPONSE");
    }
  }
}

export const asArray = <T = Record<string, unknown>>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
export const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
export const yearOf = (date: unknown): number | null => {
  const m = /^\+?(\d{4})/.exec(String(date ?? ""));
  return m ? Number(m[1]) : null;
};
/** Strips HTML tags/entities from provider summaries. */
export const plain = (html: unknown): string | null => {
  const s = str(html);
  if (!s) return null;
  return (
    s
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;|&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .trim() || null
  );
};
