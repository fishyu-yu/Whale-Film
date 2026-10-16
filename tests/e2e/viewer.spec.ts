import { expect, test } from "@playwright/test";
import { expectPlaying, register, uniqueEmail, VIEWER_STATE } from "./helpers";

test("catalog pages render published demo titles", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "最新上线" })).toBeVisible();
  await page.goto("/movies");
  await expect(page.getByRole("link", { name: /辛特尔/ }).first()).toBeVisible();
  await page.goto("/series");
  await expect(page.getByRole("link", { name: /Caminandes/ }).first()).toBeVisible();
  await page.goto("/anime");
  await expect(page.getByRole("link", { name: /大雄兔/ }).first()).toBeVisible();
  await page.goto("/search?q=steel");
  await expect(page.getByRole("link", { name: /钢铁之泪/ }).first()).toBeVisible();
});

test("watching requires sign-in", async ({ page }) => {
  await page.goto("/watch/sintel-2010");
  await expect(page).toHaveURL(/\/login\?next=%2Fwatch%2Fsintel-2010/);
});

test("viewer can play, resume, favourite and see history", async ({ page }) => {
  await register(page, uniqueEmail("viewer"), undefined, "/watch/sintel-2010");
  await expect(page).toHaveURL(/\/watch\/sintel-2010/);
  await expectPlaying(page, 8);

  // Force a progress save, then leave and come back: playback resumes.
  const saved = await page.evaluate(() => document.querySelector("video")!.currentTime);
  await page.evaluate(() => document.querySelector("video")!.pause());
  await page.waitForResponse((r) => r.url().endsWith("/api/progress") && r.status() === 204);
  await page.goto("/title/sintel-2010");
  await expect(page.getByRole("link", { name: "继续播放" })).toBeVisible();
  await page.getByRole("link", { name: "继续播放" }).click();
  await expect
    .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0))
    .toBeGreaterThanOrEqual(Math.floor(saved) - 1);

  await page.goto("/title/sintel-2010");
  const saved2 = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/title/sintel-2010"));
  await page.getByRole("button", { name: "收藏" }).click();
  await saved2;
  await expect(page.getByRole("button", { name: "已收藏" })).toBeVisible();
  await page.goto("/favorites");
  await expect(page.getByRole("link", { name: /辛特尔/ })).toBeVisible();

  await page.goto("/history");
  await expect(page.locator("li", { hasText: "辛特尔" }).first()).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "继续观看" })).toBeVisible();
});

test.describe("signed-in viewer", () => {
  test.use({ storageState: VIEWER_STATE });

  test("series episodes are selectable and play", async ({ page }) => {
    await page.goto("/title/caminandes-2013");
    await expect(page.getByRole("heading", { name: "第 1 季" })).toBeVisible();
    await page.getByRole("link", { name: /Gran Dillama/ }).click();
    await expect(page.getByRole("heading", { name: /S1E2/ })).toBeVisible();
    await expectPlaying(page, 1);
  });

  test("non-admins cannot open the admin area", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/$/);
  });
});
