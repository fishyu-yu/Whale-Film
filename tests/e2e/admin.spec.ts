import { expect, test, type Page } from "@playwright/test";
import { ADMIN_STATE, expectPlaying } from "./helpers";

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD;

test.skip(!ADMIN_EMAIL || !ADMIN_PASSWORD, "SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set");
test.describe.configure({ mode: "serial" });

async function createMovieFor(page: Page, name: string, filePath: string) {
  await page.goto("/admin/titles/new");
  await page.getByLabel("名称 *").fill(name);
  await page.getByLabel("年份").fill("2026");
  await page.getByLabel("版权与来源说明").fill("E2E test title");
  await page.getByRole("button", { name: "创建" }).click();
  await page.waitForURL((u) => /^\/admin\/titles\/(?!new$)[^/]+$/.test(u.pathname));
  const titleUrl = page.url();

  await page.goto(`/admin/files?q=${encodeURIComponent(filePath)}`);
  const row = page.locator("div.space-y-2.p-3", { hasText: filePath });
  await row.getByLabel("关联到").selectOption({ label: `${name} (2026)` });
  await row.getByRole("button", { name: "保存" }).click();
  await expect(row.getByRole("link", { name })).toBeVisible();

  await page.goto(titleUrl);
  await page.getByRole("button", { name: "发布" }).click();
  await expect(page.getByRole("button", { name: "下架" })).toBeVisible();
  return titleUrl;
}

async function deleteTitle(page: Page, titleUrl: string) {
  await page.goto(titleUrl);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.waitForURL(/\/admin\/titles$/);
  // The title must really be gone (test data must not leak into the catalog).
  // (A streamed page cannot change its status after notFound(), so check the list.)
  const id = titleUrl.split("/").pop()!;
  await page.goto("/admin/titles?q=E2E");
  await expect(page.locator(`a[href="/admin/titles/${id}"]`)).toHaveCount(0);
}

test.use({ storageState: ADMIN_STATE });

test.beforeEach(async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin$/);
});

test("dashboard, users and audit pages load", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "概览" })).toBeVisible();
  await expect(page.getByText("已发布作品")).toBeVisible();
  await page.goto("/admin/users");
  await expect(page.getByText(ADMIN_EMAIL!)).toBeVisible();
  await page.goto("/admin/audit");
  await expect(page.getByRole("heading", { name: "操作日志" })).toBeVisible();
});

test("demo source validates and syncs", async ({ page }) => {
  await page.goto("/admin/sources");
  await page.getByRole("link", { name: /Demo/ }).click();
  await page.getByRole("button", { name: "验证连接" }).click();
  await expect(page.getByText("已连接").first()).toBeVisible();
  const newestJob = page.locator("[data-job-id]").first();
  const before = await newestJob.getAttribute("data-job-id");
  await page.getByRole("button", { name: "同步并自动匹配" }).click();
  // A new job appears at the top and the page refreshes itself until it finishes.
  await expect.poll(() => newestJob.getAttribute("data-job-id"), { timeout: 30_000 }).not.toBe(before);
  await expect(newestJob).toHaveAttribute("data-job-status", "SUCCEEDED", { timeout: 30_000 });
  await page.goto("/admin/sync");
  await expect(page.getByText("成功").first()).toBeVisible();
});

test("quark source is offered with QR-code login", async ({ page }) => {
  await page.goto("/admin/sources/new?provider=quark");
  await expect(page.getByText("当前不可用")).toHaveCount(0);
  await expect(page.getByText("非官方接入").first()).toBeVisible();
});

test("broken file shows a playback error with retry", async ({ page }) => {
  const url = await createMovieFor(page, `E2E Broken ${Date.now()}`, "Test/Broken.Stream.Playback.Failure.Test.webm");
  const slug = await page.getByRole("link", { name: "查看前台" }).getAttribute("href");
  await page.goto(slug!.replace("/title/", "/watch/"));
  await expect(page.getByRole("alert").filter({ hasText: "视频加载失败" })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await deleteTitle(page, url);
});

test("HLS stream plays through hls.js", async ({ page }) => {
  const h264 = await page.evaluate(() =>
    window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"'),
  );
  test.skip(!h264, "This browser build has no H.264 support (Playwright Chromium); HLS test streams are H.264");
  const url = await createMovieFor(page, `E2E HLS ${Date.now()}`, "Test/Mux.HLS.Test.Stream.m3u8");
  const slug = await page.getByRole("link", { name: "查看前台" }).getAttribute("href");
  await page.goto(slug!.replace("/title/", "/watch/"));
  await expectPlaying(page, 2);
  await deleteTitle(page, url);
});
