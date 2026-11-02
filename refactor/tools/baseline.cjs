/* Baseline capture for the legacy static site. Usage: node refactor/tools/baseline.cjs [baseUrl] [outDir] */
const fs = require('node:fs');
const path = require('node:path');
const { launch } = require('./pw.cjs');

const BASE = process.argv[2] || 'http://127.0.0.1:4321';
const OUT = process.argv[3] || path.join(__dirname, '..', 'baseline');
fs.mkdirSync(path.join(OUT, 'screens'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'metrics'), { recursive: true });

const PAGES = [
  { name: 'movie-home', url: '/movie' },
  { name: 'movie-detail', url: '/movie/detail/imdb%3Att0245429' },
  { name: 'movie-categories', url: '/movie/categories?channel=movie' },
  { name: 'movie-categories-filtered', url: '/movie/categories?channel=movie&genre=%E7%A7%91%E5%B9%BB&region=%E7%BE%8E%E5%9B%BD' },
  { name: 'movie-search', url: '/movie/search?q=%E6%98%9F' },
  { name: 'movie-history', url: '/movie/history' },
  { name: 'comic-home', url: '/comic' },
  { name: 'novel-home', url: '/novel' },
  { name: 'admin', url: '/admin.html' },
];
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
];

const PERF_SCRIPT = () => new Promise(resolve => {
  const out = { lcp: 0, cls: 0, fcp: 0, dcl: 0, load: 0, resources: 0, transferBytes: 0, decodedBytes: 0, byType: {} };
  const nav = performance.getEntriesByType('navigation')[0];
  if (nav) { out.dcl = nav.domContentLoadedEventEnd; out.load = nav.loadEventEnd; }
  for (const e of performance.getEntriesByType('resource')) {
    out.resources++;
    out.transferBytes += e.transferSize || 0;
    out.decodedBytes += e.decodedBodySize || 0;
    const ext = (e.name.split('?')[0].match(/\.(\w+)$/) || [, 'other'])[1].toLowerCase();
    const key = ext === 'js' || ext === 'mjs' ? 'js' : ext === 'css' ? 'css' : ['jpg','jpeg','png','webp','svg','gif','ico'].includes(ext) ? 'img' : ext === 'woff2' || ext === 'woff' ? 'font' : 'other';
    out.byType[key] = (out.byType[key] || 0) + (e.transferSize || 0);
  }
  try {
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (e.name === 'first-contentful-paint' || e.entryType === 'paint') { if (e.name === 'first-contentful-paint') out.fcp = e.startTime; } }).observe({ type: 'paint', buffered: true });
    const paints = performance.getEntriesByType('paint');
    const fcp = paints.find(p => p.name === 'first-contentful-paint'); if (fcp) out.fcp = fcp.startTime;
    const lcps = performance.getEntriesByType('largest-contentful-paint'); if (lcps.length) out.lcp = lcps[lcps.length - 1].startTime;
    const shifts = performance.getEntriesByType('layout-shift'); for (const s of shifts) if (!s.hadRecentInput) out.cls += s.value;
  } catch {}
  setTimeout(() => resolve(out), 250);
});

(async () => {
  const browser = await launch();
  const results = [];
  for (const vp of VIEWPORTS) {
    for (const p of PAGES) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch,
        deviceScaleFactor: 1, colorScheme: 'dark',
      });
      const page = await context.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error' && !/401|403|404/.test(m.text())) errors.push(m.text().slice(0, 200)); });
      page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 200)));
      let status = 0;
      try {
        const resp = await page.goto(BASE + p.url, { waitUntil: 'load', timeout: 45000 });
        status = resp ? resp.status() : 0;
        await page.waitForTimeout(2500);
        // settle lazy images inside the first two viewports
        await page.evaluate(async () => { window.scrollBy(0, 600); await new Promise(r => setTimeout(r, 400)); window.scrollTo(0, 0); });
        await page.waitForTimeout(600);
        const perf = await page.evaluate(PERF_SCRIPT);
        const file = `${p.name}-${vp.name}.png`;
        await page.screenshot({ path: path.join(OUT, 'screens', file), fullPage: true });
        const title = await page.title();
        results.push({ page: p.name, url: p.url, viewport: vp.name, status, title, perf, errors });
        console.log(`${vp.name.padEnd(8)} ${p.name.padEnd(26)} ${String(status).padEnd(4)} lcp=${Math.round(perf.lcp)} cls=${perf.cls.toFixed(4)} js=${Math.round((perf.byType.js||0)/1024)}KB css=${Math.round((perf.byType.css||0)/1024)}KB req=${perf.resources}`);
      } catch (e) {
        results.push({ page: p.name, url: p.url, viewport: vp.name, status, error: e.message.split('\n')[0] });
        console.log(`${vp.name.padEnd(8)} ${p.name.padEnd(26)} ERROR ${e.message.split('\n')[0]}`);
      }
      await context.close();
    }
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'metrics', 'baseline.json'), JSON.stringify({ base: BASE, capturedAt: new Date().toISOString(), results }, null, 2));
})();
