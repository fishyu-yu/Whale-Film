/* Crops the same band from both screenshots for side-by-side inspection. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const [url, out, y = '820', h = '520'] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
const page = await ctx.newPage();
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(3500);
await page.evaluate(yy => scrollTo(0, yy), Number(y));
await page.waitForTimeout(1500);
await page.screenshot({ path: out });
await browser.close();
