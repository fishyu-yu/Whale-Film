import "server-only";
import { db } from "@/lib/db";
import { providerForSource } from "./cloud/provider-factory";

export const providerFor = providerForSource;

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
