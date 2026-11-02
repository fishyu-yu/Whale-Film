/* Verifies the admin console renders for an authenticated admin, using a throwaway copy DB. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const API = process.env.API || 'http://127.0.0.1:4334';
const WEB = process.env.WEB || 'http://localhost:5180';
const user = process.env.ADMIN_USER || 'admin';
const pass = process.env.ADMIN_PASSWORD || 'TempAdminPass12345';

const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const login = await page.request.post(API + '/api/auth/login', { data: { username: user, password: pass } });
console.log('login', login.status());
const cookies = await ctx.cookies();
console.log('cookies', cookies.map(c => c.name));
await page.goto(WEB + '/admin', { waitUntil: 'load' });
await page.waitForTimeout(2500);
const tabs = await page.locator('.admin-tabs button').count();
const text = await page.textContent('body');
console.log('admin tabs', tabs, '| works tab visible:', text.includes('作品管理'));
await page.screenshot({ path: 'refactor/vp-new-admin-authed.png' });
await browser.close();
