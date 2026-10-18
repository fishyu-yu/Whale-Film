import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { verifyPlaybackToken, verifyRelayUrl } from "@/server/crypto";
import { decodeRelayHeaders, isPlaylist, relaySignatureInput, rewritePlaylist } from "@/server/hls-relay";
import { PLAYBACK_ERRORS, playbackCodeForProviderError, type PlaybackErrorCode } from "@/server/playback-core";
import { guardedRequest, readLimited } from "@/server/tvbox/net-guard";
import { getTvboxSettings } from "@/server/tvbox/service";
import {
  AccessError,
  mediaSourceConfig,
  parsesFromMeta,
  requireUsableSite,
  spiderInfo,
} from "@/server/tvbox/service-core";
import { sanitizeHeaders } from "@/server/tvbox/playback";
import { createTvboxMediaProvider } from "@/server/providers/tvbox";
import { getProviderDefinition } from "@/server/providers/registry";
import { ProviderError } from "@/server/providers/types";
import { providerFor } from "@/server/sources";

const noStore = { "Cache-Control": "no-store" };

function failure(code: PlaybackErrorCode, status: number = PLAYBACK_ERRORS[code].status) {
  return NextResponse.json({ error: code, message: PLAYBACK_ERRORS[code].message }, { status, headers: noStore });
}

const RELAYED_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

/**
 * Streams the upstream media to the browser with Range support, without forwarding the browser's Referer or cookies.
 * Only Referer / User-Agent / Origin given by the provider travel upstream. Requests go through the SSRF guard
 * (public addresses only, bounded redirects). HLS playlists are rewritten so their segments come back through here too.
 */
async function relay(request: Request, url: string, token: string, headers?: Record<string, string>) {
  const range = request.headers.get("range");
  let upstream;
  try {
    upstream = await guardedRequest(url, {
      headers: { ...(headers ?? {}), ...(range ? { range } : {}) },
      signal: request.signal,
      timeoutMs: 20_000,
    });
  } catch (err) {
    logger.warn({ err }, "relay request failed");
    return failure("PROVIDER_UNAVAILABLE", 502);
  }
  const type = upstream.headers.get("content-type") ?? "";
  const playlist = isPlaylist(url, type);
  if (upstream.status >= 400) {
    upstream.destroy();
    return failure("PROVIDER_UNAVAILABLE", 502);
  }
  if (type.startsWith("text/") && !playlist) {
    upstream.destroy();
    return failure("PROVIDER_UNAVAILABLE", 502);
  }
  const base = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  if (playlist) {
    try {
      const text = (await readLimited(upstream, 2 * 1024 * 1024)).toString("utf8");
      return new Response(rewritePlaylist(text, upstream.url, token, headers), {
        status: 200,
        headers: { ...base, "Content-Type": "application/vnd.apple.mpegurl" },
      });
    } catch {
      return failure("PROVIDER_UNAVAILABLE", 502);
    }
  }
  const out = new Headers(base);
  for (const h of RELAYED_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  if (!out.has("accept-ranges")) out.set("accept-ranges", "bytes");
  request.signal.addEventListener("abort", () => upstream.destroy(), { once: true });
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

/** Plays a TVBox episode that is not in the library. Same relay rules as library playback. */
async function streamTvbox(request: Request, token: string, userId: string, tv: { site: string; k: string }) {
  let site;
  try {
    site = await requireUsableSite(db, { id: userId, admin: false }, tv.site);
  } catch (err) {
    return err instanceof AccessError ? failure("AUTHORIZATION_REQUIRED", 403) : failure("PROVIDER_UNAVAILABLE");
  }
  try {
    const params = new URL(request.url).searchParams;
    const target = params.get("u");
    if (target) {
      let upstreamUrl = "";
      try {
        upstreamUrl = Buffer.from(target, "base64url").toString("utf8");
      } catch {}
      const h = params.get("h");
      if (
        !/^https?:\/\//.test(upstreamUrl) ||
        !verifyRelayUrl(relaySignatureInput(upstreamUrl, h), params.get("s") ?? "")
      ) {
        return failure("AUTHORIZATION_REQUIRED", 403);
      }
      return relay(request, upstreamUrl, token, sanitizeHeaders(decodeRelayHeaders(h)));
    }
    const settings = await getTvboxSettings();
    const provider = createTvboxMediaProvider({
      config: {
        ...mediaSourceConfig(site, parsesFromMeta(site.config.meta), site.type === 3 ? spiderInfo(site) : undefined),
        spiderHostUrl: settings.spiderHostUrl,
      } as never,
    });
    const source = await provider.getPlaybackSource(tv.k, { ttlSec: 3600 });
    return relay(request, source.url, token, source.headers);
  } catch (err) {
    const code = playbackCodeForProviderError(err instanceof ProviderError ? err.code : "UPSTREAM");
    logger.warn({ err, siteId: tv.site, code }, "tvbox direct playback failed");
    return failure(code);
  }
}

// Exchanges a signed playback token for the provider's media URL (302).
// The browser then fetches the video directly from the provider; video bytes
// never pass through this server. Providers with `proxyPlayback` (Quark, whose
// CDN rejects requests that carry a Referer) are streamed through this server.
export async function GET(request: Request, ctx: RouteContext<"/api/stream/[token]">) {
  const { token } = await ctx.params;
  const verified = verifyPlaybackToken(token);
  if (!verified.ok) {
    return verified.reason === "expired" ? failure("PLAYBACK_URL_EXPIRED") : failure("AUTHORIZATION_REQUIRED", 403);
  }
  const { claims } = verified;

  // Direct TVBox playback (no MediaFile): the token names the site and the provider key.
  if (claims.tv) return streamTvbox(request, token, claims.u, claims.tv);

  if (claims.s) {
    const session = await db.playbackSession.findUnique({
      where: { id: claims.s },
      select: { status: true, userId: true, mediaFileId: true },
    });
    if (!session || session.userId !== claims.u || session.mediaFileId !== claims.f) {
      return failure("AUTHORIZATION_REQUIRED", 403);
    }
    if (session.status !== "ACTIVE") return failure("PLAYBACK_URL_EXPIRED");
  }

  const file = await db.mediaFile.findUnique({ where: { id: claims.f }, include: { source: true } });
  if (!file || file.missing) return failure("MEDIA_NOT_FOUND");
  if (!file.source.enabled) return failure("PROVIDER_UNAVAILABLE");
  const caps = getProviderDefinition(file.source.provider).capabilities;
  if (!caps.supported || !caps.playback) {
    return failure(caps.authorizationRequired ? "AUTHORIZATION_REQUIRED" : "PLAYBACK_UNSUPPORTED");
  }

  try {
    // A signed ?u= target is a segment / sub-playlist listed by the upstream playlist we already served.
    const params = new URL(request.url).searchParams;
    const target = params.get("u");
    if (caps.proxyPlayback && target) {
      let upstreamUrl = "";
      try {
        upstreamUrl = Buffer.from(target, "base64url").toString("utf8");
      } catch {}
      const h = params.get("h");
      if (
        !/^https?:\/\//.test(upstreamUrl) ||
        !verifyRelayUrl(relaySignatureInput(upstreamUrl, h), params.get("s") ?? "")
      ) {
        return failure("AUTHORIZATION_REQUIRED", 403);
      }
      return relay(request, upstreamUrl, token, sanitizeHeaders(decodeRelayHeaders(h)));
    }
    // The Spider host URL is an admin setting, injected here so it is never stored on the MediaSource.
    const source0 =
      file.source.provider === "tvbox"
        ? {
            ...file.source,
            config: { ...(file.source.config as object), spiderHostUrl: (await getTvboxSettings()).spiderHostUrl },
          }
        : file.source;
    const provider = providerFor(source0);
    const remaining = Math.max(60, claims.exp - Math.floor(Date.now() / 1000));
    const source = await provider.getPlaybackSource(file.fileKey, { ttlSec: remaining });
    await provider.disconnect();
    if (claims.s) {
      await db.playbackSession.update({ where: { id: claims.s }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    if (caps.proxyPlayback) return relay(request, source.url, token, source.headers);
    return NextResponse.redirect(source.url, {
      status: 302,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    const code = playbackCodeForProviderError(err instanceof ProviderError ? err.code : "UPSTREAM");
    logger.warn({ err, fileId: file.id, code }, "playback source failed");
    if (claims.s) {
      await db.playbackSession
        .update({ where: { id: claims.s }, data: { status: "FAILED", errorCode: code } })
        .catch(() => {});
    }
    return failure(code);
  }
}
