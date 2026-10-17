// Folder picker and sync folders of a connection. Framework-agnostic.
//
// Every call first proves the actor may manage the connection, then talks to
// the provider with that connection's own credential. A folder is only stored
// after the provider confirms it exists under its parent.
import type { PrismaClient } from "@/generated/prisma/client";
import { type Actor } from "./access";
import { loadManageable } from "./connections";
import { CloudError } from "./errors";
import { normalizeExcludes, normalizeFolderPath } from "./folders-core";
import { providerForSource } from "./provider-factory";

type Db = PrismaClient;

export const MAX_SYNC_ROOTS = 20;
export const ROOT_FOLDER_ID = "__root__";

export type FolderEntry = { id: string; name: string; path: string; hasChildren: boolean; selected: boolean };

async function providerOf(db: Db, sourceId: string) {
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  const provider = providerForSource(source);
  if (!provider.listFolders || !provider.getCapabilities().folders) {
    await provider.disconnect();
    throw new CloudError("UNSUPPORTED", "该提供方不支持浏览目录。");
  }
  return provider;
}

/** Sub-folders of `parentPath` ("" = root), optionally filtered by name. */
export async function browseFolders(
  db: Db,
  actor: Actor,
  sourceId: string,
  input: { parentPath?: string; query?: string } = {},
): Promise<FolderEntry[]> {
  await loadManageable(db, actor, sourceId);
  const parentPath = normalizeFolderPath(input.parentPath ?? "");
  const provider = await providerOf(db, sourceId);
  try {
    const [folders, roots] = await Promise.all([
      provider.listFolders!({ parentPath }),
      db.cloudSyncRoot.findMany({ where: { sourceId }, select: { remoteFolderId: true } }),
    ]);
    const selected = new Set(roots.map((r) => r.remoteFolderId));
    const q = input.query?.trim().toLowerCase();
    return folders
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .map((f) => ({
        id: f.id,
        name: f.name,
        path: f.path,
        hasChildren: !!f.hasChildren,
        selected: selected.has(f.id),
      }));
  } finally {
    await provider.disconnect();
  }
}

export type SyncRootView = {
  id: string;
  remoteFolderId: string;
  folderName: string;
  folderPath: string;
  recursive: boolean;
  enabled: boolean;
  excludes: string[];
  lastSyncedAt: string | null;
};

type RootRow = {
  id: string;
  remoteFolderId: string;
  folderName: string;
  folderPath: string;
  recursive: boolean;
  enabled: boolean;
  excludes: string[];
  lastSyncedAt: Date | null;
};

const toRootView = (r: RootRow): SyncRootView => ({
  id: r.id,
  remoteFolderId: r.remoteFolderId,
  folderName: r.folderName,
  folderPath: r.folderPath,
  recursive: r.recursive,
  enabled: r.enabled,
  excludes: r.excludes,
  lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
});

export async function listSyncRoots(db: Db, actor: Actor, sourceId: string): Promise<SyncRootView[]> {
  await loadManageable(db, actor, sourceId);
  const rows = await db.cloudSyncRoot.findMany({ where: { sourceId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return rows.map(toRootView);
}

export async function addSyncRoot(
  db: Db,
  actor: Actor,
  sourceId: string,
  input: { folderPath: string; recursive?: boolean; excludes?: string[] },
): Promise<SyncRootView> {
  await loadManageable(db, actor, sourceId);
  const folderPath = normalizeFolderPath(input.folderPath);
  const excludes = normalizeExcludes(input.excludes ?? []);
  if ((await db.cloudSyncRoot.count({ where: { sourceId } })) >= MAX_SYNC_ROOTS) {
    throw new CloudError("BAD_REQUEST", `每个账户最多选择 ${MAX_SYNC_ROOTS} 个同步目录。`);
  }

  let folder: { id: string; name: string; path: string };
  if (folderPath === "") {
    folder = { id: ROOT_FOLDER_ID, name: "根目录", path: "" };
  } else {
    // The provider must confirm the folder exists below its parent.
    const provider = await providerOf(db, sourceId);
    try {
      const parent = folderPath.split("/").slice(0, -1).join("/");
      const found = (await provider.listFolders!({ parentPath: parent })).find((f) => f.path === folderPath);
      if (!found) throw new CloudError("NOT_FOUND", "该目录在网盘中不存在。");
      folder = found;
    } finally {
      await provider.disconnect();
    }
  }

  const row = await db.cloudSyncRoot.upsert({
    where: { sourceId_remoteFolderId: { sourceId, remoteFolderId: folder.id } },
    create: {
      sourceId,
      remoteFolderId: folder.id,
      folderName: folder.name,
      folderPath: folder.path,
      recursive: input.recursive ?? true,
      excludes,
    },
    update: { recursive: input.recursive ?? true, excludes, enabled: true },
  });
  return toRootView(row);
}

export async function updateSyncRoot(
  db: Db,
  actor: Actor,
  sourceId: string,
  rootId: string,
  patch: { recursive?: boolean; enabled?: boolean; excludes?: string[] },
): Promise<SyncRootView> {
  await loadManageable(db, actor, sourceId);
  // The root must belong to the connection named in the URL.
  const existing = await db.cloudSyncRoot.findFirst({ where: { id: rootId, sourceId }, select: { id: true } });
  if (!existing) throw new CloudError("NOT_FOUND", "同步目录不存在。");
  const row = await db.cloudSyncRoot.update({
    where: { id: rootId },
    data: {
      ...(patch.recursive !== undefined ? { recursive: patch.recursive } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.excludes !== undefined ? { excludes: normalizeExcludes(patch.excludes) } : {}),
    },
  });
  return toRootView(row);
}

export async function removeSyncRoot(db: Db, actor: Actor, sourceId: string, rootId: string) {
  await loadManageable(db, actor, sourceId);
  const res = await db.cloudSyncRoot.deleteMany({ where: { id: rootId, sourceId } });
  if (res.count === 0) throw new CloudError("NOT_FOUND", "同步目录不存在。");
}
