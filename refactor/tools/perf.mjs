// Real-browser performance probe: LCP / CLS / FCP / transferred bytes by type.
// Usage: node refactor/tools/perf.mjs <url> [desktop|mobile] [--cpu=4] [--runs=3]
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);

const url = process.argv[2];
const vpName = process.argv[3] || 'desktop';
const cpu = Number((process.argv.find(a => a.startsWith('--cpu=')) || '--cpu=4').split('=')[1]);
const runs = Number((process.argv.find(a => a.startsWith('--runs=')) || '--runs=3').split('=')[1]);
const vp = vpName === 'mobile' ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1440, height: 900 };

async function launch() { try { return await chromium.launch({ headless: true }); } catch { return chromium.launch({ headless: true, channel: 'msedge' }); } }

const browser = await launch();
const out = [];
for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: 1, colorScheme: 'dark' });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const bytes = { js: 0, css: 0, img: 0, font: 0, other: 0 };
  cdp.on('Network.loadingFinished', async ({ requestId, encodedDataLength }) => {
    try {
      const { response } = await cdp.send('Network.getResponseBody', { requestId }).catch(() => ({}));
      void response;
    } catch {}
    void encodedDataLength;
  });
  await page.addInitScript(() => {
    window.__vitals = { lcp: 0, cls: 0, lcpEl: null };
    new PerformanceObserver(l => { const es = l.getEntries(); window.__vitals.lcp = es[es.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(2500);
  const data = await page.evaluate(() => {
    const res = performance.getEntriesByType('resource');
    const byType = {};
    let total = 0, count = 0;
    for (const e of res) {
      count++; total += e.transferSize || 0;
      const ext = (e.name.split('?')[0].match(/\.(\w+)$/) || [, 'other'])[1].toLowerCase();
      const key = ['js','mjs'].includes(ext) ? 'js' : ext === 'css' ? 'css' : ['jpg','jpeg','png','webp','svg','gif','ico','avif'].includes(ext) ? 'img' : ['woff2','woff'].includes(ext) ? 'font' : 'other';
      byType[key] = (byType[key] || 0) + (e.transferSize || 0);
    }
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const fcp = (performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint') || {}).startTime || 0;
    return { lcp: window.__vitals.lcp, cls: window.__vitals.cls, fcp, dcl: nav.domContentLoadedEventEnd || 0, load: nav.loadEventEnd || 0, resources: count, total, byType };
  });
  out.push(data);
  await ctx.close();
}
await browser.close();
const median = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const pick = k => out.map(o => o[k]);
console.log(JSON.stringify({
  url, viewport: vpName, cpu, runs,
  lcp: Math.round(median(pick('lcp'))), cls: Number(median(pick('cls')).toFixed(4)),
  fcp: Math.round(median(pick('fcp'))), dcl: Math.round(median(pick('dcl'))), load: Math.round(median(pick('load'))),
  requests: median(pick('resources')), totalKB: Math.round(median(pick('total')) / 1024),
  byTypeKB: Object.fromEntries(Object.keys(out[0].byType).map(k => [k, Math.round(median(out.map(o => o.byType[k] || 0)) / 1024)])),
}, null, 2));
