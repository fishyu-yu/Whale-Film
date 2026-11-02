const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(2000);
await page.evaluate(() => window.scrollTo(0, 3000));
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const shelves = [...document.querySelectorAll('.shelf-section')];
  const idx = shelves.findIndex(s => s.querySelector('h2')?.textContent === '科幻');
  return { cards: shelves[idx].querySelectorAll('.movie-card').length, html: shelves[idx].querySelector('.poster-row')?.innerHTML.slice(0, 200) };
}));
await browser.close();
