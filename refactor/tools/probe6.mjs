const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(4000);
console.log(await page.evaluate(() => {
  const out = [];
  for (const s of [...document.querySelectorAll('.shelf-section')].slice(0, 40)) {
    out.push({ name: s.querySelector('h2')?.textContent, top: s.offsetTop, h: s.offsetHeight, marginBottom: getComputedStyle(s).marginBottom, display: getComputedStyle(s).display });
  }
  return { bodyH: document.body.scrollHeight, htmlH: document.documentElement.scrollHeight, mainH: document.querySelector('main')?.offsetHeight, out };
}));
await browser.close();
