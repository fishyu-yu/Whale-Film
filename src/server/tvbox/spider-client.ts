// Gateway to an external, isolated Spider host (TVBox type 3 / JAR sites).
//
// Whale-Film never loads a JAR itself. An operator-run Java host (the FlyTV "jar-host" design,
// MIT, https://github.com/LanLanff/FlyTV @ 807a915, host/Host.java) exposes two calls over HTTP:
//   POST /load  {siteKey, jar, api, ext}                 -> {"ok":...} once the spider class is initialised
//   POST /call  {siteKey, method, ...params}             -> the spider's JSON string result
// This module is the only code that talks to it. It bounds concurrency, enforces per-call timeouts and
// opens a circuit breaker after repeated failures, so a hung or crashing spider cannot take the site down.
// Host deployment and isolation requirements: docs/internal/tvbox-architecture.md.
import { createSiteClientFromNormalised, normaliseBody, mapNetError } from "./site-client";
import { guardedText, assertSafeUrl, type GuardOptions } from "./net-guard";
import { TvboxError, type TvboxSiteDef, type VodDetail } from "./types";
import type { SiteClient } from "./site-client";

export type SpiderPlayerResult = { url: string; headers?: Record<string, string>; parse: number; message?: string };

export type SpiderHostOptions = {
  hostUrl: string;
  /** Simultaneous calls into the host. */
  maxConcurrency?: number;
  loadTimeoutMs?: number;
  callTimeoutMs?: number;
  /** Consecutive failures before the breaker opens. */
  failureThreshold?: number;
  /** How long the breaker stays open (calls fail fast) before one probe is allowed. */
  cooldownMs?: number;
  guard?: GuardOptions;
  now?: () => number;
};

export class SpiderHost {
  private readonly loaded = new Set<string>();
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  private failures = 0;
  private openUntil = 0;
  private readonly o: Required<Omit<SpiderHostOptions, "guard">> & { guard: GuardOptions };

  constructor(options: SpiderHostOptions) {
    const url = assertSafeUrl(options.hostUrl, { allowPrivate: true });
    this.o = {
      hostUrl: url.toString().replace(/\/$/, ""),
      maxConcurrency: options.maxConcurrency ?? 4,
      loadTimeoutMs: options.loadTimeoutMs ?? 60_000,
      callTimeoutMs: options.callTimeoutMs ?? 30_000,
      failureThreshold: options.failureThreshold ?? 5,
      cooldownMs: options.cooldownMs ?? 30_000,
      guard: options.guard ?? {},
      now: options.now ?? Date.now,
    };
  }

  /** The host is operator-configured and normally on an internal network, hence allowPrivate for this URL only. */
  private post(path: string, body: unknown, timeoutMs: number) {
    return guardedText(`${this.o.hostUrl}${path}`, {
      ...this.o.guard,
      allowPrivate: true,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs,
      maxBytes: 5 * 1024 * 1024,
    });
  }

  private async slot<T>(fn: () => Promise<T>, opts: { resets: boolean }): Promise<T> {
    if (this.o.now() < this.openUntil) throw new TvboxError("Spider 宿主暂时不可用，请稍后再试", "SPIDER");
    if (this.active >= this.o.maxConcurrency) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try {
      const out = await fn();
      // Only a real answer closes the breaker: a successful /load right after a crash proves nothing.
      if (opts.resets) this.failures = 0;
      return out;
    } catch (e) {
      // Only host-level trouble opens the breaker; a spider answering "not found" does not.
      if (e instanceof TvboxError && (e.code === "TIMEOUT" || e.code === "SPIDER" || e.code === "UPSTREAM")) {
        if (++this.failures >= this.o.failureThreshold) this.openUntil = this.o.now() + this.o.cooldownMs;
      }
      throw e;
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }

  /** Loads the site's spider into the host (idempotent). `jar` must be an http(s) URL on a public address. */
  async load(site: Pick<TvboxSiteDef, "key" | "api" | "ext">, jar: string): Promise<void> {
    if (this.loaded.has(site.key)) return;
    if (!jar) throw new TvboxError("站点缺少 jar（配置没有 spider 字段）", "SPIDER");
    try {
      assertSafeUrl(jar); // the host downloads it: refuse private / non-http jar URLs up front
    } catch (e) {
      throw new TvboxError(`jar 地址不被允许：${(e as Error).message}`, "BLOCKED");
    }
    await this.slot(
      async () => {
        try {
          const r = await this.post(
            "/load",
            { siteKey: site.key, jar, api: site.api, ext: site.ext },
            this.o.loadTimeoutMs,
          );
          if (!/"ok"|"class"/.test(r.text)) throw new TvboxError(`Spider 加载失败：${r.text.slice(0, 120)}`, "SPIDER");
        } catch (e) {
          throw e instanceof TvboxError ? e : toSpiderError(e);
        }
      },
      { resets: false },
    );
    this.loaded.add(site.key);
  }

  /** Calls a spider method and returns its raw JSON text. */
  async call(siteKey: string, method: string, params: Record<string, unknown> = {}): Promise<string> {
    return this.slot(
      async () => {
        try {
          const r = await this.post("/call", { siteKey, method, ...params }, this.o.callTimeoutMs);
          return r.text;
        } catch (e) {
          // A restarted host forgets what was loaded: the next call reloads.
          this.loaded.delete(siteKey);
          throw toSpiderError(e);
        }
      },
      { resets: true },
    );
  }

  /** Forgets loaded spiders (after the host was restarted). */
  reset() {
    this.loaded.clear();
    this.failures = 0;
    this.openUntil = 0;
  }
}

function toSpiderError(e: unknown): TvboxError {
  const err = mapNetError(e);
  return err.code === "UPSTREAM" || err.code === "BLOCKED"
    ? new TvboxError(`Spider 宿主错误：${err.message}`, "SPIDER")
    : err;
}

const hosts = new Map<string, SpiderHost>();
/** One gateway (and one concurrency budget / breaker) per host URL. */
export function spiderHostFor(hostUrl: string, options: Omit<SpiderHostOptions, "hostUrl"> = {}): SpiderHost {
  let h = hosts.get(hostUrl);
  if (!h) hosts.set(hostUrl, (h = new SpiderHost({ hostUrl, ...options })));
  return h;
}

/** SiteClient backed by a spider (same shape as the HTTP adapters; see FlyTV SiteService.java *Jar paths). */
export function createSpiderSiteClient(site: TvboxSiteDef, jar: string, host: SpiderHost): SiteClient {
  const run = async (method: string, params: Record<string, unknown> = {}) => {
    await host.load(site, jar);
    return host.call(site.key, method, params);
  };
  return createSiteClientFromNormalised(site, {
    home: async () => {
      const home = normaliseBody(await run("homeContent", { filter: true }));
      // homeVideoContent is optional: many spiders only implement homeContent.
      // (.then(ok, err) would not catch a parse error thrown by `ok`, hence the trailing catch.)
      const videos = await run("homeVideoContent")
        .then(normaliseBody)
        .catch(() => null);
      // An empty homeVideoContent must not wipe the list homeContent already returned.
      return videos?.records.length ? { ...home, records: videos.records, page: videos.page } : home;
    },
    category: async (tid, page) =>
      normaliseBody(await run("categoryContent", { tid, pg: String(page), filter: true, extend: {} })),
    search: async (keyword, page) =>
      normaliseBody(
        await run("searchContent", { key: keyword, quick: false, ...(page > 1 ? { pg: String(page) } : {}) }),
      ),
    detail: async (id) => normaliseBody(await run("detailContent", { ids: [id] })),
  });
}

/** playerContent: the spider's own resolution of a play id (FlyTV SiteService.player, type 3). */
export async function spiderPlayer(
  host: SpiderHost,
  site: TvboxSiteDef,
  jar: string,
  flag: string,
  playId: string,
  vipFlags: string[],
): Promise<SpiderPlayerResult> {
  await host.load(site, jar);
  const text = await host.call(site.key, "playerContent", { flag, id: playId, vipFlags });
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new TvboxError("Spider 播放解析返回了无效内容", "SPIDER");
  }
  const url = typeof o.url === "string" ? o.url : "";
  const message = [o.msg, o.errMsg, o.message].find((m): m is string => typeof m === "string" && !!m);
  if (!url) throw new TvboxError(message ?? "Spider 没有返回播放地址", "SPIDER");
  const header =
    o.header && typeof o.header === "object" && !Array.isArray(o.header)
      ? (o.header as Record<string, string>)
      : undefined;
  return { url, headers: header, parse: Number(o.parse ?? 0) || 0, message };
}

export type { VodDetail };
