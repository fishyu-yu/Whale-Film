import { afterEach, describe, expect, it } from "vitest";
import {
  applyMockStep,
  getAuthProvider,
  listAuthProviders,
  mockAuthProvider,
  quarkAuthProvider,
} from "../auth-provider";

const env = process.env as Record<string, string | undefined>;
const original = { mock: env.CLOUD_MOCK_AUTH, node: env.NODE_ENV };
afterEach(() => {
  env.NODE_ENV = original.node;
  if (original.mock === undefined) delete env.CLOUD_MOCK_AUTH;
  else env.CLOUD_MOCK_AUTH = original.mock;
});

describe("QuarkAuthProvider", () => {
  it("stays blocked: no QR code, no pretend success", async () => {
    const a = quarkAuthProvider.availability();
    expect(a.available).toBe(false);
    if (!a.available) {
      expect(a.reason).toBe("BLOCKED_BY_EXTERNAL_AUTHORIZATION");
      expect(a.message).toContain("BLOCKED_BY_EXTERNAL_AUTHORIZATION");
    }
    await expect(quarkAuthProvider.start()).rejects.toThrow();
    expect(await quarkAuthProvider.poll({})).toMatchObject({ status: "FAILED" });
  });
});

describe("MockAuthProvider", () => {
  it("is unavailable unless CLOUD_MOCK_AUTH=true", () => {
    delete env.CLOUD_MOCK_AUTH;
    expect(mockAuthProvider.availability().available).toBe(false);
    expect(listAuthProviders().map((p) => p.id)).toEqual(["quark"]);
  });

  it("can never be enabled in production", () => {
    env.CLOUD_MOCK_AUTH = "true";
    env.NODE_ENV = "production";
    expect(mockAuthProvider.availability().available).toBe(false);
  });

  it("walks waiting, scanned, confirmed and labels itself as a simulation", async () => {
    env.CLOUD_MOCK_AUTH = "true";
    expect(mockAuthProvider.availability()).toEqual({ available: true, simulated: true });
    const started = await mockAuthProvider.start();
    expect(started.qrPayload).toContain("测试模拟");
    expect(await mockAuthProvider.poll(started.state)).toEqual({ status: "WAITING" });
    const scanned = applyMockStep(started.state, "scan");
    expect(await mockAuthProvider.poll(scanned)).toEqual({ status: "SCANNED" });
    const confirmed = applyMockStep(scanned, "confirm");
    const done = await mockAuthProvider.poll(confirmed);
    expect(done.status).toBe("SUCCESS");
    if (done.status === "SUCCESS") {
      expect(done.account.displayName).toBe("测试模拟账户");
      expect(typeof done.secrets.mockToken).toBe("string");
    }
  });

  it("never moves backwards", () => {
    const confirmed = applyMockStep({ step: "waiting" }, "confirm");
    expect(applyMockStep(confirmed, "scan")).toBe(confirmed);
  });

  it("is looked up by id", () => {
    expect(getAuthProvider("quark")).toBe(quarkAuthProvider);
    expect(getAuthProvider("nope")).toBeUndefined();
  });
});
