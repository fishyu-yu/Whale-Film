import { describe, expect, it } from "vitest";
import { signPlaybackToken, verifyPlaybackToken } from "../crypto";
import { browserSupport, PLAYBACK_ERRORS, playbackCodeForProviderError } from "../playback-core";
import { probePlayback } from "../playback-probe";

const ORIGIN = "https://whale.example";

function fetchStub(routes: Record<string, { status?: number; body?: string; headers?: Record<string, string> }>) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fn = async (input: string, init?: RequestInit) => {
    seen.push({ url: input, headers: (init?.headers ?? {}) as Record<string, string> });
    const r = routes[input];
    if (!r) return new Response("missing", { status: 404 });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: r.headers });
  };
  return { fn, seen };
}

describe("playback error codes", () => {
  it("defines every code from the integration contract", () => {
    expect(Object.keys(PLAYBACK_ERRORS).sort()).toEqual(
      [
        "AUTHORIZATION_REQUIRED",
        "CONTENT_RIGHTS_RESTRICTED",
        "MEDIA_NOT_FOUND",
        "PLAYBACK_UNSUPPORTED",
        "PLAYBACK_URL_EXPIRED",
        "PROVIDER_UNAVAILABLE",
        "PROVIDER_UNSUPPORTED",
        "SOURCE_FORBIDDEN",
        "SOURCE_UNAVAILABLE",
      ].sort(),
    );
  });

  it("maps provider errors at stream time", () => {
    expect(playbackCodeForProviderError("NOT_FOUND")).toBe("MEDIA_NOT_FOUND");
    expect(playbackCodeForProviderError("AUTHORIZATION_REQUIRED")).toBe("AUTHORIZATION_REQUIRED");
    expect(playbackCodeForProviderError("UNSUPPORTED")).toBe("PLAYBACK_UNSUPPORTED");
    expect(playbackCodeForProviderError("UPSTREAM")).toBe("PROVIDER_UNAVAILABLE");
  });

  it("classifies browser support by MIME type or extension", () => {
    expect(browserSupport("video/mp4", "a.mp4")).toBe("native");
    expect(browserSupport(null, "a.webm")).toBe("native");
    expect(browserSupport("application/vnd.apple.mpegurl", "a.m3u8")).toBe("hls");
    expect(browserSupport(null, "a.mkv")).toBe("maybe");
    expect(browserSupport(null, "a.avi")).toBe("unsupported");
  });

  it("carries the playback session id in the signed token", () => {
    const token = signPlaybackToken({ f: "file", u: "user", exp: Math.floor(Date.now() / 1000) + 60, s: "sess" });
    const v = verifyPlaybackToken(token);
    expect(v.ok && v.claims.s).toBe("sess");
  });
});

describe("probePlayback", () => {
  it("accepts a progressive file with byte ranges", async () => {
    const { fn, seen } = fetchStub({
      "https://cdn.example/a.mp4": {
        status: 206,
        headers: { "content-type": "video/mp4", "content-range": "bytes 0-1/9" },
      },
    });
    const r = await probePlayback("https://cdn.example/a.mp4", {
      mimeType: "video/mp4",
      path: "a.mp4",
      origin: ORIGIN,
      fetch: fn,
    });
    expect(r).toMatchObject({ ok: true, status: 206, rangeSupported: true, host: "cdn.example", issues: [] });
    expect(seen[0].headers.Range).toBe("bytes=0-1");
  });

  it("flags missing range support and share pages", async () => {
    const { fn } = fetchStub({
      "https://share.example/s/abc": { status: 200, headers: { "content-type": "text/html" } },
    });
    const r = await probePlayback("https://share.example/s/abc", {
      mimeType: "video/mp4",
      path: "a.mp4",
      origin: ORIGIN,
      fetch: fn,
    });
    expect(r.ok).toBe(false);
    expect(r.issues.join()).toMatch(/Range/);
    expect(r.issues.join()).toMatch(/text\/html/);
  });

  it("follows an HLS master playlist to the first segment and checks CORS", async () => {
    const cors = { "access-control-allow-origin": "*" };
    const { fn } = fetchStub({
      "https://hls.example/master.m3u8": {
        body: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh/index.m3u8\n",
        headers: cors,
      },
      "https://hls.example/low/index.m3u8": { body: "#EXTM3U\n#EXTINF:4,\nseg0.ts\n", headers: cors },
      "https://hls.example/low/seg0.ts": { status: 206, headers: cors },
    });
    const r = await probePlayback("https://hls.example/master.m3u8", {
      mimeType: "application/vnd.apple.mpegurl",
      path: "x.m3u8",
      origin: ORIGIN,
      fetch: fn,
    });
    expect(r).toMatchObject({
      ok: true,
      corsAllowed: true,
      hls: { variants: 2, segmentStatus: 206, segmentCors: true },
    });
  });

  it("reports HLS without CORS and forbidden segments", async () => {
    const { fn } = fetchStub({
      "https://hls.example/a.m3u8": { body: "#EXTM3U\n#EXTINF:4,\nseg0.ts\n" },
      "https://hls.example/seg0.ts": { status: 403 },
    });
    const r = await probePlayback("https://hls.example/a.m3u8", {
      mimeType: null,
      path: "a.m3u8",
      origin: ORIGIN,
      fetch: fn,
    });
    expect(r.ok).toBe(false);
    expect(r.corsAllowed).toBe(false);
    expect(r.issues.some((i) => i.includes("403"))).toBe(true);
  });

  it("warns about formats browsers cannot play and non-HTTPS URLs", async () => {
    const { fn } = fetchStub({ "http://plain.example/a.avi": { status: 206 } });
    const r = await probePlayback("http://plain.example/a.avi", {
      mimeType: null,
      path: "a.avi",
      origin: ORIGIN,
      fetch: fn,
    });
    expect(r.ok).toBe(false);
    expect(r.support).toBe("unsupported");
    expect(r.issues.length).toBeGreaterThanOrEqual(2);
  });
});
