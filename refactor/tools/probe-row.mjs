const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => {
  const shelf = document.querySelectorAll('.shelf-section')[3];
  const row = shelf.querySelector('.poster-row');
  const cards = [...row.querySelectorAll('.movie-card')].slice(0, 3);
  return {
    rowH: row.getBoundingClientRect().height,
    rowClass: row.className,
    rowDisplay: getComputedStyle(row).display,
    rowFlex: getComputedStyle(row).flexDirection,
    rowW: row.getBoundingClientRect().width,
    cards: cards.map(c => ({ cls: c.className, w: c.getBoundingClientRect().width, h: c.getBoundingClientRect().height, flex: getComputedStyle(c).flex, width: getComputedStyle(c).width })),
    count: row.querySelectorAll('.movie-card').length,
  };
}));
await browser.close();
