import "server-only";
import { db } from "@/lib/db";
import { autoImportFromMetadata } from "../auto-import";
import { getBackupSettings } from "../settings";
import { metadataProviders } from "./providers";

/** Matches a source's still-unmatched files against online metadata (see auto-import.ts). Returns files mapped. */
export async function autoImportSource(sourceId: string): Promise<number> {
  if ((await getBackupSettings()).autoImport === false) return 0;
  const result = await autoImportFromMetadata(db, sourceId, await metadataProviders());
  return result.files;
}
