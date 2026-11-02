const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto('http://localhost:5181/movie', { waitUntil: 'load' });
/* Log in from the page origin so the HttpOnly cookie belongs to this host. */
const status = await page.evaluate(async () => {
  const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'TempAdminPass12345' }) });
  return r.status;
});
console.log('login', status);
await page.goto('http://localhost:5181/admin', { waitUntil: 'load' });
await page.waitForTimeout(2500);
const tabs = await page.locator('.admin-tabs button').count();
const text = await page.textContent('body');
console.log('admin tabs', tabs, '| movies table rows:', await page.locator('.movies-table tbody tr').count(), '| users tab:', text.includes('用户管理'));
await page.screenshot({ path: 'refactor/vp-new-admin-authed.png' });
await browser.close();
