import { HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, describe, expect, it } from "vitest";
import { demoProvider } from "../demo";
import { DEMO_FILES } from "../demo-files";
import { quarkProvider } from "../quark";
import { getProviderDefinition, instantiateProvider, PROVIDERS } from "../registry";
import { createS3MediaProvider } from "../s3";
import { listAllFiles, ProviderError, type MediaProvider } from "../types";

// Every registered provider must expose the full contract.
describe.each(PROVIDERS.map((p) => [p.id, p] as const))("provider %s: shape", (_id, def) => {
  it("declares capabilities and schemas", () => {
    expect(typeof def.displayName).toBe("string");
    expect(def.capabilities).toHaveProperty("supported");
    expect(["none", "credentials", "oauth"]).toContain(def.capabilities.authorization);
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

describe("QuarkProvider", () => {
  const quark = quarkProvider.create({ config: {}, secrets: {}, rootPath: "" });

  it("is declared unsupported until an official authorisation exists", () => {
    expect(quark.getCapabilities()).toMatchObject({
      supported: false,
      listFiles: false,
      playback: false,
      authorizationRequired: true,
    });
    expect(quarkProvider.fields).toEqual([]);
    expect(quarkProvider.oauth).toBeUndefined();
  });

  it("reports unsupported on validation and refuses file access", async () => {
    expect(await quark.validateConnection()).toMatchObject({
      ok: false,
      unsupported: true,
      authorizationRequired: true,
    });
    await expect(quark.listFiles()).rejects.toMatchObject({ code: "AUTHORIZATION_REQUIRED" });
    await expect(quark.getFileInfo("x")).rejects.toMatchObject({ code: "AUTHORIZATION_REQUIRED" });
    await expect(quark.getPlaybackSource("x", { ttlSec: 60 })).rejects.toMatchObject({
      code: "AUTHORIZATION_REQUIRED",
    });
  });
});

describe("registry", () => {
  it("rejects unknown providers and invalid settings", () => {
    expect(() => getProviderDefinition("nope")).toThrow(ProviderError);
    expect(() => instantiateProvider("s3", { config: {}, secrets: {}, rootPath: "" })).toThrow(/Invalid/);
  });
});
