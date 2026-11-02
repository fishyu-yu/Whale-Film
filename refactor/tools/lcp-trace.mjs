const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await page.addInitScript(() => {
  window.__l = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__l.push({ t: Math.round(e.startTime), size: e.size, url: e.url, el: e.element?.tagName + '.' + (e.element?.className || '') }); }).observe({ type: 'largest-contentful-paint', buffered: true });
});
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => window.__l.slice(-4)));
await browser.close();
