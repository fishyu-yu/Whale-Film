// HLS playlist handling for providers whose CDN cannot be reached by the browser directly
// (Quark). Playlists are rewritten so every segment, key and sub-playlist is fetched through
// /api/stream/<token>?u=<url>&s=<signature>; only URLs we signed can be relayed.
import { signRelayUrl } from "./crypto";

export const isPlaylist = (url: string, type: string) =>
  /mpegurl/i.test(type) || /\.m3u8(\?|$)/i.test(new URL(url).pathname + new URL(url).search);

/** Rewrites an HLS playlist so every segment / key / sub-playlist is fetched through this route (signed). */
export function rewritePlaylist(text: string, base: string, token: string) {
  const via = (ref: string) => {
    const abs = new URL(ref, base).toString();
    return `/api/stream/${token}?u=${Buffer.from(abs).toString("base64url")}&s=${signRelayUrl(abs)}`;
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
