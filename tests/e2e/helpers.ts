import { expect, type Page } from "@playwright/test";

export const ADMIN_STATE = "playwright/.auth/admin.json";
export const VIEWER_STATE = "playwright/.auth/viewer.json";

export function uniqueEmail(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@cineflow.test`;
}

export async function register(page: Page, email: string, password = "e2e-Password-123", next = "/") {
  await page.goto(`/register?next=${encodeURIComponent(next)}`);
  await page.getByLabel("昵称").fill("E2E Viewer");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "注册" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/register"));
}

export async function login(page: Page, email: string, password: string, next = "/") {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

/** Waits until the page's <video> has actually advanced playback. */
export async function expectPlaying(page: Page, minSeconds = 1) {
  await expect
    .poll(async () => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0), { timeout: 45_000 })
    .toBeGreaterThan(minSeconds);
}
