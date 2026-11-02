const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(4000);
console.log(await page.evaluate(() => [...document.querySelectorAll('.shelf-section')].slice(0, 8).map(s => {
  const row = s.querySelector('.poster-row');
  const cards = [...s.querySelectorAll('.movie-card')].slice(0, 3);
  return { name: s.querySelector('h2')?.textContent, rowH: row?.getBoundingClientRect().height, rowScrollW: row?.scrollWidth, rowClientW: row?.clientWidth, cards: cards.map(c => ({ w: c.getBoundingClientRect().width, h: c.getBoundingClientRect().height })) };
})));
await browser.close();
