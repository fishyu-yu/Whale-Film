// Account authorisation by QR code.
//
// A CloudAuthProvider wraps one *official* authorisation mechanism: it gives
// the user a QR code, tells us when it was scanned and confirmed on the
// provider's own screen, and hands back the credential the provider issued.
// Implementations must only call documented, authorised endpoints.
//
//   quark  BLOCKED_BY_EXTERNAL_AUTHORIZATION — no official third-party QR / OAuth
//          documentation or commercial terms exist; nothing is called.
//   mock   development and tests only (CLOUD_MOCK_AUTH=true, never production);
//          every QR payload and account is labelled "测试模拟".
import { randomBytes } from "node:crypto";
import { mockCloudEnabled } from "./mock-env";

export type AuthAvailability =
  | { available: true; simulated?: boolean }
  | { available: false; reason: "BLOCKED_BY_EXTERNAL_AUTHORIZATION" | "DISABLED"; message: string };

export type AuthStartResult = {
  /** Content to render as a QR code. */
  qrPayload: string;
  ttlSec: number;
  /** Provider-side session state; stored encrypted, never sent to the browser. */
  state: Record<string, unknown>;
};

export type AuthPollResult =
  | { status: "WAITING" | "SCANNED" | "CONFIRMING" | "EXPIRED" | "CANCELLED" }
  | { status: "FAILED"; error: string }
  | {
      status: "SUCCESS";
      account: { id: string; displayName: string };
      /** Credential issued by the provider (stored encrypted, never returned). */
      secrets: Record<string, unknown>;
      credentialExpiresAt?: Date;
    };

export interface CloudAuthProvider {
  id: string;
  displayName: string;
  /** Id of the MediaProvider that serves files for connections made with this flow. */
  mediaProvider: string;
  availability(): AuthAvailability;
  start(): Promise<AuthStartResult>;
  poll(state: Record<string, unknown>): Promise<AuthPollResult>;
  cancel?(state: Record<string, unknown>): Promise<void>;
  /** Revokes an issued credential at the provider when a connection is removed. */
  revoke?(secrets: Record<string, unknown>): Promise<void>;
}

// ---------------------------------------------------------------- quark

const QUARK_BLOCKED =
  "BLOCKED_BY_EXTERNAL_AUTHORIZATION：夸克尚未提供可供第三方使用的官方扫码 / OAuth 授权文档与商业条款。在取得书面授权前，Whale-Film 不会调用任何私有接口，也不会读取网页 Cookie。";

export const quarkAuthProvider: CloudAuthProvider = {
  id: "quark",
  displayName: "夸克网盘",
  mediaProvider: "quark",
  availability: () => ({ available: false, reason: "BLOCKED_BY_EXTERNAL_AUTHORIZATION", message: QUARK_BLOCKED }),
  async start() {
    throw new Error(QUARK_BLOCKED);
  },
  async poll() {
    return { status: "FAILED", error: QUARK_BLOCKED };
  },
};

// ---------------------------------------------------------------- mock

export type MockStep = "scan" | "confirm";

/** Progress of the simulated phone, advanced by the development-only mock endpoint. */
export function applyMockStep(state: Record<string, unknown>, step: MockStep): Record<string, unknown> {
  const current = state.step === "confirmed" ? 2 : state.step === "scanned" ? 1 : 0;
  const next = step === "scan" ? 1 : 2;
  return next > current ? { ...state, step: step === "scan" ? "scanned" : "confirmed" } : state;
}

export const mockAuthProvider: CloudAuthProvider = {
  id: "mock",
  displayName: "测试模拟云盘",
  mediaProvider: "mock-cloud",
  availability: () =>
    mockCloudEnabled()
      ? { available: true, simulated: true }
      : { available: false, reason: "DISABLED", message: "测试模拟授权仅在开发环境启用（CLOUD_MOCK_AUTH=true）。" },
  async start() {
    const nonce = randomBytes(12).toString("base64url");
    return {
      qrPayload: `whale-film-mock-auth:${nonce}（测试模拟，不是真实授权）`,
      ttlSec: 120,
      state: { nonce, step: "waiting" },
    };
  },
  async poll(state) {
    if (!mockCloudEnabled()) return { status: "FAILED", error: "测试模拟授权未启用" };
    if (state.step === "confirmed") {
      return {
        status: "SUCCESS",
        account: { id: `mock-${String(state.nonce).slice(0, 8)}`, displayName: "测试模拟账户" },
        secrets: { mockToken: randomBytes(16).toString("hex") },
        credentialExpiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      };
    }
    return { status: state.step === "scanned" ? "SCANNED" : "WAITING" };
  },
};

export const AUTH_PROVIDERS: CloudAuthProvider[] = [quarkAuthProvider, mockAuthProvider];

export function getAuthProvider(id: string): CloudAuthProvider | undefined {
  return AUTH_PROVIDERS.find((p) => p.id === id);
}

/** What the UI may show: Quark always (with its real blocked status), the mock only when enabled. */
export function listAuthProviders() {
  return AUTH_PROVIDERS.filter((p) => p.id !== "mock" || mockCloudEnabled()).map((p) => ({
    id: p.id,
    displayName: p.displayName,
    availability: p.availability(),
  }));
}
