import { describe, expect, it } from "vitest";
import { decryptJson, encryptJson, signPlaybackToken, verifyPlaybackToken } from "../crypto";

describe("secret encryption", () => {
  it("round-trips JSON and uses a fresh IV each time", () => {
    const a = encryptJson({ secretAccessKey: "abc" });
    const b = encryptJson({ secretAccessKey: "abc" });
    expect(a).not.toBe(b);
    expect(decryptJson(a)).toEqual({ secretAccessKey: "abc" });
  });

  it("rejects tampered ciphertext", () => {
    const buf = Buffer.from(encryptJson({ x: 1 }), "base64");
    buf[buf.length - 1] ^= 1;
    expect(() => decryptJson(buf.toString("base64"))).toThrow();
  });
});

describe("playback tokens", () => {
  const now = Date.now();
  const exp = Math.floor(now / 1000) + 60;

  it("verifies a valid token", () => {
    const res = verifyPlaybackToken(signPlaybackToken({ f: "file", u: "user", exp }), now);
    expect(res).toEqual({ ok: true, claims: { f: "file", u: "user", exp } });
  });

  it("reports expiry", () => {
    expect(verifyPlaybackToken(signPlaybackToken({ f: "file", u: "user", exp }), (exp + 1) * 1000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects modified claims", () => {
    const [, sig] = signPlaybackToken({ f: "file", u: "user", exp }).split(".");
    const forged = Buffer.from(JSON.stringify({ f: "other", u: "user", exp })).toString("base64url");
    expect(verifyPlaybackToken(`${forged}.${sig}`, now)).toEqual({ ok: false, reason: "signature" });
  });

  it("rejects malformed input", () => {
    expect(verifyPlaybackToken("garbage", now).ok).toBe(false);
  });
});
