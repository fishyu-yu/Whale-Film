const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await page.addInitScript(() => {
  window.__trace = [];
  const snap = () => {
    const rows = [...document.querySelectorAll('.shelf-section')].slice(0, 6).map(s => Math.round(s.getBoundingClientRect().height));
    window.__trace.push({ t: Math.round(performance.now()), body: document.body.scrollHeight, rows });
  };
  document.addEventListener('DOMContentLoaded', () => { snap(); setInterval(snap, 120); setTimeout(() => clearInterval(window.__t), 3000); });
});
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(3500);
console.log(JSON.stringify(await page.evaluate(() => window.__trace), null, 0));
await browser.close();
