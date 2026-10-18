// Framework-agnostic: also used by scripts and tests, so no "server-only" import.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Thin wrappers around node:crypto. No custom primitives: AES-256-GCM for
// provider secrets at rest, HMAC-SHA256 for short-lived playback tokens.

function encryptionKey(): Buffer {
  const raw = process.env.CREDENTIALS_ENCRYPTION_KEY;
  if (!raw) throw new Error("CREDENTIALS_ENCRYPTION_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CREDENTIALS_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  return key;
}

/** Encrypts a JSON-serialisable value. Output: base64(iv | tag | ciphertext). */
export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decryptJson<T = Record<string, unknown>>(payload: string): T {
  const buf = Buffer.from(payload, "base64");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  const text = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
  return JSON.parse(text) as T;
}

/** Signature for a URL the server may relay (HLS segments listed by an upstream playlist). */
export function signRelayUrl(url: string): string {
  return createHmac("sha256", signingSecret()).update(`relay:${url}`).digest("base64url");
}

export function verifyRelayUrl(url: string, signature: string): boolean {
  const a = Buffer.from(signRelayUrl(url));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

function signingSecret(): string {
  const secret = process.env.PLAYBACK_SIGNING_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("PLAYBACK_SIGNING_SECRET or BETTER_AUTH_SECRET must be set");
  return secret;
}

export type PlaybackClaims = {
  /** MediaFile id */
  f: string;
  /** user id */
  u: string;
  /** expiry, unix seconds */
  exp: number;
  /** PlaybackSession id (absent in tokens issued before sessions existed) */
  s?: string;
  /** Direct TVBox playback (not in the library): the site row id and the provider file key. `f` is then "tvbox". */
  tv?: { site: string; k: string };
};

export function signPlaybackToken(claims: PlaybackClaims): string {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createHmac("sha256", signingSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export type VerifyResult =
  { ok: true; claims: PlaybackClaims } | { ok: false; reason: "malformed" | "signature" | "expired" };

export function verifyPlaybackToken(token: string, now = Date.now()): VerifyResult {
  const [body, sig] = token.split(".");
  if (!body || !sig) return { ok: false, reason: "malformed" };
  const expected = createHmac("sha256", signingSecret()).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "signature" };
  let claims: PlaybackClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}
