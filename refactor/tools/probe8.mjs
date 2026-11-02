const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:4321/comic', { waitUntil: 'load' });
await page.waitForTimeout(6000);
console.log(await page.evaluate(() => {
  const shelves = [...document.querySelectorAll('#comic-results .shelf-section, .home-shelves .shelf-section')];
  const rows = [...document.querySelectorAll('#comic-results .poster-row')];
  const visible = shelves.filter(s => !s.hidden && s.getBoundingClientRect().height > 0);
  return { shelves: shelves.length, rows: rows.length, withCards: rows.filter(r => r.querySelector('.movie-card')).length, visibleShelves: visible.length, bodyH: document.body.scrollHeight };
}));
await browser.close();
