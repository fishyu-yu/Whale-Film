import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { verifyPlaybackToken, verifyRelayUrl } from "@/server/crypto";
import { isPlaylist, rewritePlaylist } from "@/server/hls-relay";
import { PLAYBACK_ERRORS, playbackCodeForProviderError, type PlaybackErrorCode } from "@/server/playback-core";
import { getProviderDefinition } from "@/server/providers/registry";
import { ProviderError } from "@/server/providers/types";
import { providerFor } from "@/server/sources";

const noStore = { "Cache-Control": "no-store" };

function failure(code: PlaybackErrorCode, status: number = PLAYBACK_ERRORS[code].status) {
  return NextResponse.json({ error: code, message: PLAYBACK_ERRORS[code].message }, { status, headers: noStore });
}

const RELAYED_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

/**
 * Streams the upstream media to the browser with Range support, without forwarding Referer or cookies.
 * HLS playlists are rewritten so their segments come back through here too.
 */
async function relay(request: Request, url: string, token: string) {
  const range = request.headers.get("range");
  const upstream = await fetch(url, {
    headers: range ? { Range: range } : {},
    signal: request.signal,
    redirect: "follow",
  });
  const type = upstream.headers.get("content-type") ?? "";
  const playlist = isPlaylist(url, type);
  if (!upstream.ok && upstream.status !== 206) {
    await upstream.body?.cancel();
    return failure("PROVIDER_UNAVAILABLE", 502);
  }
  if (type.startsWith("text/") && !playlist) {
    await upstream.body?.cancel();
    return failure("PROVIDER_UNAVAILABLE", 502);
  }
  const base = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  if (playlist) {
    const body = rewritePlaylist(await upstream.text(), url, token);
    return new Response(body, {
      status: 200,
      headers: { ...base, "Content-Type": "application/vnd.apple.mpegurl" },
    });
  }
  const headers = new Headers(base);
  for (const h of RELAYED_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (!headers.has("accept-ranges")) headers.set("accept-ranges", "bytes");
  return new Response(upstream.body, { status: upstream.status, headers });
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
      if (!upstreamUrl.startsWith("https://") || !verifyRelayUrl(upstreamUrl, params.get("s") ?? "")) {
        return failure("AUTHORIZATION_REQUIRED", 403);
      }
      return relay(request, upstreamUrl, token);
    }
    const provider = providerFor(file.source);
    const remaining = Math.max(60, claims.exp - Math.floor(Date.now() / 1000));
    const source = await provider.getPlaybackSource(file.fileKey, { ttlSec: remaining });
    await provider.disconnect();
    if (claims.s) {
      await db.playbackSession.update({ where: { id: claims.s }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    if (caps.proxyPlayback) return relay(request, source.url, token);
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
