import { describe, expect, it } from "vitest";
import { authErrorMessage, safeNext } from "../auth-messages";

describe("safeNext", () => {
  it("keeps same-site paths", () => {
    expect(safeNext("/history")).toBe("/history");
    expect(safeNext("/watch/sintel-2010?e=1")).toBe("/watch/sintel-2010?e=1");
    expect(safeNext("/library?genre=%E5%8A%A8%E7%94%BB#top")).toBe("/library?genre=%E5%8A%A8%E7%94%BB#top");
  });
  it("rejects control characters and backslashes", () => {
    for (const bad of [
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/\t/evil.example",
      "/\u0000/evil.example",
      "/\u007f/evil.example",
      "/\u0085/evil.example",
      "/history\n",
      String.raw`/history\..\..\x`,
      String.raw`/\/evil.example`,
    ]) {
      expect(safeNext(bad)).toBe("/");
    }
  });
  it("rejects external and protocol-relative targets", () => {
    for (const bad of [
      "//evil.example",
      String.raw`/\evil.example`,
      "https://evil.example",
      "javascript:alert(1)",
      "",
      null,
    ]) {
      expect(safeNext(bad)).toBe("/");
    }
  });
});

describe("authErrorMessage", () => {
  it("translates Better Auth error codes", () => {
    expect(authErrorMessage({ code: "INVALID_EMAIL_OR_PASSWORD" }, "login")).toBe("邮箱或密码错误");
    expect(authErrorMessage({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, "register")).toContain("已注册");
    expect(authErrorMessage({ code: "BANNED_USER" }, "login")).toContain("停用");
  });
  it("reports rate limiting and falls back to a generic message", () => {
    expect(authErrorMessage({ status: 429 }, "login")).toBe("尝试次数过多，请稍后再试");
    expect(authErrorMessage({ code: "SOMETHING_NEW" }, "register")).toBe("注册失败，请稍后重试");
  });
});
