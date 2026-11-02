const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5174/comic', { waitUntil: 'load' });
await page.waitForTimeout(5000);
console.log(await page.evaluate(() => {
  const main = document.querySelector('main');
  const kids = [...main.children].map(k => ({ tag: k.tagName, cls: k.className, top: k.offsetTop, h: k.offsetHeight }));
  const last = [...document.querySelectorAll('.shelf-section')].at(-1);
  return { mainKids: kids, lastShelf: { name: last?.querySelector('h2')?.textContent, top: last?.offsetTop, h: last?.offsetHeight }, total: document.querySelectorAll('.shelf-section').length };
}));
await browser.close();
