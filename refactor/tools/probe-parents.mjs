const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(3000);
console.log(await page.evaluate(() => {
  const row = document.querySelectorAll('.shelf-section')[3].querySelector('.poster-row');
  const out = [];
  let n = row;
  while (n && out.length < 5) { out.push({ tag: n.tagName, cls: n.className, display: getComputedStyle(n).display, w: Math.round(n.getBoundingClientRect().width) }); n = n.parentElement; }
  return { out, sheetRules: [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].filter(r => r.selectorText && r.selectorText.includes('poster-row')).map(r => r.selectorText + ' {' + r.style.display + '}'); } catch { return []; } }).slice(0, 12) };
}));
await browser.close();
