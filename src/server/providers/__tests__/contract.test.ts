import { HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, describe, expect, it } from "vitest";
import { demoProvider } from "../demo";
import { DEMO_FILES } from "../demo-files";
import { createQuarkMediaProvider, quarkProvider } from "../quark";
import { QuarkClient } from "../quark-client";
import { getProviderDefinition, instantiateProvider, PROVIDERS } from "../registry";
import { createS3MediaProvider } from "../s3";
import { listAllFiles, ProviderError, type MediaProvider } from "../types";

// Every registered provider must expose the full contract.
describe.each(PROVIDERS.map((p) => [p.id, p] as const))("provider %s: shape", (_id, def) => {
  it("declares capabilities and schemas", () => {
    expect(typeof def.displayName).toBe("string");
    expect(def.capabilities).toHaveProperty("supported");
    expect(["none", "credentials", "oauth", "qrcode"]).toContain(def.capabilities.authorization);
    expect(def.configSchema).toBeDefined();
    expect(def.secretsSchema).toBeDefined();
  });

  it("creates an instance with every contract method", () => {
    const p: MediaProvider =
      def.capabilities.requiresCredentials && def.capabilities.supported
        ? def.create({
            config: { bucket: "b", region: "auto" },
            secrets: { accessKeyId: "a", secretAccessKey: "s" },
            rootPath: "",
          })
        : def.create({ config: {}, secrets: {}, rootPath: "" });
    for (const m of [
      "getCapabilities",
      "validateConnection",
      "listFiles",
      "getFileInfo",
      "getPlaybackSource",
      "disconnect",
    ] as const) {
      expect(typeof p[m]).toBe("function");
    }
  });
});

describe("DemoProvider", () => {
  const demo = demoProvider.create({ config: {}, secrets: {}, rootPath: "" });

  it("validates without credentials", async () => {
    expect((await demo.validateConnection()).ok).toBe(true);
  });

  it("lists all demo files recursively", async () => {
    const files = await listAllFiles(demo, { recursive: true });
    expect(files).toHaveLength(DEMO_FILES.length);
    expect(files.every((f) => f.key && f.name && f.mimeType && f.folderId !== undefined)).toBe(true);
  });

  it("honours the root path", async () => {
    const shows = demoProvider.create({ config: {}, secrets: {}, rootPath: "Shows" });
    const files = await listAllFiles(shows);
    expect(files.length).toBe(3);
    expect(files.every((f) => f.path.startsWith("Shows/"))).toBe(true);
  });

  it("returns playback sources and errors for unknown keys", async () => {
    const [first] = (await demo.listFiles()).files;
    const src = await demo.getPlaybackSource(first.key, { ttlSec: 60 });
    expect(src.url).toMatch(/^https:\/\//);
    await expect(demo.getPlaybackSource("nope", { ttlSec: 60 })).rejects.toBeInstanceOf(ProviderError);
    expect(await demo.getFileInfo("nope")).toBeNull();
  });

  it("pages with an opaque cursor without gaps or duplicates", async () => {
    const first = await demo.listFiles({ pageSize: 5 });
    expect(first.files).toHaveLength(5);
    expect(first.nextCursor).toBeTruthy();
    const keys = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await demo.listFiles({ pageSize: 5, cursor });
      page.files.forEach((f) => keys.add(f.key));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(Math.ceil(DEMO_FILES.length / 5));
    expect(keys.size).toBe(DEMO_FILES.length);
  });

  it("only uses https sources", () => {
    expect(DEMO_FILES.every((f) => f.url.startsWith("https://"))).toBe(true);
  });
});

describe("S3Provider (mocked AWS SDK)", () => {
  const s3Mock = mockClient(S3Client);
  afterEach(() => s3Mock.reset());
  const make = (rootPath = "library") =>
    createS3MediaProvider(
      {
        config: { bucket: "media", region: "us-east-1" },
        secrets: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" },
        rootPath,
      },
      new S3Client({ region: "us-east-1", credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" } }),
    );

  it("validates via HeadBucket", async () => {
    s3Mock.on(HeadBucketCommand).resolves({});
    expect(await make().validateConnection()).toMatchObject({ ok: true });
  });

  it("maps access denied to a failed validation", async () => {
    s3Mock.on(HeadBucketCommand).rejects(Object.assign(new Error("denied"), { $metadata: { httpStatusCode: 403 } }));
    expect(await make().validateConnection()).toMatchObject({ ok: false, message: "Access denied by storage service" });
  });

  it("lists only video objects, across pages, under the root prefix", async () => {
    s3Mock
      .on(ListObjectsV2Command, { Bucket: "media", Prefix: "library/", ContinuationToken: undefined })
      .resolves({
        IsTruncated: true,
        NextContinuationToken: "t1",
        Contents: [{ Key: "library/a/Movie.2001.mp4", Size: 10 }, { Key: "library/a/poster.jpg" }],
      })
      .on(ListObjectsV2Command, { Bucket: "media", Prefix: "library/", ContinuationToken: "t1" })
      .resolves({
        IsTruncated: false,
        Contents: [{ Key: "library/b/Show.S01E01.mkv", Size: 20 }, { Key: "library/b/" }],
      });
    const provider = make();
    const first = await provider.listFiles({ recursive: true });
    expect(first.nextCursor).toBe("t1");
    expect(first.files.map((f) => f.path)).toEqual(["a/Movie.2001.mp4"]);
    const second = await provider.listFiles({ recursive: true, cursor: "t1" });
    expect(second.nextCursor).toBeNull();
    const files = await listAllFiles(make(), { recursive: true });
    expect(files.map((f) => f.path)).toEqual(["a/Movie.2001.mp4", "b/Show.S01E01.mkv"]);
    expect(files[0]).toMatchObject({
      key: "library/a/Movie.2001.mp4",
      size: 10,
      mimeType: "video/mp4",
      folderId: "library/a",
    });
  });

  it("returns null file info for missing objects and for keys outside the root", async () => {
    s3Mock
      .on(HeadObjectCommand)
      .rejects(Object.assign(new Error("nf"), { name: "NotFound", $metadata: { httpStatusCode: 404 } }));
    expect(await make().getFileInfo("library/missing.mp4")).toBeNull();
    expect(await make().getFileInfo("other/file.mp4")).toBeNull();
  });

  it("presigns an expiring GET URL", async () => {
    const src = await make().getPlaybackSource("library/a/Movie.2001.mp4", { ttlSec: 600 });
    const url = new URL(src.url);
    expect(url.hostname).toContain("media");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(src.expiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("refuses to presign keys outside the root", async () => {
    await expect(make().getPlaybackSource("secret/other.mp4", { ttlSec: 60 })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("QuarkProvider (mocked HTTP)", () => {
  type Entry = { fid: string; filename: string; isdir: number; category: number; size: number; updated_at: number };
  const tree: Record<string, Entry[]> = {
    "0": [
      { fid: "d1", filename: "Movies", isdir: 1, category: 0, size: 0, updated_at: 1 },
      { fid: "f0", filename: "root.mp4", isdir: 0, category: 1, size: 10, updated_at: 1 },
      { fid: "n0", filename: "notes.txt", isdir: 0, category: 6, size: 1, updated_at: 1 },
    ],
    d1: [
      { fid: "f1", filename: "a.mkv", isdir: 0, category: 1, size: 20, updated_at: 2 },
      { fid: "f2", filename: "b.mp4", isdir: 0, category: 1, size: 30, updated_at: 3 },
    ],
  };
  const calls: string[] = [];
  let expireOnce = true;
  const fakeFetch = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
    if (url.pathname === "/quarkdrive/token") {
      const body = JSON.parse(String(init?.body));
      calls.push(body.refresh_token ? "refresh" : "code");
      return json({ code: 200, data: { access_token: "at", refresh_token: "rt2" } });
    }
    const q = url.searchParams;
    calls.push(url.pathname + ":" + (q.get("method") ?? ""));
    if (!q.get("access_token")) return json({ status: -1, errno: 10001, error_info: "access token invalid" });
    if (url.pathname === "/user") return json({ status: 200, errno: 0 });
    if (url.pathname === "/file" && q.get("method") === "list") {
      const all = tree[q.get("parent_fid")!] ?? [];
      const size = Number(q.get("page_size"));
      const idx = Number(q.get("page_index"));
      return json({
        status: 200,
        errno: 0,
        data: { total_count: all.length, files: all.slice(idx * size, idx * size + size) },
      });
    }
    if (url.pathname === "/file" && q.get("method") === "streaming") {
      if (expireOnce)
        return json({ status: 200, errno: 0, data: { video_info: [{ url: "https://cdn.test/s.m3u8" }] } });
    }
    return json({ status: 200, errno: 0, data: { download_url: "https://cdn.test/d.mp4" } });
  }) as typeof fetch;

  const make = (rootPath = "") => {
    const saved: unknown[] = [];
    const client = new QuarkClient({
      deviceId: "dev",
      refreshToken: "rt1",
      fetchImpl: fakeFetch,
      tokenApi: "http://relay.test/quarkdrive",
      onRefreshToken: (t) => void saved.push(t),
    });
    return {
      saved,
      provider: createQuarkMediaProvider(
        { config: {}, secrets: { deviceId: "dev", refreshToken: "rt1" }, rootPath },
        client,
      ),
    };
  };

  it("is a QR-code provider with no form fields", () => {
    expect(quarkProvider.capabilities).toMatchObject({
      supported: true,
      authorization: "qrcode",
      proxyPlayback: true, // the CDN rejects browser requests that carry a Referer
    });
    expect(quarkProvider.fields).toEqual([]);
  });

  it("refreshes the token on first use and reports the rotated refresh token", async () => {
    const { provider, saved } = make();
    expect((await provider.validateConnection()).ok).toBe(true);
    expect(saved).toEqual(["rt2"]);
  });

  it("lists videos recursively with small pages and no gaps", async () => {
    const { provider } = make();
    const files = await listAllFiles(provider, { recursive: true, pageSize: 1 });
    expect(files.map((f) => f.path).sort()).toEqual(["Movies/a.mkv", "Movies/b.mp4", "root.mp4"]);
    expect(files.every((f) => f.mimeType)).toBe(true);
  });

  it("honours the root path and non-recursive listing", async () => {
    const { provider } = make("Movies");
    expect((await listAllFiles(provider)).map((f) => f.path).sort()).toEqual(["a.mkv", "b.mp4"]);
    await expect(make("Nope").provider.listFiles()).rejects.toMatchObject({ code: "NOT_FOUND" });
    const top = await make().provider.listFiles({ recursive: false });
    expect(top.files.map((f) => f.key)).toEqual(["f0"]);
  });

  it("returns a transcoded stream and falls back to download", async () => {
    const { provider } = make();
    expect(await provider.getPlaybackSource("f1", { ttlSec: 3600 })).toMatchObject({
      url: "https://cdn.test/s.m3u8",
      mimeType: "application/vnd.apple.mpegurl",
    });
    expireOnce = false;
    expect(await provider.getPlaybackSource("f1", { ttlSec: 3600 })).toMatchObject({
      url: "https://cdn.test/d.mp4",
      mimeType: "video/mp4",
    });
  });
});

describe("registry", () => {
  it("rejects unknown providers and invalid settings", () => {
    expect(() => getProviderDefinition("nope")).toThrow(ProviderError);
    expect(() => instantiateProvider("s3", { config: {}, secrets: {}, rootPath: "" })).toThrow(/Invalid/);
  });
});
