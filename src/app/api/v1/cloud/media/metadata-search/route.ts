import { z } from "zod";
import { db } from "@/lib/db";
import { body, json, run } from "@/server/cloud/api";
import { METADATA_PROVIDER_IDS, metadataProviderForUser } from "@/server/cloud/metadata-provider";
import { searchMetadataForOwnFile } from "@/server/cloud/private-titles";

const input = z
  .object({
    fileId: z.string().min(1).max(60),
    query: z.string().max(100).optional(),
    year: z.number().int().min(1888).max(2100).optional(),
    provider: z.enum(METADATA_PROVIDER_IDS).optional(),
  })
  .strict();

// Metadata records (TMDB / open catalog) that one of the caller's files could belong to,
// marking the ones the published catalog already has.
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const { fileId, query, year, provider } = await body(request, input);
    return json(await searchMetadataForOwnFile(db, actor, metadataProviderForUser(provider), fileId, { query, year }));
  });
}
