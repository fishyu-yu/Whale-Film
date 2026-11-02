const { launch } = require('./pw.cjs');
(async () => {
  const t0 = Date.now();
  const browser = await launch();
  console.log('launched in', Date.now()-t0, 'ms; version', browser.version());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', m => { if (m.type()==='error') console.log('console.error:', m.text().slice(0,120)); });
  await page.goto('http://127.0.0.1:4321/movie', { waitUntil: 'domcontentloaded', timeout: 20000 });
  console.log('title:', await page.title());
  await browser.close();
})().catch(e => { console.error('ERR', e.message.split('\n')[0]); process.exit(1); });
