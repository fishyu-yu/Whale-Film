import { z } from "zod";
import { DEMO_FILES, type DemoFile } from "./demo-files";
import { ProviderError, type MediaProvider, type ProviderDefinition, type ProviderFile } from "./types";

function toProviderFile(f: DemoFile): ProviderFile {
  return { key: f.path, name: f.path.split("/").pop()!, path: f.path, size: f.size, mimeType: f.mimeType };
}

function within(path: string, root: string) {
  const prefix = root.replace(/^\/+|\/+$/g, "");
  return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
}

export const demoProvider: ProviderDefinition<Record<string, never>, Record<string, never>> = {
  id: "demo",
  displayName: "Demo (open movies)",
  description: "Openly licensed Blender open movies and public HLS test streams. Needs no credentials.",
  capabilities: {
    supported: true,
    listFiles: true,
    playback: true,
    expiringUrls: false,
    requiresCredentials: false,
  },
  fields: [],
  configSchema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  secretsSchema: z.object({}).strict() as z.ZodType<Record<string, never>>,
  create({ rootPath }): MediaProvider {
    const files = () => DEMO_FILES.filter((f) => within(f.path, rootPath));
    return {
      getCapabilities: () => demoProvider.capabilities,
      async validateConnection() {
        return { ok: true, message: `${files().length} demo files available` };
      },
      async listFiles(options) {
        const base = [rootPath, options?.path ?? ""].filter(Boolean).join("/");
        return DEMO_FILES.filter((f) => within(f.path, base))
          .filter((f) => options?.recursive !== false || !f.path.slice(base.length + 1).includes("/"))
          .map(toProviderFile);
      },
      async getFileInfo(key) {
        const f = files().find((x) => x.path === key);
        return f ? toProviderFile(f) : null;
      },
      async getPlaybackSource(key) {
        const f = files().find((x) => x.path === key);
        if (!f) throw new ProviderError(`Demo file not found: ${key}`, "NOT_FOUND");
        return { url: f.url, mimeType: f.mimeType };
      },
      async disconnect() {},
    };
  },
};

export function demoFileCredit(key: string): DemoFile | undefined {
  return DEMO_FILES.find((f) => f.path === key);
}
