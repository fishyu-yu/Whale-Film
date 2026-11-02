const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(2000);
await page.evaluate(() => window.scrollTo(0, 3000));
await page.waitForTimeout(1500);
console.log(await page.evaluate(() => {
  const nodes = [...document.querySelectorAll('[data-shelf-genre]')];
  const pending = nodes.filter(n => n.querySelector('.skeleton-card')).slice(0, 6);
  return { scrollY, vh: innerHeight, pending: pending.map(n => [n.dataset.genre, Math.round(n.getBoundingClientRect().top), Math.round(n.getBoundingClientRect().bottom)]) };
}));
await browser.close();
