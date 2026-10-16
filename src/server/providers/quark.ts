import { z } from "zod";
import { ProviderError, type MediaProvider, type ProviderDefinition } from "./types";

// QuarkProvider: extension point only.
//
// As of 2026-10 we could not find a publicly documented, generally available
// Quark Drive (夸克网盘) developer API with terms that allow a server to read a
// drive and serve its videos to the public. Existing open-source integrations
// (e.g. the OpenList quark driver) authenticate with a copied browser Cookie
// against the private web API, which is not an authorised integration.
//
// CineFlow therefore ships this provider in the UNSUPPORTED state. It must not
// be implemented with cookies, reverse-engineered endpoints or client
// emulation. If Quark grants official API access, implement the methods below
// against that API and flip `supported` to true. See docs/provider-contract.md.

const UNSUPPORTED =
  "Quark Drive has no authorised public API for server-side playback. Configure a different provider (Demo or S3).";

export const quarkProvider: ProviderDefinition<Record<string, never>, Record<string, never>> = {
  id: "quark",
  displayName: "Quark Drive (not available)",
  description: "Reserved for an officially authorised Quark Drive API. Not functional.",
  capabilities: {
    supported: false,
    listFiles: false,
    playback: false,
    expiringUrls: true,
    requiresCredentials: true,
    note: UNSUPPORTED,
  },
  fields: [],
  configSchema: z.object({}) as z.ZodType<Record<string, never>>,
  secretsSchema: z.object({}) as z.ZodType<Record<string, never>>,
  create(): MediaProvider {
    const fail = async (): Promise<never> => {
      throw new ProviderError(UNSUPPORTED, "UNSUPPORTED");
    };
    return {
      getCapabilities: () => quarkProvider.capabilities,
      validateConnection: async () => ({ ok: false, unsupported: true, message: UNSUPPORTED }),
      listFiles: fail,
      getFileInfo: fail,
      getPlaybackSource: fail,
      disconnect: async () => {},
    };
  },
};
