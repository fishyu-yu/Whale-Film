import { z } from "zod";
import { DEMO_FILES, type DemoFile } from "./demo-files";
import { folderOf, ProviderError, type MediaProvider, type ProviderDefinition, type ProviderFile } from "./types";

function toProviderFile(f: DemoFile): ProviderFile {
  return {
    key: f.path,
    name: f.path.split("/").pop()!,
    path: f.path,
    size: f.size,
    mimeType: f.mimeType,
    folderId: folderOf(f.path),
  };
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
    folders: true,
    playback: true,
    expiringUrls: false,
    requiresCredentials: false,
    authorization: "none",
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
      async listFolders(options) {
        const parent = [rootPath, options?.parentPath ?? ""]
          .filter(Boolean)
          .join("/")
          .replace(/^\/+|\/+$/g, "");
        const prefix = parent ? `${parent}/` : "";
        const names = new Map<string, boolean>();
        for (const f of files()) {
          if (!f.path.startsWith(prefix)) continue;
          const rest = f.path.slice(prefix.length).split("/");
          if (rest.length < 2) continue; // a file directly in the parent
          names.set(rest[0], names.get(rest[0]) || rest.length > 2);
        }
        return [...names]
          .map(([name, hasChildren]) => ({ id: `${prefix}${name}`, name, path: `${prefix}${name}`, hasChildren }))
          .sort((a, b) => a.name.localeCompare(b.name));
      },
      async listFiles(options) {
        const base = [rootPath, options?.path ?? ""].filter(Boolean).join("/");
        const all = DEMO_FILES.filter((f) => within(f.path, base))
          .filter((f) => options?.recursive !== false || !f.path.slice(base.length + 1).includes("/"))
          .map(toProviderFile);
        // Cursor = offset into the stable list.
        const start = Number(options?.cursor ?? 0) || 0;
        const size = Math.max(1, options?.pageSize ?? 500);
        const end = start + size;
        return { files: all.slice(start, end), nextCursor: end < all.length ? String(end) : null };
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
