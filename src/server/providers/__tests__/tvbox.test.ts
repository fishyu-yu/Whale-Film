import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockSite } from "../../tvbox/__tests__/mock-site";
import { decodeRelayHeaders, rewritePlaylist } from "../../hls-relay";
import { verifyRelayUrl } from "../../crypto";
import { relaySignatureInput } from "../../hls-relay";
import { getProviderDefinition, instantiateProvider } from "../registry";
import { createTvboxMediaProvider, decodeTvboxKey, encodeTvboxKey, tvboxProvider } from "../tvbox";
import { ProviderError } from "../types";

let site: Awaited<ReturnType<typeof startMockSite>>;
const guard = { allowPrivate: true };
beforeAll(async () => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
  site = await startMockSite();
});
afterAll(() => site.close());

const make = (parses: { name: string; type: number; url: string }[] = []) =>
  createTvboxMediaProvider(
    { config: { siteKey: "k", siteName: "站", type: 1, api: "https://x/api", ext: "", parses } },
    guard,
  );

describe("TVBoxProvider", () => {
  it("is registered, supported and relays playback", () => {
    const def = getProviderDefinition("tvbox");
    expect(def).toBe(tvboxProvider);
    expect(def.capabilities).toMatchObject({
      supported: true,
      playback: true,
      proxyPlayback: true,
      authorization: "none",
    });
    expect(() => instantiateProvider("tvbox", { config: {}, secrets: {}, rootPath: "" })).not.toThrow();
  });

  it("round-trips file keys and rejects garbage", () => {
    expect(decodeTvboxKey(encodeTvboxKey("线路", "https://x/a.mp4$#"))).toEqual({
      flag: "线路",
      playId: "https://x/a.mp4$#",
    });
    expect(() => decodeTvboxKey("###")).toThrow(ProviderError);
  });

  it("resolves direct, HLS and parsed page URLs to playable sources", async () => {
    const p = make([{ name: "jx", type: 1, url: `${site.base}/parse?url=` }]);
    expect(await p.getPlaybackSource(encodeTvboxKey("f", `${site.base}/media/a.mp4`), { ttlSec: 60 })).toMatchObject({
      mimeType: "video/mp4",
    });
    expect(await p.getPlaybackSource(encodeTvboxKey("f", `${site.base}/media/b.m3u8`), { ttlSec: 60 })).toMatchObject({
      mimeType: "application/vnd.apple.mpegurl",
    });
    const parsed = await p.getPlaybackSource(encodeTvboxKey("f", "https://v.qq.com/x.html"), { ttlSec: 60 });
    expect(parsed.headers).toEqual({ referer: "https://ref.example/", "user-agent": "UA" });
  });

  it("maps failures to ProviderError codes", async () => {
    const p = make();
    await expect(
      p.getPlaybackSource(encodeTvboxKey("f", "https://pan.quark.cn/s/x"), { ttlSec: 60 }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
    await expect(
      p.getPlaybackSource(encodeTvboxKey("f", `${site.base}/media/gone.mp4`), { ttlSec: 60 }),
    ).rejects.toMatchObject({ code: "UPSTREAM" });
    await expect(
      p.getPlaybackSource(encodeTvboxKey("f", "https://v.qq.com/x.html"), { ttlSec: 60 }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
  });

  it("reports spider and unsupported sites on validation", async () => {
    const v = (type: number, api: string) =>
      createTvboxMediaProvider({
        config: { siteKey: "k", siteName: "", type, api, ext: "", parses: [] },
      }).validateConnection();
    expect(await v(1, "https://x/api")).toMatchObject({ ok: true });
    expect(await v(3, "csp_X")).toMatchObject({ ok: false, unsupported: true });
    expect(await v(9, "https://x")).toMatchObject({ ok: false, unsupported: true });
  });
});

describe("relay with upstream headers", () => {
  it("signs headers together with each rewritten URL", () => {
    const out = rewritePlaylist("#EXTM3U\nseg.ts\n", "https://cdn.test/a/m.m3u8", "TOK", { referer: "https://ref/" });
    const line = out.split("\n")[1];
    const params = new URL(line, "https://app.test").searchParams;
    const u = Buffer.from(params.get("u")!, "base64url").toString();
    expect(decodeRelayHeaders(params.get("h"))).toEqual({ referer: "https://ref/" });
    expect(verifyRelayUrl(relaySignatureInput(u, params.get("h")), params.get("s")!)).toBe(true);
    // Swapping the headers invalidates the signature.
    expect(verifyRelayUrl(relaySignatureInput(u, "eyJyZWZlcmVyIjoiZXZpbCJ9"), params.get("s")!)).toBe(false);
    // Without headers the signature is over the bare URL (unchanged behaviour).
    expect(verifyRelayUrl(u, params.get("s")!)).toBe(false);
  });
});
