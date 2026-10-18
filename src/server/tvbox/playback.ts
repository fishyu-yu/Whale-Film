// TVBoxPlaybackResolver: turns an episode's play id into a URL the Whale-Film player can use.
//
// A play id is classified first; only media URLs (direct file / HLS) are ever returned. Web pages are
// never handed to the player as if they were MP4s. Page URLs go through the site's configured JSON
// parsers (`parses[]` with type 1) -- fixed endpoints from an admin-imported config, never an
// arbitrary URL chosen by the caller -- and every outbound request passes the SSRF guard.
import { guardedRequest, guardedText, readLimited, type GuardOptions } from "./net-guard";
import { mapNetError } from "./site-client";
import { TvboxError, type PlaybackAnalysis, type ResolvedPlayback, type TvboxParseDef } from "./types";

const PAN_HOSTS =
  /(^|\.)(pan\.quark\.cn|aliyundrive\.com|alipan\.com|pan\.baidu\.com|115\.com|115cdn\.com|drive\.uc\.cn|123pan\.com|123684\.com|cloud\.189\.cn|pan\.xunlei\.com|mypikpak\.com)$/i;
const DIRECT_EXT = /\.(mp4|m4v|webm)$/i;
const MAYBE_EXT = /\.(mkv|mov)$/i;
const UNSUPPORTED_EXT = /\.(flv|avi|wmv|rmvb|rm|ts|mpg|mpeg|iso|3gp|torrent)$/i;
const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
};

function extOf(u: URL) {
  const path = u.pathname.toLowerCase();
  const m = /\.([a-z0-9]{2,5})$/.exec(path);
  if (m) return m[1];
  // m3u8 hidden in a query string: https://x/play?file=a.m3u8
  const q = /\.(m3u8|mp4|webm|m4v|mkv)(?:[&#]|$)/i.exec(u.search);
  return q ? q[1].toLowerCase() : "";
}

/** Classifies a play id without any network access. */
export function analyzePlayUrl(playId: string): PlaybackAnalysis {
  const id = playId.trim();
  if (/^(magnet|thunder|ed2k):/i.test(id)) return { kind: "unsupported", reason: "BT/磁力链接无法在浏览器中播放" };
  if (!/^https?:\/\//i.test(id)) return { kind: "unsupported", reason: "不是 http(s) 播放地址" };
  let u: URL;
  try {
    u = new URL(id);
  } catch {
    return { kind: "unsupported", reason: "播放地址格式错误" };
  }
  if (PAN_HOSTS.test(u.hostname)) {
    return { kind: "needs-auth", reason: "网盘分享链接需要官方授权的 Provider，不能直接播放" };
  }
  const ext = extOf(u);
  if (ext === "m3u8") return { kind: "hls" };
  if (DIRECT_EXT.test(`.${ext}`) || MAYBE_EXT.test(`.${ext}`)) return { kind: "direct" };
  if (UNSUPPORTED_EXT.test(`.${ext}`)) return { kind: "unsupported", reason: `浏览器不支持 .${ext} 格式` };
  return { kind: "needs-parser", reason: "这是网页地址，需要解析接口提取真实视频地址" };
}

const ALLOWED_HEADERS = new Set(["referer", "user-agent", "origin"]);

/** Only Referer / User-Agent / Origin may be forwarded; cookies and Authorization never are. */
export function sanitizeHeaders(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const name = k.toLowerCase();
    if (!ALLOWED_HEADERS.has(name) || typeof v !== "string") continue;
    const value = v.trim();
    if (!value || value.length > 1024 || /[\r\n]/.test(value)) continue;
    out[name] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function mimeFor(url: string, kind: "direct" | "hls"): string {
  if (kind === "hls") return "application/vnd.apple.mpegurl";
  try {
    return MIME[extOf(new URL(url))] ?? "video/mp4";
  } catch {
    return "video/mp4";
  }
}

function fromAnalysis(url: string, a: PlaybackAnalysis, headers?: Record<string, string>): ResolvedPlayback | null {
  if (a.kind !== "direct" && a.kind !== "hls") return null;
  return { url, kind: a.kind, mimeType: mimeFor(url, a.kind), headers };
}

/** JSON parse interfaces answer {"url": "..."} (optionally nested in `data`, with `header(s)`). */
export function readParseResponse(text: string): { url: string; headers?: Record<string, string> } | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  const root = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
  const nested = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : {};
  const pick = (r: Record<string, unknown>) =>
    typeof r.url === "string" ? r.url : typeof r.playurl === "string" ? r.playurl : "";
  const url = pick(root) || pick(nested);
  if (!url) return null;
  return { url, headers: sanitizeHeaders(root.header ?? root.headers ?? nested.header ?? nested.headers) };
}

export type ResolveInput = {
  flag: string;
  playId: string;
  parses: TvboxParseDef[];
  guard?: GuardOptions;
};

/** Resolves a play id to a media URL, or throws a TvboxError explaining why it cannot be played. */
export async function resolvePlayback(input: ResolveInput): Promise<ResolvedPlayback> {
  const analysis = analyzePlayUrl(input.playId);
  const direct = fromAnalysis(input.playId, analysis);
  if (direct) return direct;
  if (analysis.kind === "unsupported" || analysis.kind === "needs-auth") {
    throw new TvboxError(analysis.reason ?? "该来源无法播放", "UNSUPPORTED");
  }

  const candidates = input.parses.filter((p) => {
    if (p.type !== 1) return false;
    const flags = p.ext?.flag;
    return !Array.isArray(flags) || flags.length === 0 || flags.includes(input.flag);
  });
  if (!candidates.length) {
    const sniffOnly = input.parses.some((p) => p.type === 0);
    throw new TvboxError(
      sniffOnly
        ? "该线路需要浏览器嗅探解析，Whale-Film 暂不支持"
        : "该线路是网页地址，且配置中没有可用的 JSON 解析接口",
      "UNSUPPORTED",
    );
  }

  let lastError: TvboxError | null = null;
  for (const parse of candidates.slice(0, 5)) {
    try {
      const url = parse.url + encodeURIComponent(input.playId);
      const { text } = await guardedText(url, { timeoutMs: 10_000, maxBytes: 256 * 1024, ...input.guard });
      const parsed = readParseResponse(text);
      if (!parsed) throw new TvboxError(`解析接口 ${parse.name} 没有返回地址`, "UPSTREAM");
      const out = fromAnalysis(parsed.url, analyzePlayUrl(parsed.url), parsed.headers);
      if (!out) throw new TvboxError(`解析接口 ${parse.name} 返回的不是视频地址`, "UPSTREAM");
      return out;
    } catch (e) {
      lastError = mapNetError(e);
    }
  }
  throw lastError ?? new TvboxError("解析失败", "UPSTREAM");
}

/** Cheap liveness + format check of a resolved URL (does not download the video). */
export async function probeMedia(media: ResolvedPlayback, guard: GuardOptions = {}): Promise<void> {
  try {
    const res = await guardedRequest(media.url, {
      timeoutMs: 8_000,
      ...guard,
      headers: { ...(media.headers ?? {}), ...(media.kind === "direct" ? { range: "bytes=0-1023" } : {}) },
    });
    if (res.status >= 400) {
      res.destroy();
      throw new TvboxError(`播放地址返回 HTTP ${res.status}，可能已失效`, "UPSTREAM");
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (media.kind === "hls") {
      const body = (await readLimited(res, 512 * 1024)).toString("utf8");
      if (!body.trimStart().startsWith("#EXTM3U")) throw new TvboxError("播放地址不是有效的 HLS 列表", "UPSTREAM");
      return;
    }
    res.destroy();
    if (type.startsWith("text/html") || type.includes("json"))
      throw new TvboxError("播放地址返回的是网页而不是视频", "UPSTREAM");
  } catch (e) {
    throw mapNetError(e);
  }
}
