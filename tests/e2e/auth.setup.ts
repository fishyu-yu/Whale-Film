import { test as setup } from "@playwright/test";
import { ADMIN_STATE, login, register, uniqueEmail, VIEWER_STATE } from "./helpers";

// Better Auth rate-limits sign-in/sign-up (3 per 10s) in production, so the
// suite signs in once here and the specs reuse the stored sessions.

setup("admin session", async ({ page }) => {
  setup.skip(!process.env.SEED_ADMIN_EMAIL || !process.env.SEED_ADMIN_PASSWORD, "admin credentials not set");
  await login(page, process.env.SEED_ADMIN_EMAIL!, process.env.SEED_ADMIN_PASSWORD!, "/admin");
  await page.context().storageState({ path: ADMIN_STATE });
});

setup("viewer session", async ({ page }) => {
  await register(page, uniqueEmail("viewer-shared"));
  await page.context().storageState({ path: VIEWER_STATE });
});
