import { z } from "zod";
import { QuarkClient } from "./quark-client";
import {
  mimeFromName,
  ProviderError,
  type MediaProvider,
  type ProviderContext,
  type ProviderDefinition,
  type ProviderFile,
} from "./types";

// QuarkProvider: Quark Drive via QR-code login (scan with the Quark app).
//
// UNOFFICIAL integration, enabled by the repository owner's explicit decision
// (it speaks the private TV-client protocol, see quark-client.ts, and conflicts
// with the original rule in docs/provider-contract.md). Secrets hold the
// refresh token; it rotates on use and is persisted through `onSecretsChange`.
// Not verified against a real account in automated tests.

const secretsSchema = z.object({
  deviceId: z.string().min(1),
  refreshToken: z.string().min(1),
});
type QuarkSecrets = z.infer<typeof secretsSchema>;
const configSchema = z.object({});
type QuarkConfig = z.infer<typeof configSchema>;

const NOTE =
  "非官方接入：通过夸克 TV 端协议扫码登录，授权码经第三方中转服务（QUARK_TOKEN_API，默认 api.extscreen.com，明文 HTTP）换取令牌。接口随时可能失效或被限制。请在来源详情页扫码登录。";

type Frame = { f: string; p: string; i: number };
const encodeCursor = (stack: Frame[]) => Buffer.from(JSON.stringify(stack)).toString("base64url");
const decodeCursor = (c: string): Frame[] => {
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    if (Array.isArray(v)) return v as Frame[];
  } catch {}
  throw new ProviderError("Invalid cursor", "CONFIG");
};

const HLS = "application/vnd.apple.mpegurl";

export const quarkProvider: ProviderDefinition<QuarkConfig, QuarkSecrets> = {
  id: "quark",
  displayName: "夸克网盘（扫码登录）",
  description: "管理员用夸克 App 扫码授权，读取并在线播放网盘中的视频。非官方接入。",
  capabilities: {
    supported: true,
    listFiles: true,
    playback: true,
    expiringUrls: true,
    // Quark's CDN answers 403 to requests carrying a Referer, so the server relays the bytes.
    proxyPlayback: true,
    requiresCredentials: true,
    authorization: "qrcode",
    note: NOTE,
  },
  fields: [],
  configSchema,
  secretsSchema,
  create: (ctx) => createQuarkMediaProvider(ctx),
};

/** Exposed separately so tests can inject a client with a mocked `fetch`. */
export function createQuarkMediaProvider(
  { secrets, rootPath, onSecretsChange }: ProviderContext<QuarkConfig, QuarkSecrets>,
  client?: QuarkClient,
): MediaProvider {
  const quark =
    client ??
    new QuarkClient({
      deviceId: secrets.deviceId,
      refreshToken: secrets.refreshToken,
      onRefreshToken: (refreshToken) => onSecretsChange?.({ deviceId: secrets.deviceId, refreshToken }),
    });

  const rootSegments = rootPath.split("/").filter(Boolean);
  let rootFid: Promise<string> | undefined;

  async function childFolder(parent: string, name: string): Promise<string> {
    for (let i = 0; ; i++) {
      const page = await quark.list(parent, i, 100);
      const hit = page.entries.find((e) => e.isDir && e.name === name);
      if (hit) return hit.fid;
      if (!page.hasMore) throw new ProviderError(`Folder not found: ${name}`, "NOT_FOUND");
    }
  }
  const resolve = async (segments: string[]) => {
    let fid = "0";
    for (const s of segments) fid = await childFolder(fid, s);
    return fid;
  };
  const resolveRoot = () => (rootFid ??= resolve(rootSegments));

  const toFile = (e: { fid: string; name: string; size: number; updatedAt: Date }, dir: string): ProviderFile => ({
    key: e.fid,
    name: e.name,
    path: dir ? `${dir}/${e.name}` : e.name,
    size: e.size,
    mimeType: mimeFromName(e.name) ?? "video/mp4",
    modifiedAt: e.updatedAt,
    folderId: dir,
  });

  return {
    getCapabilities: () => quarkProvider.capabilities,
    async validateConnection() {
      try {
        await quark.userInfo();
        await resolveRoot();
        return { ok: true, message: "夸克网盘已连接" };
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
    },
    async listFiles(options) {
      const pageSize = Math.min(100, Math.max(1, options?.pageSize ?? 100));
      const recursive = options?.recursive !== false;
      let stack: Frame[];
      if (options?.cursor) stack = decodeCursor(options.cursor);
      else {
        const sub = (options?.path ?? "").split("/").filter(Boolean);
        const start = sub.length ? await resolve([...rootSegments, ...sub]) : await resolveRoot();
        stack = [{ f: start, p: sub.join("/"), i: 0 }];
      }
      // One API page per call: take the top folder, emit its videos, queue its sub-folders.
      const top = stack.pop();
      if (!top) return { files: [], nextCursor: null };
      const page = await quark.list(top.f, top.i, pageSize);
      const files: ProviderFile[] = [];
      for (const e of page.entries) {
        if (e.isDir) {
          if (recursive) stack.push({ f: e.fid, p: top.p ? `${top.p}/${e.name}` : e.name, i: 0 });
        } else if (mimeFromName(e.name) || e.category === 1) {
          files.push(toFile(e, top.p));
        }
      }
      if (page.hasMore) stack.push({ ...top, i: top.i + 1 });
      return { files, nextCursor: stack.length ? encodeCursor(stack) : null };
    },
    // The TV API used here has no single-file lookup; sync and playback never call it.
    async getFileInfo() {
      return null;
    },
    async getPlaybackSource(key, { ttlSec }) {
      const { url, transcoded } = await quark.playbackUrl(key);
      const mimeType = transcoded && /\.m3u8(\?|$)/i.test(url) ? HLS : "video/mp4";
      // Quark does not state the lifetime of these URLs; assume it is short.
      return { url, mimeType, expiresAt: new Date(Date.now() + Math.min(ttlSec, 600) * 1000) };
    },
    async disconnect() {},
  };
}
