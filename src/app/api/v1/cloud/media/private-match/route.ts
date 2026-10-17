import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { body, json, run } from "@/server/cloud/api";
import { CloudError } from "@/server/cloud/errors";
import { METADATA_PROVIDER_IDS, metadataProviderForUser } from "@/server/cloud/metadata-provider";
import { matchOwnFilesToMetadata, matchOwnFilesToNewTitle } from "@/server/cloud/private-titles";
import { parseRef } from "@/server/metadata/types";

const input = z
  .object({
    fileIds: z.array(z.string().min(1).max(60)).min(1).max(200),
    // A metadata record ("movie:157336") from the search, or the parsed file name when omitted.
    provider: z.enum(METADATA_PROVIDER_IDS).optional(),
    ref: z.string().min(1).max(80).optional(),
    fromFileName: z.boolean().optional(),
  })
  .strict();

// Links the caller's files to a work that is not in the published catalog:
// creates (or reuses) a private title only they can see. If the catalog has the
// work already, the files are linked to the published title instead.
export async function POST(request: Request) {
  return run(request, async (actor) => {
    const data = await body(request, input);
    let result;
    if (data.ref) {
      const ref = parseRef(data.ref);
      if (!ref) throw new CloudError("BAD_REQUEST", "无效的元数据编号。");
      result = await matchOwnFilesToMetadata(db, actor, metadataProviderForUser(data.provider), ref, data.fileIds);
    } else if (data.fromFileName) {
      result = await matchOwnFilesToNewTitle(db, actor, data.fileIds);
    } else {
      throw new CloudError("BAD_REQUEST", "请选择元数据或按文件名创建。");
    }
    await audit(actor.id, "cloud.match.private", "Title", result.titleId, {
      kind: result.kind,
      created: result.created,
      files: result.linked,
    });
    return json(result);
  });
}
