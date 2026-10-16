import type { z } from "zod";

// The media provider contract. See docs/provider-contract.md.

export type ProviderCapabilities = {
  /** false when the provider cannot be used at all (e.g. no authorised API). */
  supported: boolean;
  listFiles: boolean;
  playback: boolean;
  /** Playback URLs expire and must be refreshed by the client. */
  expiringUrls: boolean;
  requiresCredentials: boolean;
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
};

export type PlaybackSource = {
  url: string;
  mimeType: string;
  expiresAt?: Date;
};

export type ConnectionResult =
  | { ok: true; message?: string }
  | { ok: false; unsupported?: boolean; message: string };

export type ListFilesOptions = {
  /** Path relative to the source root. Defaults to the root. */
  path?: string;
  recursive?: boolean;
};

export interface MediaProvider {
  getCapabilities(): ProviderCapabilities;
  validateConnection(): Promise<ConnectionResult>;
  listFiles(options?: ListFilesOptions): Promise<ProviderFile[]>;
  getFileInfo(key: string): Promise<ProviderFile | null>;
  getPlaybackSource(key: string, options: { ttlSec: number }): Promise<PlaybackSource>;
  /** Releases resources / revokes tokens held by this instance. */
  disconnect(): Promise<void>;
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

export interface ProviderDefinition<C = Record<string, unknown>, S = Record<string, unknown>> {
  id: string;
  displayName: string;
  description: string;
  capabilities: ProviderCapabilities;
  fields: ProviderField[];
  configSchema: z.ZodType<C>;
  secretsSchema: z.ZodType<S>;
  create(ctx: ProviderContext<C, S>): MediaProvider;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "UNSUPPORTED" | "AUTH" | "UPSTREAM" | "CONFIG",
  ) {
    super(message);
    this.name = "ProviderError";
  }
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
