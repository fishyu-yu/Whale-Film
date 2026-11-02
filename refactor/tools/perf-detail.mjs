const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await page.addInitScript(() => {
  window.__shifts = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shifts.push({ value: e.value, t: e.startTime, sources: (e.sources || []).map(s => s.node?.className || s.node?.tagName) }); }).observe({ type: 'layout-shift', buffered: true });
  window.__lcp = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp.push({ t: e.startTime, size: e.size, tag: e.element?.tagName, cls: e.element?.className }); }).observe({ type: 'largest-contentful-paint', buffered: true });
});
await page.goto(process.argv[2] || 'http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(3500);
console.log(JSON.stringify(await page.evaluate(() => ({ shifts: window.__shifts.slice(0, 8), lcp: window.__lcp.slice(-3) })), null, 1));
await browser.close();
