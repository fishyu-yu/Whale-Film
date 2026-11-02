const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', m => { if (m.type() === 'error') console.log('ERR', m.text().slice(0, 200)); });
await page.goto('http://localhost:5180/movie/categories', { waitUntil: 'load' });
await page.waitForSelector('.movie-grid .movie-card');
await page.evaluate(() => window.scrollTo(0, 1200));
await page.waitForTimeout(500);
console.log('state before click', await page.evaluate(() => ({ y: scrollY, s: history.state })));
await page.click('.movie-grid .movie-card a');
await page.waitForTimeout(500);
console.log('state in detail', await page.evaluate(() => ({ y: scrollY, s: history.state, len: history.length })));
await page.goBack();
for (const t of [100, 300, 800, 1500, 2500]) {
  await page.waitForTimeout(t === 100 ? 100 : 300);
  console.log('t', t, await page.evaluate(() => ({ y: scrollY, h: document.body.scrollHeight, s: history.state })));
}
await browser.close();
