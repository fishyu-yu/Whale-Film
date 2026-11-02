/* Screenshot helper for the new app. Usage: node refactor/tools/shot.mjs <url> <out.png> [desktop|mobile] [waitMs] */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const [url, out, vpName = 'desktop', wait = '2500'] = process.argv.slice(2);
const vp = vpName === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext({ viewport: vp, isMobile: vpName === 'mobile', hasTouch: vpName === 'mobile', deviceScaleFactor: 1, colorScheme: 'dark' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 300)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)); });
await page.goto(url, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(Number(wait));
/* Walk the page so lazy images load before the full-page screenshot. */
await page.evaluate(async () => {
  const step = Math.round(window.innerHeight * 0.8);
  for (let y = 0; y < document.body.scrollHeight; y += step) {
    window.scrollTo(0, y);
    await new Promise(r => setTimeout(r, 120));
  }
  window.scrollTo(0, 0);
});
await page.waitForTimeout(1200);
await page.screenshot({ path: out, fullPage: true });
console.log('saved', out, 'errors:', errors.length ? JSON.stringify(errors.slice(0, 5), null, 1) : 'none');
await browser.close();
