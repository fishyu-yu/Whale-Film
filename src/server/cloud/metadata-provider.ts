import "server-only";
import { getMetadataProvider, metadataProviders } from "../metadata/registry";
import { isUsable, type MetadataProvider } from "../metadata/types";
import { CloudError } from "./errors";

export const METADATA_PROVIDER_IDS = ["tmdb", "open-movies"] as const;

/** The requested metadata provider, or the first usable one. Provider ids are never free-form input. */
export function metadataProviderForUser(id?: string): MetadataProvider {
  if (id) {
    const provider = getMetadataProvider(id);
    return provider;
  }
  const usable = metadataProviders().find((p) => isUsable(p.status()));
  if (!usable) throw new CloudError("UNSUPPORTED", "元数据服务未配置，暂时无法搜索作品。");
  return usable;
}
