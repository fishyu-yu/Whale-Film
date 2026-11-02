const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(1500);
console.log(await page.evaluate(() => {
  const shelves = [...document.querySelectorAll('.shelf-section')];
  const idx = shelves.findIndex(s => s.querySelector('h2')?.textContent === '科幻');
  const s = shelves[idx];
  const r = s.getBoundingClientRect();
  return { idx, top: s.offsetTop, rectTop: r.top, rectBottom: r.bottom, viewport: innerHeight, cards: s.querySelectorAll('.movie-card').length, observer: typeof IntersectionObserver };
}));
await browser.close();
