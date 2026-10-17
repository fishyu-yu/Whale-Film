// Server-side playback probe for an indexed file: checks what a browser will
// need before the file is published. Downloads at most a few bytes of video
// (Range: bytes=0-1) and the HLS playlists. Framework-agnostic.
//
// Checks
//   progressive (mp4/webm/...): HTTP status, byte-range support (206 /
//     Accept-Ranges, needed for seeking), Content-Type.
//   HLS (m3u8): playlist status and CORS (hls.js fetches with XHR, so the
//     manifest and segments must allow this site's origin), master → first
//     variant, first segment status and CORS.
// Limitation: the probe runs from the server's IP; providers that bind signed
// URLs to the client IP can behave differently in the browser.

import type { FetchLike } from "./metadata/tmdb-client";
import { browserSupport, type BrowserSupport } from "./playback-core";

export type ProbeResult = {
  ok: boolean;
  checkedAt: string;
  host: string | null;
  support: BrowserSupport;
  status: number | null;
  contentType: string | null;
  rangeSupported: boolean | null;
  /** null when CORS is not required (progressive playback without crossorigin). */
  corsAllowed: boolean | null;
  hls: { variants: number; segmentStatus: number | null; segmentCors: boolean | null } | null;
  issues: string[];
};

type ProbeOptions = { mimeType: string | null; path: string; origin: string; fetch?: FetchLike; timeoutMs?: number };

const MAX_PLAYLIST_BYTES = 1_000_000;

function corsOk(res: Response, origin: string) {
  const allow = res.headers.get("access-control-allow-origin");
  return allow === "*" || allow === origin;
}

function firstUri(playlist: string): string | null {
  for (const raw of playlist.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#")) return line;
  }
  return null;
}

export async function probePlayback(url: string, opts: ProbeOptions): Promise<ProbeResult> {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const support = browserSupport(opts.mimeType, opts.path);
  const result: ProbeResult = {
    ok: false,
    checkedAt: new Date().toISOString(),
    host: null,
    support,
    status: null,
    contentType: null,
    rangeSupported: null,
    corsAllowed: null,
    hls: null,
    issues: [],
  };
  try {
    result.host = new URL(url).host;
  } catch {
    result.issues.push("播放地址无效");
    return result;
  }
  if (!url.startsWith("https://")) result.issues.push("播放地址不是 HTTPS，HTTPS 页面中会被浏览器拦截");
  if (support === "unsupported") result.issues.push("文件格式不被浏览器支持（建议转为 MP4 / WebM 或 HLS）");
  if (support === "maybe") result.issues.push("MKV / MOV 只有部分浏览器能解码，建议提供 MP4 / WebM / HLS 版本");

  const get = async (target: string, range: boolean) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
    try {
      return await doFetch(target, {
        headers: { Origin: opts.origin, ...(range ? { Range: "bytes=0-1" } : {}) },
        redirect: "follow",
        signal: ctrl.signal,
        cache: "no-store",
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    if (support === "hls") {
      const res = await get(url, false);
      result.status = res.status;
      result.contentType = res.headers.get("content-type");
      result.corsAllowed = corsOk(res, opts.origin);
      if (!res.ok) {
        result.issues.push(`播放列表返回 HTTP ${res.status}`);
        return result;
      }
      if (!result.corsAllowed) result.issues.push("播放列表缺少允许本站的 CORS 响应头（Access-Control-Allow-Origin）");
      let base = res.url || url;
      let text = (await res.text()).slice(0, MAX_PLAYLIST_BYTES);
      if (!text.startsWith("#EXTM3U")) {
        result.issues.push("不是有效的 HLS 播放列表（缺少 #EXTM3U）");
        return result;
      }
      let variants = 0;
      if (text.includes("#EXT-X-STREAM-INF")) {
        variants = text.split("#EXT-X-STREAM-INF").length - 1;
        const variant = firstUri(text);
        if (!variant) {
          result.issues.push("主播放列表中没有子播放列表");
          return result;
        }
        const vurl = new URL(variant, base).toString();
        const vres = await get(vurl, false);
        if (!vres.ok) {
          result.issues.push(`子播放列表返回 HTTP ${vres.status}`);
          result.hls = { variants, segmentStatus: null, segmentCors: null };
          return result;
        }
        if (!corsOk(vres, opts.origin)) result.issues.push("子播放列表缺少 CORS 响应头");
        base = vres.url || vurl;
        text = (await vres.text()).slice(0, MAX_PLAYLIST_BYTES);
      }
      const segment = firstUri(text);
      if (!segment) {
        result.issues.push("播放列表中没有分片");
        result.hls = { variants, segmentStatus: null, segmentCors: null };
        return result;
      }
      const sres = await get(new URL(segment, base).toString(), true);
      await sres.body?.cancel().catch(() => {});
      const segmentCors = corsOk(sres, opts.origin);
      result.hls = { variants, segmentStatus: sres.status, segmentCors };
      if (!sres.ok) result.issues.push(`首个分片返回 HTTP ${sres.status}（分片访问权限或签名可能有误）`);
      if (!segmentCors) result.issues.push("分片缺少 CORS 响应头");
      result.ok = sres.ok && segmentCors && !!result.corsAllowed;
      return result;
    }

    const res = await get(url, true);
    await res.body?.cancel().catch(() => {});
    result.status = res.status;
    result.contentType = res.headers.get("content-type");
    result.rangeSupported = res.status === 206 || /bytes/i.test(res.headers.get("accept-ranges") ?? "");
    if (!res.ok) result.issues.push(`文件返回 HTTP ${res.status}`);
    else if (!result.rangeSupported) result.issues.push("服务器不支持 HTTP Range，播放时无法拖动进度");
    if (result.contentType && !/^(video|audio)\/|octet-stream|mpegurl/i.test(result.contentType)) {
      result.issues.push(`Content-Type 为 ${result.contentType}，可能是网页或分享页而不是视频文件`);
    }
    result.ok = res.ok && support !== "unsupported" && result.rangeSupported === true;
    return result;
  } catch (err) {
    result.issues.push(`请求失败：${(err as Error).name === "AbortError" ? "超时" : (err as Error).message}`);
    return result;
  }
}
