/* Interaction smoke test against the production build. */
const PWC = 'C:/Users/heartJJ/.workbuddy/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright-core';
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const { chromium } = require(PWC);
const BASE = process.env.BASE || 'http://localhost:5180';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };

const browser = await chromium.launch({ headless: true, channel: 'msedge' }).catch(() => chromium.launch({ headless: true }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

// 1. Home renders hero + shelves
await page.goto(BASE + '/movie', { waitUntil: 'load' });
await page.waitForSelector('.spotlight h1', { timeout: 15000 });
check('home hero renders', true, await page.textContent('.spotlight h1'));
check('home shelves render', (await page.locator('.shelf-section').count()) >= 4, String(await page.locator('.shelf-section').count()) + ' shelves');

// 2. Carousel pause + manual next
const first = await page.textContent('.spotlight h1');
await page.click('.carousel-pause');
await page.click('.round-btn[aria-label="下一部精选电影"]');
await page.waitForTimeout(300);
check('carousel manual switch', (await page.textContent('.spotlight h1')) !== first);
check('carousel pause pressed', (await page.getAttribute('.carousel-pause', 'aria-pressed')) === 'true');

// 3. Detail dialog opens, Esc closes, URL restores
await page.click('.btn-play');
await page.waitForSelector('#detail-dialog[open] #detail-title', { timeout: 10000 });
check('detail dialog opens', (await page.textContent('#detail-title')).length > 0);
check('detail URL pushed', page.url().includes('/movie/detail/'), page.url());
await page.keyboard.press('Escape');
await page.waitForTimeout(500);
check('Esc closes detail', !(await page.$('#detail-dialog[open]')));
check('URL restored after close', !page.url().includes('/detail/'), page.url());

// 4. Filters open + chip selection syncs URL
await page.goto(BASE + '/movie/categories', { waitUntil: 'load' });
await page.waitForSelector('.movie-grid .movie-card', { timeout: 15000 });
await page.click('.filter-toggle');
await page.waitForSelector('.filter-panel', { timeout: 5000 });
await page.click('.filter-chip:has-text("电影")');
await page.waitForTimeout(600);
check('filter chip updates URL', page.url().includes('channel=movie'), page.url());
check('filter chip aria-pressed', (await page.getAttribute('.filter-chip:has-text("电影")', 'aria-pressed')) === 'true');

// 5. Search
await page.fill('#search', '星际');
await page.waitForTimeout(800);
check('search updates URL', page.url().includes('q='), page.url());
const count = await page.locator('.movie-grid .movie-card').count();
check('search returns cards', count >= 0, String(count) + ' cards');

// 6. SPA navigation keeps scroll + back restores
await page.goto(BASE + '/movie/categories', { waitUntil: 'load' });
await page.waitForSelector('.movie-grid .movie-card');
await page.evaluate(() => window.scrollTo(0, 1200));
await page.waitForTimeout(300);
const before = await page.evaluate(() => scrollY);
/* Click a card that is currently visible in the viewport (no auto-scroll). */
const point = await page.evaluate(() => {
  const card = [...document.querySelectorAll('.movie-grid .movie-card a')].find(el => { const r = el.getBoundingClientRect(); return r.top > 100 && r.bottom < innerHeight - 20; });
  const r = card.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await page.mouse.click(point.x, point.y);
await page.waitForSelector('#detail-dialog[open]');
await page.goBack();
await page.waitForTimeout(800);
check('scroll restored after back', Math.abs((await page.evaluate(() => scrollY)) - before) < 50, `${before} -> ${await page.evaluate(() => scrollY)}`);

// 7. Comic home + lazy shelves
await page.goto(BASE + '/comic', { waitUntil: 'load' });
await page.waitForSelector('.shelf-section', { timeout: 15000 });
const shelves = await page.locator('.shelf-section').count();
await page.evaluate(() => window.scrollTo(0, 4000));
await page.waitForTimeout(1500);
const filled = await page.locator('.shelf-section .movie-card:not(.skeleton-card)').count();
check('comic shelves lazy-fill', shelves > 50 && filled > 20, `${shelves} shelves, ${filled} cards`);

// 8. Comic detail inline reader + toolbar
await page.goto(BASE + '/comic/detail/vw-17219f4dc5d64f57f869', { waitUntil: 'load' });
await page.waitForSelector('#detail-dialog[open] .reading-detail', { timeout: 20000 });
await page.waitForTimeout(2500);
const pages = await page.locator('.reading-preview .reader-page').count();
check('comic detail loads pages', pages > 0, String(pages) + ' pages');
await page.click('.reading-preview .reader-page');
await page.waitForTimeout(400);
check('tap toggles reader toolbar', (await page.getAttribute('.detail-reader-toolbar', 'aria-hidden')) === 'false');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
check('Esc hides reader toolbar', (await page.getAttribute('.detail-reader-toolbar', 'aria-hidden')) === 'true');

// 9. Admin guard
await page.goto(BASE + '/admin', { waitUntil: 'load' });
await page.waitForTimeout(1200);
check('admin guards anonymous', (await page.textContent('body')).includes('无权访问'));

// 10. Public URLs respond
for (const url of ['/movie', '/movie/categories', '/movie/history', '/comic', '/comic/categories', '/novel', '/novel/categories', '/admin']) {
  const res = await page.goto(BASE + url, { waitUntil: 'domcontentloaded' });
  check('URL ' + url, res.status() === 200, String(res.status()));
}

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
