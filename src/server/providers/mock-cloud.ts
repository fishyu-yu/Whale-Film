import { z } from "zod";
import { mockCloudEnabled } from "../cloud/mock-env";
import { demoProvider } from "./demo";
import { ProviderError, type MediaProvider, type ProviderDefinition } from "./types";

// "Mock cloud drive": the media provider behind MockAuthProvider connections.
// It serves the openly licensed demo files through the same folder / file /
// playback contract a real drive uses, so the whole cloud pipeline can be
// exercised without an external account. It is a stand-in only: it proves
// nothing about any real drive, and it refuses to run in production.

const NOT_ENABLED = "测试模拟云盘仅在开发环境启用（CLOUD_MOCK_AUTH=true）。";

export const mockCloudProvider: ProviderDefinition<Record<string, never>, { mockToken?: string }> = {
  id: "mock-cloud",
  displayName: "测试模拟云盘",
  description: "开发与测试用的模拟云盘（内容为公开授权的样例影片）。不是真实网盘，生产环境不可用。",
  hidden: true,
  capabilities: {
    get supported() {
      return mockCloudEnabled();
    },
    listFiles: true,
    folders: true,
    playback: true,
    expiringUrls: false,
    requiresCredentials: false,
    authorization: "none",
    note: "测试模拟",
  },
  fields: [],
  configSchema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  secretsSchema: z.object({ mockToken: z.string().optional() }),
  create(ctx): MediaProvider {
    const inner = demoProvider.create({ config: {}, secrets: {}, rootPath: ctx.rootPath });
    const guard = async <T>(run: () => Promise<T>): Promise<T> => {
      if (!mockCloudEnabled()) throw new ProviderError(NOT_ENABLED, "UNSUPPORTED");
      return run();
    };
    return {
      getCapabilities: () => mockCloudProvider.capabilities,
      validateConnection: async () =>
        mockCloudEnabled()
          ? { ok: true, message: "测试模拟账户" }
          : { ok: false, unsupported: true, message: NOT_ENABLED },
      listFolders: (o) => guard(() => inner.listFolders!(o)),
      listFiles: (o) => guard(() => inner.listFiles(o)),
      getFileInfo: (k) => guard(() => inner.getFileInfo(k)),
      getPlaybackSource: (k, o) => guard(() => inner.getPlaybackSource(k, o)),
      disconnect: async () => {},
    };
  },
};
