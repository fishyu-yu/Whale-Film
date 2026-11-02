/* Row-band diff: which vertical bands differ, to locate layout offsets. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const { PNG } = require(PWC + '/lib/utilsBundle');
const [oldUrl, newUrl] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const cap = async (url) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const p = await ctx.newPage();
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForTimeout(3000);
  await p.evaluate(async () => { const step = Math.round(innerHeight * 0.8); for (let y = 0; y < document.body.scrollHeight; y += step) { scrollTo(0, y); await new Promise(r => setTimeout(r, 150)); } scrollTo(0, 0); });
  await p.waitForTimeout(2000);
  const buf = await p.screenshot({ fullPage: true });
  const info = await p.evaluate(() => [...document.querySelectorAll('section, footer')].slice(0, 12).map(s => ({ tag: s.tagName, cls: s.className, top: Math.round(s.getBoundingClientRect().top + scrollY), h: Math.round(s.getBoundingClientRect().height) })));
  await ctx.close();
  return { buf, info };
};
const a = await cap(oldUrl), b = await cap(newUrl);
const pa = PNG.sync.read(a.buf), pb = PNG.sync.read(b.buf);
const w = Math.min(pa.width, pb.width), h = Math.min(pa.height, pb.height);
const bands = [];
for (let y0 = 0; y0 < h; y0 += 100) {
  let d = 0;
  for (let y = y0; y < Math.min(h, y0 + 100); y++) for (let x = 0; x < w; x++) {
    const i = (y * pa.width + x) * 4, j = (y * pb.width + x) * 4;
    if (Math.abs(pa.data[i] - pb.data[j]) > 10) d++;
  }
  bands.push(`${y0}-${Math.min(h, y0 + 100)}: ${((d / (w * 100)) * 100).toFixed(0)}%`);
}
console.log('OLD sections:', JSON.stringify(a.info));
console.log('NEW sections:', JSON.stringify(b.info));
console.log(bands.join('  '));
await browser.close();
