import "server-only";
import { db } from "@/lib/db";
import type { MediaSource } from "@/generated/prisma/client";
import { decryptJson, encryptJson } from "./crypto";
import { instantiateProvider } from "./providers/registry";
import type { MediaProvider } from "./providers/types";

export function providerFor(
  source: Pick<MediaSource, "provider" | "config" | "secrets" | "rootPath"> & Partial<Pick<MediaSource, "id">>,
): MediaProvider {
  return instantiateProvider(source.provider, {
    config: source.config,
    secrets: source.secrets ? decryptJson(source.secrets) : {},
    rootPath: source.rootPath,
    // Rotating tokens (Quark refresh token) are written back encrypted.
    onSecretsChange: source.id
      ? async (secrets) => {
          await db.mediaSource.update({ where: { id: source.id }, data: { secrets: encryptJson(secrets) } });
        }
      : undefined,
  });
}

/** Runs validateConnection() and stores the result on the source. */
export async function validateSource(sourceId: string) {
  const source = await db.mediaSource.findUniqueOrThrow({ where: { id: sourceId } });
  let status: "CONNECTED" | "ERROR" | "UNSUPPORTED" | "AUTHORIZATION_REQUIRED" = "ERROR";
  let message: string | undefined;
  try {
    const provider = providerFor(source);
    const res = await provider.validateConnection();
    await provider.disconnect();
    status = res.ok
      ? "CONNECTED"
      : res.authorizationRequired
        ? "AUTHORIZATION_REQUIRED"
        : res.unsupported
          ? "UNSUPPORTED"
          : "ERROR";
    message = res.message;
  } catch (err) {
    message = (err as Error).message;
  }
  return db.mediaSource.update({
    where: { id: sourceId },
    data: { status, statusMessage: message ?? null, lastValidatedAt: new Date() },
  });
}
