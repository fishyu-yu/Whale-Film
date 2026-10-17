import { expect, test, type Page } from "@playwright/test";
import { ADMIN_STATE, expectPlaying } from "./helpers";

// Metadata → media → playback chain with the bundled "open-movies" metadata
// provider (CC-licensed Blender films, no third-party licence needed) and the
// seeded Demo source. Real TMDB calls are not exercised here: they need a
// token and a commercial agreement (see docs/testing.md).

test.skip(!process.env.SEED_ADMIN_EMAIL || !process.env.SEED_ADMIN_PASSWORD, "SEED_ADMIN_* not set");
test.describe.configure({ mode: "serial" });
test.use({ storageState: ADMIN_STATE });

async function titleIdByName(page: Page, name: string) {
  await page.goto(`/admin/titles?q=${encodeURIComponent(name)}`);
  const href = await page.getByRole("link", { name, exact: true }).first().getAttribute("href");
  return href!.split("/").pop()!;
}

test("metadata page reports provider licence state", async ({ page }) => {
  await page.goto("/admin/metadata");
  await expect(page.getByRole("heading", { name: "影视元数据" })).toBeVisible();
  // TMDB is either unconfigured, blocked pending a commercial licence, or in development mode.
  await expect(page.getByText(/未配置|等待商业授权|开发模式|可用/).first()).toBeVisible();
  await page.goto("/admin/providers");
  await expect(page.locator('[data-provider="quark"]').getByText("需要官方授权")).toBeVisible();
});

test("search, preview and import a draft from the open-movies provider", async ({ page }) => {
  await page.goto("/admin/metadata?provider=open-movies&q=spring&kind=movie");
  const card = page.getByTestId("metadata-results").getByRole("link", { name: /春/ });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByText("重复检查")).toBeVisible();
  // The seeded "春" (Spring) is offered as a likely duplicate before importing.
  await expect(page.getByText("可能是同一作品")).toBeVisible();
  await page.getByRole("button", { name: "导入资料" }).click();
  await page.waitForURL(/\/admin\/titles\/[^/]+$/);
  await expect(page.getByText("开放电影资料（Blender）").first()).toBeVisible();
  await expect(page.getByText("草稿").first()).toBeVisible();

  // Importing again does not create a second title: the preview reports it as imported.
  const importedUrl = page.url();
  await page.goto("/admin/metadata/open-movies/movie/spring");
  await expect(page.getByText("已导入")).toBeVisible();
  await expect(page.getByRole("button", { name: "导入资料" })).toHaveCount(0);

  await page.goto(importedUrl);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.waitForURL(/\/admin\/titles$/);
});

test("link an existing title, protect admin edits, then play it", async ({ page }) => {
  const id = await titleIdByName(page, "大象之梦");
  await page.goto(`/admin/metadata/open-movies/movie/elephants-dream?titleId=${id}`);
  await page.getByRole("button", { name: "关联并应用所选字段" }).click();
  await page.waitForURL(new RegExp(`/admin/titles/${id}$`));
  await expect(page.getByRole("button", { name: "从元数据更新" })).toBeVisible();

  // An edit to a linked title becomes a field override that syncs keep.
  const overview = page.getByRole("textbox", { name: "简介" });
  const original = await overview.inputValue();
  await overview.fill(`${original}（E2E 编辑）`);
  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(page.getByText("已保存")).toBeVisible();
  await page.reload();
  const overrides = page.locator("form", { has: page.getByRole("button", { name: "恢复同步" }) });
  await expect(overrides.getByText("简介")).toBeVisible();

  await page.getByRole("button", { name: "从元数据更新" }).click();
  await expect(page.getByText(/保留 1 个手动修改/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "简介" })).toHaveValue(`${original}（E2E 编辑）`);

  // Releasing the override restores the provider value.
  page.once("dialog", (d) => d.accept());
  await overrides.getByRole("button", { name: "恢复同步" }).click();
  await expect(page.getByRole("textbox", { name: "简介" })).toHaveValue(original);

  // The published title still plays through a playback session, and progress is saved.
  await page.goto("/watch/elephants-dream-2006");
  await expectPlaying(page, 2);
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/progress") && r.status() === 204);
  await page.evaluate(() => document.querySelector("video")?.pause());
  await saved;

  // Restore the seed state.
  await page.goto(`/admin/titles/${id}`);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "取消关联" }).click();
  await expect(page.getByRole("link", { name: /搜索 TMDB/ })).toBeVisible();
});

test("playback API returns explicit error codes", async ({ page }) => {
  const res = await page.request.post("/api/playback", { data: { titleId: "does-not-exist" } });
  expect(res.status()).toBe(404);
  expect(await res.json()).toMatchObject({ error: "MEDIA_NOT_FOUND" });
  const anon = await page.request.fetch("/api/stream/not-a-token");
  expect(anon.status()).toBe(403);
  expect(await anon.json()).toMatchObject({ error: "AUTHORIZATION_REQUIRED" });
});

test("match review lists unidentified files", async ({ page }) => {
  await page.goto("/admin/matching");
  await expect(page.getByRole("heading", { name: "匹配审核" })).toBeVisible();
  await expect(page.getByTestId("match-group").filter({ hasText: "Mux.HLS.Test.Stream" })).toBeVisible();
});
