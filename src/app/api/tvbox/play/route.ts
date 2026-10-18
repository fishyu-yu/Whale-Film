import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { signPlaybackToken } from "@/server/crypto";
import { PLAYBACK_TTL_SEC } from "@/server/playback";
import { encodeTvboxKey } from "@/server/providers/tvbox";
import { RateLimiter } from "@/server/rate-limit";
import { getUser } from "@/server/session";
import { analyzePlayUrl, mimeFor } from "@/server/tvbox/playback";
import { getTvboxSettings, viewerOf } from "@/server/tvbox/service";
import type { PlaybackAnalysis } from "@/server/tvbox/types";
import { AccessError, clientFor, requireUsableSite, supportOk } from "@/server/tvbox/service-core";

// Plays one episode of a TVBox site that is not (yet) in the library. The browser sends only
// (site, vod, line, episode) indexes: the play id comes from the site's own detail response fetched here,
// so a caller cannot make the relay fetch an arbitrary URL.
const body = z.object({
  siteId: z.string().min(1),
  vodId: z.string().min(1).max(200),
  line: z.number().int().min(0).max(100),
  episode: z.number().int().min(0).max(5000),
});
const limiter = new RateLimiter(60, 60_000);
const noStore = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const user = await getUser();
  if (!user || user.banned)
    return NextResponse.json(
      { error: "AUTHORIZATION_REQUIRED", message: "登录后才能播放。" },
      { status: 401, headers: noStore },
    );
  if (!limiter.take(user.id))
    return NextResponse.json(
      { error: "RATE_LIMITED", message: "操作太频繁，请稍后再试。" },
      { status: 429, headers: noStore },
    );
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400, headers: noStore });
  const { siteId, vodId, line, episode } = parsed.data;

  try {
    const site = await requireUsableSite(db, viewerOf(user), siteId);
    const settings = await getTvboxSettings();
    if (!supportOk(site.support, settings))
      return NextResponse.json(
        { error: "PLAYBACK_UNSUPPORTED", message: "该站点类型暂不支持播放。" },
        { status: 415, headers: noStore },
      );
    const detail = await clientFor(site, settings).detail(vodId);
    const ep = detail.lines[line]?.episodes[episode];
    if (!ep)
      return NextResponse.json(
        { error: "MEDIA_NOT_FOUND", message: "没有找到该剧集。" },
        { status: 404, headers: noStore },
      );
    // Spider play ids are opaque; the spider resolves them when the stream is opened.
    const analysis: PlaybackAnalysis = site.type === 3 ? { kind: "needs-parser" } : analyzePlayUrl(ep.url);
    if (analysis.kind === "unsupported" || analysis.kind === "needs-auth") {
      return NextResponse.json(
        { error: "PLAYBACK_UNSUPPORTED", message: analysis.reason ?? "该来源无法在浏览器中播放。" },
        { status: 415, headers: noStore },
      );
    }
    const exp = Math.floor(Date.now() / 1000) + PLAYBACK_TTL_SEC;
    const token = signPlaybackToken({
      f: "tvbox",
      u: user.id,
      exp,
      tv: { site: site.id, k: encodeTvboxKey(detail.lines[line].name, ep.url) },
    });
    const kind = analysis.kind === "hls" ? "hls" : "direct";
    return NextResponse.json(
      {
        url: `/api/stream/${token}`,
        mimeType: analysis.kind === "needs-parser" ? "video/mp4" : mimeFor(ep.url, kind),
        expiresAt: new Date(exp * 1000).toISOString(),
      },
      { headers: noStore },
    );
  } catch (err) {
    if (err instanceof AccessError)
      return NextResponse.json(
        { error: "AUTHORIZATION_REQUIRED", message: "没有权限使用该影视源。" },
        { status: 403, headers: noStore },
      );
    logger.warn({ err }, "tvbox play grant failed");
    return NextResponse.json(
      { error: "PROVIDER_UNAVAILABLE", message: "站点暂时不可用，请换一条线路或稍后重试。" },
      { status: 502, headers: noStore },
    );
  }
}
