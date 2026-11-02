const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(process.argv[2] || 'http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(5000);
console.log(await page.evaluate(() => ({
  height: document.body.scrollHeight,
  shelves: [...document.querySelectorAll('.shelf-section')].map(s => ({ name: s.querySelector('h2')?.textContent, rows: s.querySelectorAll('.movie-card').length, hidden: s.hidden, rect: s.getBoundingClientRect().height })),
})));
await browser.close();
