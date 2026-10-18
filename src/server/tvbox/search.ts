// Aggregated multi-site search (the role of FlyTV's SearchStream.java, with a bounded pool).
// Bounded concurrency, per-site timeout, partial failure, cancellation, incremental results, dedupe, cache.
import type { VodItem } from "./types";

export type SiteSearchOutcome = {
  siteKey: string;
  siteName: string;
  ok: boolean;
  items: VodItem[];
  error?: string;
  ms: number;
};

export type SearchTarget = {
  key: string;
  name: string;
  /** Runs the actual site search; must honour `signal`. */
  run(signal: AbortSignal): Promise<VodItem[]>;
};

export type AggregateOptions = {
  concurrency?: number;
  perSiteTimeoutMs?: number;
  signal?: AbortSignal;
  /** Called as each site finishes (incremental display). */
  onSite?: (outcome: SiteSearchOutcome, merged: VodItem[]) => void;
};

export type AggregateResult = { items: VodItem[]; sites: SiteSearchOutcome[]; cancelled: boolean };

/** Normalised key for "same title": name without spaces/punctuation, plus year when present. */
export function dedupeKey(item: Pick<VodItem, "name" | "year">): string {
  const name = item.name
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .replace(/第?[0-9一二三四五六七八九十]+季$/u, "");
  return `${name}|${item.year || ""}`;
}

export function mergeDedupe(lists: VodItem[][]): VodItem[] {
  const seen = new Set<string>();
  const out: VodItem[] = [];
  for (const list of lists) {
    for (const it of list) {
      // Same site + id is always the same record; across sites the normalised name+year decides.
      const k = `${dedupeKey(it)}`;
      const own = `${it.siteKey}:${it.vodId}`;
      if (seen.has(k) || seen.has(own)) continue;
      seen.add(k);
      seen.add(own);
      out.push(it);
    }
  }
  return out;
}

export async function aggregateSearch(targets: SearchTarget[], opts: AggregateOptions = {}): Promise<AggregateResult> {
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const timeout = opts.perSiteTimeoutMs ?? 10_000;
  const outcomes: SiteSearchOutcome[] = new Array(targets.length);
  let next = 0;

  const merged = () => mergeDedupe(outcomes.filter(Boolean).map((o) => o.items));

  async function worker() {
    for (;;) {
      if (opts.signal?.aborted) return;
      const i = next++;
      if (i >= targets.length) return;
      const t = targets[i];
      const started = Date.now();
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => ctl.abort(), timeout);
      let outcome: SiteSearchOutcome;
      try {
        const items = await Promise.race([
          t.run(ctl.signal),
          new Promise<never>((_, rej) =>
            ctl.signal.addEventListener("abort", () => rej(new Error(opts.signal?.aborted ? "已取消" : "站点超时")), {
              once: true,
            }),
          ),
        ]);
        outcome = { siteKey: t.key, siteName: t.name, ok: true, items, ms: Date.now() - started };
      } catch (e) {
        outcome = {
          siteKey: t.key,
          siteName: t.name,
          ok: false,
          items: [],
          error: (e as Error).message,
          ms: Date.now() - started,
        };
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      }
      if (opts.signal?.aborted) return;
      outcomes[i] = outcome;
      opts.onSite?.(outcome, merged());
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return { items: merged(), sites: outcomes.filter(Boolean), cancelled: !!opts.signal?.aborted };
}

/** Tiny TTL cache with a size cap (search results, category lists). */
export class TtlCache<V> {
  private map = new Map<string, { at: number; value: V }>();
  constructor(
    private ttlMs: number,
    private max = 200,
  ) {}
  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key: string, value: V) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value as string);
    this.map.set(key, { at: Date.now(), value });
  }
}
