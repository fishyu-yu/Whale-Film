import { demoProvider } from "./demo";
import { quarkProvider } from "./quark";
import { s3Provider } from "./s3";
import { tvboxProvider } from "./tvbox";
import { ProviderError, type MediaProvider, type ProviderDefinition } from "./types";

// Register new providers here. Each one must satisfy the contract tests in
// src/server/providers/__tests__/contract.test.ts.
export const PROVIDERS = [demoProvider, s3Provider, quarkProvider, tvboxProvider] as unknown as ProviderDefinition[];

export function getProviderDefinition(id: string): ProviderDefinition {
  const def = PROVIDERS.find((p) => p.id === id);
  if (!def) throw new ProviderError(`Unknown provider: ${id}`, "CONFIG");
  return def;
}

export function instantiateProvider(
  id: string,
  input: {
    config: unknown;
    secrets: unknown;
    rootPath: string;
    onSecretsChange?: (secrets: unknown) => void | Promise<void>;
  },
): MediaProvider {
  const def = getProviderDefinition(id);
  const config = def.configSchema.safeParse(input.config ?? {});
  if (!config.success) throw new ProviderError(`Invalid ${def.displayName} settings`, "CONFIG");
  const secrets = def.secretsSchema.safeParse(input.secrets ?? {});
  if (!secrets.success) throw new ProviderError(`Missing or invalid ${def.displayName} credentials`, "CONFIG");
  return def.create({
    config: config.data,
    secrets: secrets.data,
    rootPath: input.rootPath,
    onSecretsChange: input.onSecretsChange,
  });
}
