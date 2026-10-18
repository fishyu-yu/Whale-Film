import { beforeAll, describe, expect, it } from "vitest";
import { verifyRelayUrl } from "../crypto";
import { isPlaylist, rewritePlaylist } from "../hls-relay";

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret";
});

const PLAYLIST = [
  "#EXTM3U",
  "#EXT-X-VERSION:3",
  '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
  "#EXTINF:4.0,",
  "seg-0.ts?x=1",
  "#EXTINF:4.0,",
  "https://cdn.test/other/seg-1.ts",
  "#EXT-X-ENDLIST",
].join("\n");

describe("hls relay", () => {
  it("detects playlists by type or extension", () => {
    expect(isPlaylist("https://c.test/a/media.m3u8?t=1", "")).toBe(true);
    expect(isPlaylist("https://c.test/a/x", "application/vnd.apple.mpegurl")).toBe(true);
    expect(isPlaylist("https://c.test/a/seg.ts", "video/mp2t")).toBe(false);
  });

  it("routes every segment and key through the stream route with a valid signature", () => {
    const out = rewritePlaylist(PLAYLIST, "https://cdn.test/a/b/media.m3u8", "TOKEN").split("\n");
    expect(out[0]).toBe("#EXTM3U");
    expect(out[out.length - 1]).toBe("#EXT-X-ENDLIST");
    const refs = out.flatMap((l) => [...l.matchAll(/\/api\/stream\/TOKEN\?u=([\w-]+)&s=([\w-]+)/g)]);
    expect(refs).toHaveLength(3);
    const urls = refs.map((m) => Buffer.from(m[1], "base64url").toString());
    expect(urls).toEqual([
      "https://cdn.test/a/b/key.bin",
      "https://cdn.test/a/b/seg-0.ts?x=1",
      "https://cdn.test/other/seg-1.ts",
    ]);
    refs.forEach((m, i) => expect(verifyRelayUrl(urls[i], m[2])).toBe(true));
  });

  it("rejects a signature for a different URL", () => {
    const out = rewritePlaylist("seg.ts", "https://cdn.test/a/media.m3u8", "T");
    const sig = /&s=([\w-]+)/.exec(out)![1];
    expect(verifyRelayUrl("https://evil.test/internal", sig)).toBe(false);
    expect(verifyRelayUrl("https://cdn.test/a/seg.ts", "")).toBe(false);
  });
});
