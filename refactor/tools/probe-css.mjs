const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto('http://localhost:5180/comic', { waitUntil: 'load' });
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const sheets = [...document.styleSheets].map(s => ({ href: s.href, rules: (() => { try { return s.cssRules.length; } catch { return 'blocked'; } })() }));
  const row = document.querySelectorAll('.shelf-section')[3].querySelector('.poster-row');
  const matched = [];
  for (const s of document.styleSheets) { try { for (const r of s.cssRules) { if (r.selectorText && row.matches(r.selectorText)) matched.push({ sel: r.selectorText, display: r.style.display }); } } catch {} }
  return { sheets, matched };
}));
await browser.close();
