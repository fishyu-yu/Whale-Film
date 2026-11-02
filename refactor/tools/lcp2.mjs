const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const ph = document.querySelector('.cover-placeholder');
  const cs = ph ? getComputedStyle(ph) : null;
  return { exists: !!ph, rect: ph?.getBoundingClientRect().toJSON(), display: cs?.display, opacity: cs?.opacity, zIndex: cs?.zIndex, parent: ph?.parentElement?.className };
}));
await browser.close();
