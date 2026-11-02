/* Viewport-only screenshots (first screen) for layout comparison. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const [url, out, vpName = 'desktop', wait = '3000', scrollY = '0'] = process.argv.slice(2);
const vp = vpName === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext({ viewport: vp, isMobile: vpName === 'mobile', hasTouch: vpName === 'mobile', deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await ctx.newPage();
await page.goto(url, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(Number(wait));
if (Number(scrollY)) { await page.evaluate(y => window.scrollTo(0, y), Number(scrollY)); await page.waitForTimeout(1200); }
await page.screenshot({ path: out });
console.log('saved', out);
await browser.close();
