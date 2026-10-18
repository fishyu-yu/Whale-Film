import { z } from "zod";
import type { GuardOptions } from "../tvbox/net-guard";
import { analyzePlayUrl, mimeFor, probeMedia, resolvePlayback, sanitizeHeaders } from "../tvbox/playback";
import { spiderHostFor, spiderPlayer } from "../tvbox/spider-client";
import { siteSupport } from "../tvbox/config";
import { TvboxError, type ResolvedPlayback, type TvboxSiteDef } from "../tvbox/types";
import { ProviderError, type MediaProvider, type ProviderDefinition } from "./types";

// TVBoxProvider: plays episodes of one TVBox/影视仓 HTTP site (type 0/1/4).
//
// One MediaSource per site. `config` is a snapshot of the site definition (non-secret), and a
// MediaFile's `fileKey` encodes [lineFlag, playId]; the play id is resolved to a real media URL at
// playback time (so links never go stale in the database). Catalogue browsing, search and detail live
// in src/server/tvbox/*; this provider only has to satisfy playback for the shared SourceResolver.
// Spider/JAR (type 3) sites are not played here: see docs/internal/tvbox-architecture.md.

const configSchema = z.object({
  siteKey: z.string().default(""),
  siteName: z.string().default(""),
  type: z.number().int().default(1),
  api: z.string().default(""),
  ext: z.string().default(""),
  parses: z
    .array(
      z.object({
        name: z.string(),
        type: z.number(),
        url: z.string(),
        ext: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
  // Spider (type 3) sites only. spiderHostUrl is injected at playback time from the admin settings, never stored.
  jar: z.string().default(""),
  flags: z.array(z.string()).default([]),
  spiderHostUrl: z.string().default(""),
});
type TvboxProviderConfig = z.infer<typeof configSchema>;
const secretsSchema = z.object({});

/** `tag` (line.episode position) only keeps keys unique when two episodes share one play URL; playback ignores it. */
export const encodeTvboxKey = (flag: string, playId: string, tag?: string) =>
  Buffer.from(JSON.stringify(tag ? [flag, playId, tag] : [flag, playId])).toString("base64url");
export function decodeTvboxKey(key: string): { flag: string; playId: string } {
  try {
    const v = JSON.parse(Buffer.from(key, "base64url").toString("utf8"));
    if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string") return { flag: v[0], playId: v[1] };
  } catch {}
  throw new ProviderError("Invalid TVBox file key", "NOT_FOUND");
}

const NOTE = "TVBox / 影视仓 HTTP 站点（type 0/1/4）。播放地址在播放时解析，由服务器中继，不向浏览器暴露站点 Referer。";

export const tvboxProvider: ProviderDefinition<TvboxProviderConfig, Record<string, never>> = {
  id: "tvbox",
  displayName: "TVBox 影视源",
  description: "通过管理员导入的 TVBox/影视仓配置接入的第三方影视站点。",
  capabilities: {
    supported: true,
    listFiles: false,
    playback: true,
    expiringUrls: true,
    proxyPlayback: true,
    requiresCredentials: false,
    authorization: "none",
    note: NOTE,
  },
  fields: [],
  configSchema,
  secretsSchema: secretsSchema as z.ZodType<Record<string, never>>,
  create: (ctx) => createTvboxMediaProvider(ctx),
};

/** Spider sites: the spider turns a play id into a URL (FlyTV playerContent); only media / HLS results are accepted. */
async function resolveViaSpider(config: TvboxProviderConfig, flag: string, playId: string): Promise<ResolvedPlayback> {
  if (!config.spiderHostUrl) throw new TvboxError("Spider 宿主尚未配置", "UNSUPPORTED");
  const site = {
    key: config.siteKey,
    name: config.siteName,
    type: 3,
    api: config.api,
    ext: config.ext,
    jar: config.jar,
  } as TvboxSiteDef;
  const r = await spiderPlayer(spiderHostFor(config.spiderHostUrl), site, config.jar, flag, playId, config.flags);
  const a = analyzePlayUrl(r.url);
  if (a.kind !== "direct" && a.kind !== "hls") {
    throw new TvboxError(
      r.parse ? "该线路需要浏览器嗅探解析，Whale-Film 暂不支持" : (a.reason ?? "Spider 返回的不是视频地址"),
      "UNSUPPORTED",
    );
  }
  return { url: r.url, kind: a.kind, mimeType: mimeFor(r.url, a.kind), headers: sanitizeHeaders(r.headers) };
}

export function createTvboxMediaProvider(
  ctx: { config: z.input<typeof configSchema> },
  guard?: GuardOptions,
): MediaProvider {
  const config = configSchema.parse(ctx.config);
  return {
    getCapabilities: () => tvboxProvider.capabilities,
    async validateConnection() {
      const support = siteSupport({ type: config.type, api: config.api });
      if (support.status === "spider") {
        return config.spiderHostUrl
          ? { ok: true, message: "Spider/JAR 站点（经隔离的 Spider 宿主）" }
          : { ok: false, unsupported: true, message: "Spider/JAR 站点需要隔离的 Spider 宿主，当前未启用。" };
      }
      return support.status === "supported"
        ? { ok: true, message: support.label }
        : { ok: false, unsupported: true, message: support.label };
    },
    async listFiles() {
      return { files: [], nextCursor: null };
    },
    async getFileInfo(key) {
      try {
        const { flag, playId } = decodeTvboxKey(key);
        return { key, name: `${flag}`, path: playId };
      } catch {
        return null;
      }
    },
    async getPlaybackSource(key) {
      const { flag, playId } = decodeTvboxKey(key);
      try {
        const media =
          config.type === 3
            ? await resolveViaSpider(config, flag, playId)
            : await resolvePlayback({ flag, playId, parses: config.parses, guard });
        await probeMedia(media, guard);
        return { url: media.url, mimeType: media.mimeType, headers: media.headers };
      } catch (e) {
        if (e instanceof TvboxError) {
          throw new ProviderError(
            e.message,
            e.code === "UNSUPPORTED" ? "UNSUPPORTED" : e.code === "NOT_FOUND" ? "NOT_FOUND" : "UPSTREAM",
          );
        }
        throw e;
      }
    },
    async disconnect() {},
  };
}
