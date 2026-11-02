const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5180/movie/categories', { waitUntil: 'load' });
await page.waitForSelector('.movie-grid .movie-card');
await page.evaluate(() => window.scrollTo(0, 1200));
await page.waitForTimeout(400);
await page.evaluate(() => {
  window.__log = [];
  for (const t of ['pointerdown', 'mousedown', 'click', 'focusin', 'hashchange']) {
    window.addEventListener(t, (e) => window.__log.push([t, scrollY, Math.round(performance.now()), e.target?.tagName]), true);
  }
  window.addEventListener('scroll', () => window.__log.push(['scroll', scrollY, Math.round(performance.now())]), true);
});
const box = await page.locator('.movie-grid .movie-card a').first().boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + 100);
await page.mouse.down();
await page.mouse.up();
await page.waitForTimeout(500);
console.log(await page.evaluate(() => window.__log.slice(0, 12)));
await browser.close();
