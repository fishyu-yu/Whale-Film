// Pure helpers for the sign-in / registration form (unit-tested).

// Placeholder origin for resolving `next`; never visited.
const SAME_SITE = "https://same-site.invalid";
// C0/C1 controls, DEL and backslashes. URL parsing strips tab/CR/LF, so
// "/\n/evil.example" would otherwise turn into "//evil.example".
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\\]/;

// Only allow same-site relative paths after sign-in: must start with a single
// "/", contain no control characters or backslashes, and still resolve to the
// same origin. Returns the normalised path, query and hash.
export function safeNext(next: string | null) {
  if (!next || !next.startsWith("/") || next.startsWith("//") || UNSAFE.test(next)) return "/";
  try {
    const url = new URL(next, SAME_SITE);
    if (url.origin !== SAME_SITE) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

// Better Auth returns English messages; show Chinese text per error code.
const AUTH_ERRORS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码错误",
  USER_ALREADY_EXISTS: "该邮箱已注册，请直接登录或换一个邮箱",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "该邮箱已注册，请直接登录或换一个邮箱",
  BANNED_USER: "该账户已被停用，如有疑问请联系管理员",
  PASSWORD_TOO_SHORT: "密码至少需要 8 位",
  PASSWORD_TOO_LONG: "密码过长",
  INVALID_EMAIL: "邮箱格式不正确",
  EMAIL_NOT_VERIFIED: "请先验证邮箱",
  FAILED_TO_CREATE_USER: "注册失败，请稍后重试",
};

export function authErrorMessage(error: { code?: string; status?: number }, mode: "login" | "register"): string {
  if (error.status === 429) return "尝试次数过多，请稍后再试";
  return (
    (error.code && AUTH_ERRORS[error.code]) || (mode === "login" ? "登录失败，请稍后重试" : "注册失败，请稍后重试")
  );
}
