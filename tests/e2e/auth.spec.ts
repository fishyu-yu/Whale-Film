import { expect, test } from "@playwright/test";
import { uniqueEmail } from "./helpers";

// Production rate-limits sign-in/sign-up to 3 requests per 10 s per client.
// This spec makes exactly 3 such requests and waits for a fresh window before
// and after, so it never trips the limit for itself or the following specs.
const RATE_WINDOW_MS = 11_000;

test("register, sign out, wrong password, sign in with redirect", async ({ page }) => {
  test.setTimeout(90_000);
  await page.waitForTimeout(RATE_WINDOW_MS);
  const email = uniqueEmail("auth");
  const password = "Auth-e2e-pass-123";

  // 1. register -> signed in, account menu shows the nickname
  await page.goto("/register");
  await page.getByLabel("昵称").fill("登录测试");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "注册" }).click();
  const menuButton = page.getByRole("button", { name: "账户菜单" });
  await expect(menuButton).toHaveText("登录测试");

  // 2. sign out from the account menu
  await menuButton.click();
  await page.getByRole("menuitem", { name: "退出登录" }).click();
  await expect(page.locator("a.login-btn")).toBeVisible();

  // 3. wrong password -> Chinese error, stays on the form
  await page.goto("/login?next=%2Fhistory");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码").fill("wrong-password-1");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "邮箱或密码错误" })).toBeVisible();
  await expect(page).toHaveURL(/\/login/);

  // 4. correct password -> back to the requested page, session survives a reload
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await page.reload();
  await expect(page.getByRole("button", { name: "账户菜单" })).toBeVisible();

  await page.waitForTimeout(RATE_WINDOW_MS);
});

test("registration validates input", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("昵称").fill("x");
  await page.getByLabel("邮箱").fill(uniqueEmail("short"));
  await page.getByLabel("密码").fill("123");
  await page.getByRole("button", { name: "注册" }).click();
  // The browser blocks submission (minLength=8); no request is sent.
  expect(await page.getByLabel("密码").evaluate((el: HTMLInputElement) => el.checkValidity())).toBe(false);
  await expect(page).toHaveURL(/\/register/);
});

test("login ignores unsafe next targets", async ({ page }) => {
  // The form keeps an accepted `next` on its register link; no sign-in request is sent.
  const registerLink = page.locator(".auth-card a[href^='/register']");
  await page.goto("/login?next=%2Fhistory");
  await expect(registerLink).toHaveAttribute("href", "/register?next=%2Fhistory");
  for (const next of [
    "/\n/redirect-proof.invalid",
    "/\t/redirect-proof.invalid",
    String.raw`/\redirect-proof.invalid`,
  ]) {
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await expect(registerLink).toHaveAttribute("href", "/register");
  }
});
