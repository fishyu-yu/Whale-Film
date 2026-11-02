const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', m => console.log('LOG', m.text().slice(0, 200)));
page.on('pageerror', e => console.log('ERR', e.message.slice(0, 300)));
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(2500);
console.log('scrollH', await page.evaluate(() => document.body.scrollHeight));
await page.evaluate(() => window.scrollTo(0, 3500));
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const shelves = [...document.querySelectorAll('.shelf-section')];
  const i = shelves.findIndex(s => s.querySelector('h2')?.textContent === '科幻');
  return { i, cards: shelves[i]?.querySelectorAll('.movie-card').length, loaded: shelves.map(s => s.querySelectorAll('.movie-card:not(.skeleton-card)').length).filter(Boolean).length };
}));
await browser.close();
