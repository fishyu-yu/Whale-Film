import { expect, test } from "@playwright/test";
import { expectPlaying, register, uniqueEmail, VIEWER_STATE } from "./helpers";

test("mouse wheel scrolls pages, filter rows and modal contents", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  for (const [path, ready] of [
    ["/", "#shelf-tv"],
    ["/library", "#movie-grid .movie-card"],
    ["/title/interstellar-2014", "#detail-title"],
  ]) {
    await page.goto(path);
    await expect(page.locator(ready).first()).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight))
      .toBeGreaterThan(100);
    await page.mouse.move(1200, 400);
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before + 50);
  }

  await page.goto("/library");
  const genres = page.locator("#genre-options");
  await genres.hover();
  await page.mouse.wheel(400, 0);
  await expect.poll(() => genres.evaluate((row) => row.scrollLeft)).toBeGreaterThan(50);

  await page.goto("/");
  await page.locator("#shelf-tv .poster-link").first().click();
  const dialog = page.locator("dialog#detail-dialog[open]");
  await expect(dialog).toBeVisible();
  const background = await page.evaluate(() => window.scrollY);
  await dialog.hover({ position: { x: 100, y: 100 } });
  // End the preceding page/filter wheel gesture before scrolling the modal.
  await page.waitForTimeout(500);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(50);
  // End the wheel gesture before moving between separate scroll containers.
  await page.waitForTimeout(500);
  await page.mouse.move(10, 300);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.scrollY)).toBe(background);

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden");
  const restored = await page.evaluate(() => window.scrollY);
  await page.mouse.move(1200, 400);
  await page.waitForTimeout(500);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(restored + 50);
});

test("home shows the spotlight and the 映集 shelves", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#spotlight #hero-detail")).toBeVisible();
  await expect(
    page
      .locator("#shelf-movie")
      .getByRole("link", { name: /星际穿越/ })
      .first(),
  ).toBeVisible();
  await expect(
    page
      .locator("#shelf-tv")
      .getByRole("link", { name: /绝命毒师/ })
      .first(),
  ).toBeVisible();
  await expect(
    page
      .locator("#shelf-anime")
      .getByRole("link", { name: /千与千寻/ })
      .first(),
  ).toBeVisible();
  // Old routes redirect into the library.
  await page.goto("/series");
  await expect(page).toHaveURL(/\/library\?channel=tv/);
});

test("library filters, sorting and search", async ({ page }) => {
  await page.goto("/library?channel=anime");
  const grid = page.locator("#movie-grid");
  await expect(grid.getByRole("link", { name: /大雄兔/ }).first()).toBeVisible();
  await expect(grid.getByRole("link", { name: /绝命毒师/ })).toHaveCount(0);

  await page.goto("/library?q=steel");
  await expect(grid.getByRole("link", { name: /钢铁之泪/ }).first()).toBeVisible();
  await expect(page.locator("#library-title")).toContainText("搜索结果");

  await page.goto("/library?year=2000");
  await expect(page.locator("#results-count")).toContainText("片库");
  await expect(grid.getByRole("link", { name: /星际穿越/ })).toHaveCount(0);

  // The custom year input follows presets and the reset link.
  await page.goto("/library");
  const customYear = page.locator("#custom-year");
  await customYear.fill("2021");
  await expect(page).toHaveURL(/year=2021/);
  await page.locator("#year-presets").getByRole("link", { name: "2010", exact: true }).click();
  await expect(page).toHaveURL(/year=2010/);
  await expect(customYear).toHaveValue("2010");
  await page.locator("#reset-filters").click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(customYear).toHaveValue("");

  await page.goto("/library");
  await page.locator("#search").fill("诺兰");
  await expect(page).toHaveURL(/q=%E8%AF%BA%E5%85%B0/);
  await expect(grid.getByRole("link", { name: /星际穿越/ }).first()).toBeVisible();
});

test("detail opens as a dialog and closes back to the list", async ({ page }) => {
  await page.goto("/");
  await page.locator("#shelf-tv .poster-link").first().click();
  const dialog = page.locator("dialog#detail-dialog[open]");
  await expect(dialog.locator("#detail-title")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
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
  await expect(page.getByRole("link", { name: /继续播放/ })).toBeVisible();
  await page.getByRole("link", { name: /继续播放/ }).click();
  await expect
    .poll(() => page.evaluate(() => document.querySelector("video")?.currentTime ?? 0))
    .toBeGreaterThanOrEqual(Math.floor(saved) - 1);

  await page.goto("/title/sintel-2010");
  const saved2 = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/title/sintel-2010"));
  await page.getByRole("button", { name: /收藏/ }).click();
  await saved2;
  await expect(page.getByRole("button", { name: /已收藏/ })).toBeVisible();
  await page.goto("/favorites");
  await expect(
    page
      .locator("#movie-grid")
      .getByRole("link", { name: /辛特尔/ })
      .first(),
  ).toBeVisible();

  await page.goto("/history");
  await expect(page.locator(".movie-card", { hasText: "辛特尔" }).first()).toBeVisible();
  await page.goto("/");
  await expect(
    page
      .locator("#shelf-history")
      .getByRole("link", { name: /辛特尔/ })
      .first(),
  ).toBeVisible();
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

  test("titles without media cannot be played", async ({ page }) => {
    await page.goto("/title/interstellar-2014");
    await expect(page.locator("#play-btn")).toBeDisabled();
    await expect(page.locator(".watch-note")).toContainText("暂未上线");
  });

  test("non-admins cannot open the admin area", async ({ page }) => {
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/$/);
  });
});

test("catalog API mirrors the original catalog.json format", async ({ request }) => {
  const res = await request.get("/api/v1/catalog");
  expect(res.ok()).toBe(true);
  const body = await res.json();
  expect(body.version).toBe(1);
  const interstellar = body.items.find((i: { title: string }) => i.title === "星际穿越");
  expect(interstellar).toMatchObject({ id: "movie:157336", channel: "movie", poster: "/media/tt0816692-poster.jpg" });
  const generated = await request.get(
    body.items.find((i: { poster: string }) => i.poster.startsWith("/api/poster/")).poster,
  );
  expect(generated.headers()["content-type"]).toContain("image/svg+xml");
});
