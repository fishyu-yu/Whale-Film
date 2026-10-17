import { z } from "zod";
import { ProviderError, type MediaProvider, type ProviderDefinition } from "./types";

// QuarkProvider: extension point only (AUTHORIZATION_REQUIRED).
//
// Research (2026-10-17): Quark publishes an official agent skill that uses a
// "夸克开放平台 API" with a user-consent flow to operate the user's own drive,
// but we found no public developer documentation (app registration, OAuth
// endpoints, token lifetime) and no terms that allow a server to read an
// administrator's drive and stream its videos to the public, to many users or
// commercially. Existing open-source integrations (e.g. the OpenList quark
// driver) authenticate with a copied browser cookie against the private web
// API, which is not an authorised integration.
//
// CineFlow therefore ships this provider disabled. It must not be implemented
// with cookies, captured tokens, reverse-engineered endpoints, simulated
// logins, captcha bypass or client emulation. Once Quark grants written
// authorisation and documents the API:
//   1. implement `oauth` (ProviderOAuth) against the documented endpoints,
//   2. implement listFiles / getFileInfo / getPlaybackSource,
//   3. set capabilities.supported (and playback only if the API returns
//      browser-playable stream URLs, never share links), and
//   4. extend the contract tests. See docs/provider-contract.md.

const MESSAGE =
  "AUTHORIZATION_REQUIRED：夸克网盘尚无可用于服务器端读取与公开在线播放的官方授权接口。请先取得夸克开放平台的书面授权与正式 API 文档；在此之前请使用 S3 等已授权的来源。";

export const quarkProvider: ProviderDefinition<Record<string, never>, Record<string, never>> = {
  id: "quark",
  displayName: "夸克网盘（待官方授权）",
  description: "为夸克官方开放接口预留的扩展点。未取得授权前不可用，不会以 Cookie 或私有接口方式接入。",
  capabilities: {
    supported: false,
    listFiles: false,
    playback: false,
    expiringUrls: true,
    requiresCredentials: true,
    authorization: "oauth",
    authorizationRequired: true,
    note: MESSAGE,
  },
  fields: [],
  configSchema: z.object({}) as z.ZodType<Record<string, never>>,
  secretsSchema: z.object({}) as z.ZodType<Record<string, never>>,
  // oauth: intentionally undefined until an official, documented flow exists.
  create(): MediaProvider {
    const fail = async (): Promise<never> => {
      throw new ProviderError(MESSAGE, "AUTHORIZATION_REQUIRED");
    };
    return {
      getCapabilities: () => quarkProvider.capabilities,
      validateConnection: async () => ({ ok: false, unsupported: true, authorizationRequired: true, message: MESSAGE }),
      listFiles: fail,
      getFileInfo: fail,
      getPlaybackSource: fail,
      disconnect: async () => {},
    };
  },
};
