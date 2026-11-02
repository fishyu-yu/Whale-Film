/* Pixel diff with a deterministic first hero slide and identical viewport. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const { PNG } = require(PWC + '/lib/utilsBundle');
const [oldUrl, newUrl, label = 'page'] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));

async function capture(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(3500);
  await page.evaluate(async () => {
    const step = Math.round(innerHeight * 0.8);
    for (let y = 0; y < document.body.scrollHeight; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); }
    scrollTo(0, 0);
  });
  await page.waitForTimeout(1500);
  const shot = await page.screenshot({ fullPage: true });
  const h = await page.evaluate(() => document.body.scrollHeight);
  await ctx.close();
  return { buf: shot, height: h };
}

const a = await capture(oldUrl);
const b = await capture(newUrl);
const pa = PNG.sync.read(a.buf), pb = PNG.sync.read(b.buf);
const w = Math.min(pa.width, pb.width), h = Math.min(pa.height, pb.height);
let diff = 0;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = (y * pa.width + x) * 4, j = (y * pb.width + x) * 4;
  if (Math.abs(pa.data[i] - pb.data[j]) > 10 || Math.abs(pa.data[i + 1] - pb.data[j + 1]) > 10 || Math.abs(pa.data[i + 2] - pb.data[j + 2]) > 10) diff++;
}
console.log(`${label}: ${((diff / (w * h)) * 100).toFixed(3)}% differ | old h=${a.height} new h=${b.height} | compared ${w}x${h}`);
await browser.close();
