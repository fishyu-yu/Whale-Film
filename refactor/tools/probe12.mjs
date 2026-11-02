const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => {
  const out = [];
  for (const s of [...document.querySelectorAll('.shelf-section')].slice(0, 12)) {
    const row = s.querySelector('.poster-row');
    out.push({ n: s.querySelector('h2')?.textContent, cards: s.querySelectorAll('.movie-card').length, rowH: row?.offsetHeight, inner: row?.innerHTML.slice(0, 120) });
  }
  return out;
}));
await browser.close();
