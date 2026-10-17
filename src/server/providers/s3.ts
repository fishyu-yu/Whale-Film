import {
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import {
  mimeFromName,
  ProviderError,
  type MediaProvider,
  type ProviderContext,
  type ProviderDefinition,
  type ProviderFile,
  type ProviderFolder,
  folderOf,
} from "./types";

// S3-compatible object storage (AWS S3, Cloudflare R2, Backblaze B2, Wasabi,
// self-hosted Garage/SeaweedFS, ...). All protocol work is done by the official
// AWS SDK for JavaScript v3 (Apache-2.0). Playback uses short-lived presigned
// GET URLs so video bytes flow from the storage service, not from CineFlow.

const configSchema = z.object({
  bucket: z.string().min(1),
  region: z.string().min(1).default("auto"),
  endpoint: z
    .url()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  // Form values are strings and z.coerce.boolean() turns "false" into true.
  forcePathStyle: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
});

const secretsSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

type S3Config = z.infer<typeof configSchema>;
type S3Secrets = z.infer<typeof secretsSchema>;

const MAX_KEYS = 1000;
// Folder picker limits: one listing shows at most this many sub-folders, and
// "has sub-folders" is probed for them a few requests at a time.
const MAX_FOLDERS = 1000;
const CHILD_PROBE_KEYS = 100;
const CHILD_PROBE_CONCURRENCY = 8;

function normalizePrefix(...parts: string[]) {
  const joined = parts
    .map((p) => p.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
  return joined ? `${joined}/` : "";
}

export const s3Provider: ProviderDefinition<S3Config, S3Secrets> = {
  id: "s3",
  displayName: "S3-compatible storage",
  description: "AWS S3, Cloudflare R2, Backblaze B2 and other S3-compatible object stores, via presigned URLs.",
  capabilities: {
    supported: true,
    listFiles: true,
    playback: true,
    expiringUrls: true,
    folders: true,
    requiresCredentials: true,
    authorization: "credentials",
    note: "HLS playback from a different origin needs a CORS rule on the bucket allowing GET from this site.",
  },
  fields: [
    { name: "bucket", label: "Bucket", required: true },
    { name: "region", label: "Region", placeholder: "auto / us-east-1" },
    {
      name: "endpoint",
      label: "Endpoint URL",
      placeholder: "https://<account>.r2.cloudflarestorage.com",
      help: "Leave empty for AWS S3.",
    },
    { name: "forcePathStyle", label: "Path-style addressing (true/false)", placeholder: "false" },
    { name: "accessKeyId", label: "Access key ID", secret: true, required: true },
    { name: "secretAccessKey", label: "Secret access key", secret: true, required: true },
  ],
  configSchema: configSchema as z.ZodType<S3Config>,
  secretsSchema,
  create: (ctx) => createS3MediaProvider(ctx),
};

/** Exposed separately so tests can inject a mocked S3Client. */
export function createS3MediaProvider(
  { config, secrets, rootPath }: ProviderContext<S3Config, S3Secrets>,
  client?: S3Client,
): MediaProvider {
  const s3 =
    client ??
    new S3Client({
      region: config.region || "auto",
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: { accessKeyId: secrets.accessKeyId, secretAccessKey: secrets.secretAccessKey },
    });
  const rootPrefix = normalizePrefix(rootPath);

  const toFile = (key: string, size?: number, modifiedAt?: Date): ProviderFile => ({
    key,
    name: key.split("/").pop()!,
    path: key.slice(rootPrefix.length),
    size,
    mimeType: mimeFromName(key),
    modifiedAt,
    folderId: folderOf(key),
  });

  const wrap = (err: unknown): never => {
    const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
    const status = e.$metadata?.httpStatusCode;
    if (status === 404 || e.name === "NotFound" || e.name === "NoSuchKey")
      throw new ProviderError("Object not found", "NOT_FOUND");
    if (status === 401 || status === 403) throw new ProviderError("Access denied by storage service", "AUTH");
    throw new ProviderError(e.message ?? "S3 request failed", "UPSTREAM");
  };

  return {
    getCapabilities: () => s3Provider.capabilities,
    async validateConnection() {
      try {
        await s3.send(new HeadBucketCommand({ Bucket: config.bucket }));
        return { ok: true, message: `Bucket "${config.bucket}" reachable` };
      } catch (err) {
        try {
          wrap(err);
        } catch (e) {
          return { ok: false, message: (e as Error).message };
        }
        return { ok: false, message: "Unknown error" };
      }
    },
    async listFolders(options) {
      // Object stores have no folders: they are the common prefixes of the keys
      // below the parent, found with a Delimiter listing. Nothing is downloaded.
      const parent = (options?.parentPath ?? "").replace(/^\/+|\/+$/g, "");
      const prefix = normalizePrefix(rootPath, parent);
      try {
        const prefixes: string[] = [];
        let token: string | undefined;
        do {
          const res: ListObjectsV2CommandOutput = await s3.send(
            new ListObjectsV2Command({
              Bucket: config.bucket,
              Prefix: prefix,
              Delimiter: "/",
              ContinuationToken: token,
              MaxKeys: MAX_KEYS,
            }),
          );
          for (const p of res.CommonPrefixes ?? []) if (p.Prefix) prefixes.push(p.Prefix);
          token = res.IsTruncated ? res.NextContinuationToken : undefined;
        } while (token && prefixes.length < MAX_FOLDERS);

        const folders: ProviderFolder[] = prefixes.slice(0, MAX_FOLDERS).map((p) => {
          const full = p.replace(/\/$/, "");
          return { id: full, name: full.split("/").pop()!, path: full.slice(rootPrefix.length) };
        });
        folders.sort((a, b) => a.name.localeCompare(b.name));

        // Best effort: look at the first entries of each folder for a nested prefix.
        for (let i = 0; i < folders.length; i += CHILD_PROBE_CONCURRENCY) {
          await Promise.all(
            folders.slice(i, i + CHILD_PROBE_CONCURRENCY).map(async (f) => {
              const res: ListObjectsV2CommandOutput = await s3.send(
                new ListObjectsV2Command({
                  Bucket: config.bucket,
                  Prefix: `${f.id}/`,
                  Delimiter: "/",
                  MaxKeys: CHILD_PROBE_KEYS,
                }),
              );
              // A truncated probe may hide sub-folders further down: offer the arrow.
              f.hasChildren = (res.CommonPrefixes?.length ?? 0) > 0 || !!res.IsTruncated;
            }),
          );
        }
        return folders;
      } catch (err) {
        return wrap(err);
      }
    },
    async listFiles(options) {
      const prefix = normalizePrefix(rootPath, options?.path ?? "");
      // One ListObjectsV2 call per page; the continuation token is the cursor.
      try {
        const res: ListObjectsV2CommandOutput = await s3.send(
          new ListObjectsV2Command({
            Bucket: config.bucket,
            Prefix: prefix,
            ContinuationToken: options?.cursor,
            MaxKeys: Math.min(MAX_KEYS, Math.max(1, options?.pageSize ?? MAX_KEYS)),
            Delimiter: options?.recursive === false ? "/" : undefined,
          }),
        );
        const files: ProviderFile[] = [];
        for (const obj of res.Contents ?? []) {
          if (!obj.Key || obj.Key.endsWith("/") || !mimeFromName(obj.Key)) continue;
          files.push(toFile(obj.Key, obj.Size, obj.LastModified));
        }
        return { files, nextCursor: res.IsTruncated ? (res.NextContinuationToken ?? null) : null };
      } catch (err) {
        return wrap(err);
      }
    },
    async getFileInfo(key) {
      if (!key.startsWith(rootPrefix)) return null;
      try {
        const res = await s3.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
        return { ...toFile(key, res.ContentLength, res.LastModified), mimeType: mimeFromName(key) ?? res.ContentType };
      } catch (err) {
        if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        return wrap(err);
      }
    },
    async getPlaybackSource(key, { ttlSec }) {
      if (!key.startsWith(rootPrefix)) throw new ProviderError("Key outside source root", "NOT_FOUND");
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
        expiresIn: ttlSec,
      });
      return {
        url,
        mimeType: mimeFromName(key) ?? "video/mp4",
        expiresAt: new Date(Date.now() + ttlSec * 1000),
      };
    },
    async disconnect() {
      s3.destroy();
    },
  };
}
