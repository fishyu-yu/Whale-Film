// HLS playlist handling for providers whose CDN cannot be reached by the browser directly
// (Quark, TVBox sites). Playlists are rewritten so every segment, key and sub-playlist is fetched through
// /api/stream/<token>?u=<url>&s=<signature>; only URLs we signed can be relayed.
// Upstream request headers (TVBox Referer / User-Agent) travel as a signed `h` parameter.
import { signRelayUrl } from "./crypto";

export const isPlaylist = (url: string, type: string) =>
  /mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(new URL(url).pathname + new URL(url).search);

/** The string covered by the relay signature: the URL, plus the headers when present. */
export const relaySignatureInput = (url: string, h?: string | null) => (h ? `${url}\n${h}` : url);

export const encodeRelayHeaders = (headers?: Record<string, string>) =>
  headers && Object.keys(headers).length ? Buffer.from(JSON.stringify(headers)).toString("base64url") : undefined;

export function decodeRelayHeaders(h?: string | null): Record<string, string> | undefined {
  if (!h) return undefined;
  try {
    const v = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : undefined;
  } catch {
    return undefined;
  }
}

/** Rewrites an HLS playlist so every segment / key / sub-playlist is fetched through this route (signed). */
export function rewritePlaylist(text: string, base: string, token: string, headers?: Record<string, string>) {
  const h = encodeRelayHeaders(headers);
  const via = (ref: string) => {
    const abs = new URL(ref, base).toString();
    const sig = signRelayUrl(relaySignatureInput(abs, h));
    return `/api/stream/${token}?u=${Buffer.from(abs).toString("base64url")}&s=${sig}${h ? `&h=${h}` : ""}`;
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${via(uri)}"`);
      return via(line.trim());
    })
    .join("\n");
}
