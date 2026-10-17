import type { MediaSource } from "@/generated/prisma/client";
import { decryptJson } from "../crypto";
import { instantiateProvider } from "../providers/registry";
import type { MediaProvider } from "../providers/types";

/** Builds the provider for a stored source, decrypting its credential in memory only. */
export function providerForSource(
  source: Pick<MediaSource, "provider" | "config" | "secrets" | "rootPath">,
): MediaProvider {
  return instantiateProvider(source.provider, {
    config: source.config,
    secrets: source.secrets ? decryptJson(source.secrets) : {},
    rootPath: source.rootPath,
  });
}
