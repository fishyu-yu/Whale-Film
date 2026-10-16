import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { verifyPlaybackToken } from "@/server/crypto";
import { ProviderError } from "@/server/providers/types";
import { providerFor } from "@/server/sources";

// Exchanges a signed playback token for the provider's media URL (302).
// The browser then fetches the video directly from the provider.
export async function GET(_request: Request, ctx: RouteContext<"/api/stream/[token]">) {
  const { token } = await ctx.params;
  const verified = verifyPlaybackToken(token);
  if (!verified.ok) {
    const status = verified.reason === "expired" ? 401 : 403;
    return NextResponse.json(
      { error: `token_${verified.reason}` },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const file = await db.mediaFile.findUnique({ where: { id: verified.claims.f }, include: { source: true } });
  if (!file || file.missing || !file.source.enabled) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  try {
    const provider = providerFor(file.source);
    const remaining = Math.max(60, verified.claims.exp - Math.floor(Date.now() / 1000));
    const source = await provider.getPlaybackSource(file.fileKey, { ttlSec: remaining });
    await provider.disconnect();
    return NextResponse.redirect(source.url, {
      status: 302,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch (err) {
    const code = err instanceof ProviderError ? err.code : "UPSTREAM";
    logger.warn({ err, fileId: file.id, code }, "playback source failed");
    return NextResponse.json({ error: code.toLowerCase() }, { status: code === "NOT_FOUND" ? 404 : 502 });
  }
}
