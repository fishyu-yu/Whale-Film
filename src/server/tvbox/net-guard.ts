// SSRF-safe outbound HTTP for TVBox configs, site APIs and playback resolution.
// Framework-agnostic (no "server-only", no database): used by scripts and tests.
//
// Defences: http(s) only, every resolved address is checked (not just the first) and the
// checked address is the one that is connected to (DNS-rebinding safe), redirects are followed
// manually and re-validated, with a hard timeout, a byte limit and no credentials forwarded.
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";

export class NetGuardError extends Error {
  constructor(
    message: string,
    readonly code:
      "BLOCKED_URL" | "BLOCKED_ADDRESS" | "TIMEOUT" | "TOO_LARGE" | "TOO_MANY_REDIRECTS" | "NETWORK" | "HTTP",
    readonly status?: number,
  ) {
    super(message);
    this.name = "NetGuardError";
  }
}

/** True for loopback, private, link-local, CGNAT, multicast, reserved and mapped-private addresses. */
export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isBlockedV4(address);
  if (family === 6) {
    const a = address.toLowerCase();
    if (a === "::" || a === "::1") return true;
    // IPv4-mapped / compatible (::ffff:a.b.c.d or ::ffff:7f00:1)
    const mapped = a.match(/^(?:0:0:0:0:0:ffff:|::ffff:|::)([0-9a-f:.]+)$/);
    if (mapped) {
      const tail = mapped[1];
      if (net.isIP(tail) === 4) return isBlockedV4(tail);
      const m = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (m) {
        const hi = parseInt(m[1], 16);
        const lo = parseInt(m[2], 16);
        return isBlockedV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
      }
    }
    const first = parseInt(a.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (first === 0x2001 && a.startsWith("2001:db8")) return true; // documentation
    if (first === 0x64 && a.startsWith("64:ff9b")) return true; // NAT64
    return false;
  }
  return true; // not an IP literal: callers must resolve first
}

function isBlockedV4(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 198.18.0.0/15 is reserved for benchmarking, but TUN proxies in "fake-IP" mode (Clash, sing-box) answer every
  // DNS query from it. TVBOX_ALLOW_FAKE_IP=1 lets operators behind such a proxy through; the DNS check cannot see
  // the real destination then, so keep it off anywhere else.
  if (a === 198 && (b === 18 || b === 19)) return process.env.TVBOX_ALLOW_FAKE_IP !== "1";
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export type GuardOptions = {
  /** Test/dev only: skip the private-address check (never set from user input). */
  allowPrivate?: boolean;
  timeoutMs?: number;
  /** Maximum response body size in bytes (buffered reads). */
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: string;
  signal?: AbortSignal;
};

/**
 * Local development only: TVBOX_ALLOW_PRIVATE=1 lets the guard reach loopback/LAN addresses so a mock site can be
 * used. It is ignored in production (NODE_ENV=production) no matter what the environment says.
 */
export const privateAllowedByEnv = () =>
  process.env.TVBOX_ALLOW_PRIVATE === "1" && process.env.NODE_ENV !== "production";

export const DEFAULTS = { timeoutMs: 15_000, maxBytes: 5 * 1024 * 1024, maxRedirects: 3 };

/** Rejects non-http(s) URLs, credentials in the URL and obviously internal hostnames. */
export function assertSafeUrl(raw: string, opts: Pick<GuardOptions, "allowPrivate"> = {}): URL {
  const allowPrivate = opts.allowPrivate ?? privateAllowedByEnv();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetGuardError("无效的 URL", "BLOCKED_URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new NetGuardError("仅支持 http/https 地址", "BLOCKED_URL");
  if (url.username || url.password) throw new NetGuardError("地址中不允许包含账号密码", "BLOCKED_URL");
  if (!allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (net.isIP(host) && isBlockedAddress(host)) throw new NetGuardError("不允许访问内部网络地址", "BLOCKED_ADDRESS");
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      throw new NetGuardError("不允许访问内部网络地址", "BLOCKED_ADDRESS");
    }
  }
  return url;
}

type LookupCb = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/** A `lookup` for http(s).request that refuses private results; the connection uses exactly what it returns. */
function guardedLookup(allowPrivate: boolean) {
  return (hostname: string, options: { all?: boolean }, cb: LookupCb) => {
    dnsLookup(hostname, { all: true }, (err, addresses) => {
      if (err) return cb(err, "", 0);
      const list = addresses as { address: string; family: number }[];
      if (!allowPrivate && list.some((a) => isBlockedAddress(a.address))) {
        const e = new NetGuardError("不允许访问内部网络地址", "BLOCKED_ADDRESS") as unknown as NodeJS.ErrnoException;
        return cb(e, "", 0);
      }
      if (options.all) return cb(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}

export type GuardedResponse = {
  status: number;
  headers: Headers;
  /** Final URL after redirects. */
  url: string;
  body: ReadableStream<Uint8Array> | null;
  /** Aborts the underlying request. */
  destroy(): void;
};

/** One hop, no redirect handling. */
function requestOnce(url: URL, opts: GuardOptions): Promise<GuardedResponse> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs;
    const req = lib.request(
      url,
      {
        method: opts.method ?? "GET",
        headers: { "user-agent": "Whale-Film/1.0 (+tvbox)", accept: "*/*", ...opts.headers },
        lookup: guardedLookup(opts.allowPrivate ?? privateAllowedByEnv()) as never,
        timeout: timeoutMs,
        agent: false,
      },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
          else if (v != null) headers.set(k, String(v));
        }
        resolve({
          status: res.statusCode ?? 0,
          headers,
          url: url.toString(),
          body: Readable.toWeb(res) as ReadableStream<Uint8Array>,
          destroy: () => req.destroy(),
        });
      },
    );
    const onAbort = () => req.destroy(new NetGuardError("请求已取消", "NETWORK"));
    if (opts.signal) {
      if (opts.signal.aborted) return reject(new NetGuardError("请求已取消", "NETWORK"));
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    req.on("timeout", () => req.destroy(new NetGuardError("请求超时", "TIMEOUT")));
    req.on("error", (e) => {
      if (e instanceof NetGuardError) return reject(e);
      const blocked =
        (e as { cause?: unknown }).cause instanceof NetGuardError ? (e as { cause: NetGuardError }).cause : null;
      reject(blocked ?? new NetGuardError(`网络错误：${(e as NodeJS.ErrnoException).code ?? e.message}`, "NETWORK"));
    });
    if (opts.body != null) req.write(opts.body);
    req.end();
  });
}

/** Streaming request that follows at most `maxRedirects` redirects, re-validating every hop. */
export async function guardedRequest(rawUrl: string, opts: GuardOptions = {}): Promise<GuardedResponse> {
  let url = assertSafeUrl(rawUrl, opts);
  const max = opts.maxRedirects ?? DEFAULTS.maxRedirects;
  for (let hop = 0; hop <= max; hop++) {
    const res = await requestOnce(url, hop === 0 ? opts : { ...opts, method: "GET", body: undefined });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      res.destroy();
      if (!loc) throw new NetGuardError("重定向缺少目标地址", "HTTP", res.status);
      url = assertSafeUrl(new URL(loc, url).toString(), opts);
      continue;
    }
    return res;
  }
  throw new NetGuardError("重定向次数过多", "TOO_MANY_REDIRECTS");
}

/** Reads a body up to `maxBytes`; throws TOO_LARGE rather than truncating. */
export async function readLimited(res: GuardedResponse, maxBytes = DEFAULTS.maxBytes): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    res.destroy();
    throw new NetGuardError("响应体过大", "TOO_LARGE");
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        res.destroy();
        throw new NetGuardError("响应体过大", "TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof NetGuardError) throw e;
    throw new NetGuardError(`网络错误：${(e as Error).message}`, "NETWORK");
  }
  return Buffer.concat(chunks);
}

/** GET (or POST) a text resource within the size and time limits. Non-2xx throws. */
export async function guardedText(
  rawUrl: string,
  opts: GuardOptions = {},
): Promise<{ text: string; url: string; headers: Headers }> {
  const res = await guardedRequest(rawUrl, opts);
  if (res.status < 200 || res.status >= 300) {
    res.destroy();
    throw new NetGuardError(`上游返回 HTTP ${res.status}`, "HTTP", res.status);
  }
  const buf = await readLimited(res, opts.maxBytes ?? DEFAULTS.maxBytes);
  return { text: decodeBody(buf, res.headers.get("content-type")), url: res.url, headers: res.headers };
}

/** Decodes as UTF-8 (with BOM stripped), falling back to GB18030 for legacy Chinese sites. */
export function decodeBody(buf: Buffer, contentType?: string | null): string {
  const charset = /charset=([\w-]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
  if (charset && !/^utf-?8$/.test(charset)) {
    try {
      return new TextDecoder(charset).decode(buf);
    } catch {
      /* unknown label: fall through */
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("gb18030").decode(buf);
  }
}
