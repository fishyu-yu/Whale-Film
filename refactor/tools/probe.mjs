const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('response', r => { if (!r.ok() && !r.url().includes('/api/auth/me')) console.log('BAD', r.status(), r.url().slice(0, 160)); });
page.on('requestfailed', r => console.log('FAILED', r.url().slice(0, 160), r.failure()?.errorText));
await page.goto(process.argv[2] || 'http://localhost:5174/movie/categories', { waitUntil: 'load' });
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => {
  const img = document.querySelector('.movie-grid img');
  const card = document.querySelector('.movie-grid .movie-card');
  return { img: img ? { src: img.getAttribute('src')?.slice(0, 100), complete: img.complete, natural: img.naturalWidth, rect: img.getBoundingClientRect().toJSON() } : null, cardRect: card?.getBoundingClientRect().toJSON() };
}));
await browser.close();
