import { mimeFromName } from "./providers/types";

/** How well browsers handle a format. "maybe": some browsers / codecs only. */
export type BrowserSupport = "native" | "hls" | "maybe" | "unsupported";

export function browserSupport(mimeType: string | null | undefined, path: string): BrowserSupport {
  const mime = mimeType ?? mimeFromName(path) ?? "";
  if (/mpegurl/i.test(mime)) return "hls";
  if (mime === "video/mp4" || mime === "video/webm") return "native";
  if (mime === "video/x-matroska" || mime === "video/quicktime") return "maybe";
  return "unsupported";
}

export const SUPPORT_RANK: Record<BrowserSupport, number> = { native: 0, hls: 0, maybe: 1, unsupported: 2 };
