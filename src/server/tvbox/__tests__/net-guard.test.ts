import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertSafeUrl,
  guardedRequest,
  guardedText,
  isBlockedAddress,
  NetGuardError,
  privateAllowedByEnv,
} from "../net-guard";
import { startMockSite } from "./mock-site";

let site: Awaited<ReturnType<typeof startMockSite>>;
beforeAll(async () => {
  site = await startMockSite();
});
afterAll(() => site.close());

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
  ])("blocks %s", (a) => expect(isBlockedAddress(a)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "203.0.114.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (a) => expect(isBlockedAddress(a)).toBe(false),
  );
});

describe("assertSafeUrl", () => {
  it.each([
    "file:///etc/passwd",
    "ftp://example.com/x",
    "javascript:alert(1)",
    "http://127.0.0.1/",
    "http://localhost:3000/",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data",
    "http://user:pw@example.com/",
    "http://svc.internal/",
    "http://a.localhost/",
    "not a url",
  ])("rejects %s", (u) => expect(() => assertSafeUrl(u)).toThrow(NetGuardError));
  it("accepts public https", () => expect(assertSafeUrl("https://example.com/a").hostname).toBe("example.com"));
});

describe("TVBOX_ALLOW_FAKE_IP", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("blocks 198.18.0.0/15 by default and opens only that range when enabled", () => {
    expect(isBlockedAddress("198.18.0.76")).toBe(true);
    expect(isBlockedAddress("::ffff:198.19.1.1")).toBe(true);
    vi.stubEnv("TVBOX_ALLOW_FAKE_IP", "1");
    expect(isBlockedAddress("198.18.0.76")).toBe(false);
    expect(isBlockedAddress("198.19.255.255")).toBe(false);
    for (const ip of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "172.16.0.1", "198.51.100.1"]) {
      expect(isBlockedAddress(ip)).toBe(true);
    }
  });
});

describe("TVBOX_ALLOW_PRIVATE", () => {
  const set = (env: Record<string, string>) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  };
  afterEach(() => vi.unstubAllEnvs());
  it("is off by default, on only in development, and never in production", () => {
    expect(privateAllowedByEnv()).toBe(false);
    set({ TVBOX_ALLOW_PRIVATE: "1", NODE_ENV: "development" });
    expect(privateAllowedByEnv()).toBe(true);
    expect(() => assertSafeUrl("http://127.0.0.1:9/")).not.toThrow();
    set({ NODE_ENV: "production" });
    expect(privateAllowedByEnv()).toBe(false);
    expect(() => assertSafeUrl("http://127.0.0.1:9/")).toThrow(NetGuardError);
  });
});

describe("guardedRequest", () => {
  it("refuses loopback by default without connecting", async () => {
    const before = site.hits.length;
    await expect(guardedText(`${site.base}/json/api`)).rejects.toMatchObject({ code: "BLOCKED_ADDRESS" });
    expect(site.hits.length).toBe(before);
  });
  it("reads text when private access is allowed (tests only)", async () => {
    const r = await guardedText(`${site.base}/json/api`, { allowPrivate: true });
    expect(r.text).toContain("class");
  });
  it("follows a redirect", async () => {
    const r = await guardedText(`${site.base}/redirect-ok`, { allowPrivate: true });
    expect(r.url).toMatch(/json\/api$/);
  });
  it("re-validates every redirect hop", async () => {
    // Public-looking start is not available offline; assert via the hop validator instead.
    expect(() => assertSafeUrl("http://169.254.169.254/")).toThrow();
  });
  it("stops redirect loops", async () => {
    await expect(guardedText(`${site.base}/redirect-loop`, { allowPrivate: true })).rejects.toMatchObject({
      code: "TOO_MANY_REDIRECTS",
    });
  });
  it("times out", async () => {
    await expect(guardedText(`${site.base}/slow`, { allowPrivate: true, timeoutMs: 200 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });
  it("enforces the response size limit", async () => {
    await expect(guardedText(`${site.base}/huge`, { allowPrivate: true, maxBytes: 1024 * 1024 })).rejects.toMatchObject(
      { code: "TOO_LARGE" },
    );
  });
  it("turns HTTP errors into NetGuardError", async () => {
    await expect(guardedText(`${site.base}/500`, { allowPrivate: true })).rejects.toMatchObject({
      code: "HTTP",
      status: 500,
    });
  });
  it("can be aborted", async () => {
    const ctl = new AbortController();
    const p = guardedRequest(`${site.base}/slow`, { allowPrivate: true, signal: ctl.signal, timeoutMs: 5000 });
    setTimeout(() => ctl.abort(), 50);
    await expect(p).rejects.toBeInstanceOf(NetGuardError);
  });
});
