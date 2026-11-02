const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/movie/categories', { waitUntil: 'load' });
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const imgs = [...document.querySelectorAll('.movie-grid img')].slice(0, 3);
  return imgs.map(i => ({ src: i.getAttribute('src'), hidden: i.hidden, natural: i.naturalWidth, display: getComputedStyle(i).display, loading: i.loading }));
}));
await browser.close();
