const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(4000);
console.log(await page.evaluate(() => {
  const shelves = [...document.querySelectorAll('.shelf-section')];
  return { count: shelves.length, withCards: shelves.filter(s => s.querySelector('.movie-card')).length, bodyH: document.body.scrollHeight, first: shelves.slice(0,6).map(s => [s.querySelector('h2')?.textContent, s.querySelectorAll('.movie-card').length]) };
}));
await browser.close();
