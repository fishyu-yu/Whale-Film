import type { z } from "zod";

// The media provider contract. See docs/provider-contract.md.

export type ProviderCapabilities = {
  /** false when the provider cannot be used at all (e.g. no authorised API). */
  supported: boolean;
  listFiles: boolean;
  /** Implements `listFolders` (folder picker for sync folders). */
  folders?: boolean;
  /** Returns URLs a browser can play directly (not share pages or downloads). */
  playback: boolean;
  /** Playback URLs expire and must be refreshed by the client. */
  expiringUrls: boolean;
  requiresCredentials: boolean;
  /**
   * How an administrator authorises the connection: none, server-side
   * credentials (encrypted at rest), or an official OAuth flow. Never a
   * password or browser cookie pasted into a form.
   */
  authorization: "none" | "credentials" | "oauth";
  /** Set when the provider cannot work until an external authorisation exists. */
  authorizationRequired?: boolean;
  /** Human-readable note shown in the admin UI. */
  note?: string;
};

export type ProviderFile = {
  /** Stable, provider-specific identifier (object key, file id). */
  key: string;
  name: string;
  /** Display path relative to the source root, using "/" separators. */
  path: string;
  size?: number;
  mimeType?: string;
  modifiedAt?: Date;
  /** Provider folder id or prefix that contains the file. */
  folderId?: string;
};

export type PlaybackSource = {
  url: string;
  mimeType: string;
  expiresAt?: Date;
};

export type ConnectionResult =
  | { ok: true; message?: string }
  | { ok: false; unsupported?: boolean; authorizationRequired?: boolean; message: string };

export type ListFilesOptions = {
  /** Path relative to the source root. Defaults to the root. */
  path?: string;
  recursive?: boolean;
  /** Opaque cursor from a previous page's `nextCursor`. */
  cursor?: string;
  /** Upper bound of files per page (providers may return fewer). */
  pageSize?: number;
};

export type FilePage = {
  files: ProviderFile[];
  /** Absent or null on the last page. */
  nextCursor?: string | null;
};

/** A folder of the connected drive, for the folder picker. */
export type ProviderFolder = {
  /** Stable provider id of the folder. */
  id: string;
  name: string;
  /** "/"-separated path from the drive root. */
  path: string;
  hasChildren?: boolean;
};

/** Account plan and quota as reported by the provider's official API. */
export type ProviderEntitlement = {
  tier: string;
  expiresAt?: Date | null;
  capacityBytes?: number | null;
  usedBytes?: number | null;
  /** Highest resolution the provider officially allows for playback, e.g. "2160p". */
  maxResolution?: string | null;
};

export interface MediaProvider {
  getCapabilities(): ProviderCapabilities;
  validateConnection(): Promise<ConnectionResult>;
  /** Optional: membership / quota from an official API. Absent = cannot be verified. */
  getEntitlement?(): Promise<ProviderEntitlement>;
  /**
   * Optional: immediate sub-folders of `parentPath` ("" = root), sorted by
   * name. Present only when `capabilities.folders` is true.
   */
  listFolders?(options?: { parentPath?: string }): Promise<ProviderFolder[]>;
  /** One page of video files; call again with `nextCursor` until it is empty. */
  listFiles(options?: ListFilesOptions): Promise<FilePage>;
  getFileInfo(key: string): Promise<ProviderFile | null>;
  getPlaybackSource(key: string, options: { ttlSec: number }): Promise<PlaybackSource>;
  /** Releases resources / revokes tokens held by this instance. */
  disconnect(): Promise<void>;
}

/** Collects every page (tests, small sources). Sync uses the pages directly. */
export async function listAllFiles(provider: MediaProvider, options: Omit<ListFilesOptions, "cursor"> = {}) {
  const out: ProviderFile[] = [];
  let cursor: string | undefined;
  do {
    const page = await provider.listFiles({ ...options, cursor });
    out.push(...page.files);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

export type ProviderField = {
  name: string;
  label: string;
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
  help?: string;
};

export type ProviderContext<C, S> = {
  config: C;
  secrets: S;
  rootPath: string;
};

/**
 * Extension point for providers with an official OAuth authorisation flow.
 * Implement only against documented, authorised endpoints.
 */
export interface ProviderOAuth<S> {
  authorizeUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<S>;
  revoke?(secrets: S): Promise<void>;
}

export interface ProviderDefinition<C = Record<string, unknown>, S = Record<string, unknown>> {
  id: string;
  displayName: string;
  description: string;
  /** Not offered in the administrator's "add source" form (created by a connect flow instead). */
  hidden?: boolean;
  capabilities: ProviderCapabilities;
  fields: ProviderField[];
  configSchema: z.ZodType<C>;
  secretsSchema: z.ZodType<S>;
  oauth?: ProviderOAuth<S>;
  create(ctx: ProviderContext<C, S>): MediaProvider;
}

export type ProviderErrorCode = "NOT_FOUND" | "UNSUPPORTED" | "AUTH" | "AUTHORIZATION_REQUIRED" | "UPSTREAM" | "CONFIG";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: ProviderErrorCode,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** Errors worth retrying (network / upstream). Auth and configuration errors are not. */
export const isRetryable = (err: unknown) => !(err instanceof ProviderError) || err.code === "UPSTREAM";

/** Provider-neutral view of an indexed file, as shown in the admin UI and used by playback. */
export type MediaFileInfo = {
  providerType: string;
  connectionId: string;
  remoteFileId: string;
  name: string;
  size: number | null;
  mimeType: string | null;
  path: string;
  folderId: string | null;
  available: boolean;
  lastSyncedAt: Date;
};

export function toMediaFileInfo(
  file: {
    sourceId: string;
    fileKey: string;
    name: string;
    size: bigint | null;
    mimeType: string | null;
    path: string;
    folderId: string | null;
    missing: boolean;
    lastSeenAt: Date;
  },
  providerType: string,
): MediaFileInfo {
  return {
    providerType,
    connectionId: file.sourceId,
    remoteFileId: file.fileKey,
    name: file.name,
    size: file.size != null ? Number(file.size) : null,
    mimeType: file.mimeType,
    path: file.path,
    folderId: file.folderId,
    available: !file.missing,
    lastSyncedAt: file.lastSeenAt,
  };
}

export const VIDEO_EXTENSIONS: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  m3u8: "application/vnd.apple.mpegurl",
};

export function mimeFromName(name: string): string | undefined {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return VIDEO_EXTENSIONS[ext];
}

/** Parent folder of a "/"-separated path ("" for the root). */
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
