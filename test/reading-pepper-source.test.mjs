import test from 'node:test';
import assert from 'node:assert/strict';
import { createPepperSourceAdapter, parsePepperEpisodes, parsePepperCatalogue, parsePepperPages } from '../backend/lib/reading-pepper-source.mjs';

const origin = 'https://www.peppercarrot.com';
const episode = { name: 'ep01_Potion-of-Flight', total_pages: 4, translated_languages: ['cn', 'en'] };
const catalogue = '<meta name="description" content="《小辣椒与萝卜头》的官方主页。"><meta property="og:image" content="https://www.peppercarrot.com/data/opengraph_img/webcomics--peppercarrot__html.jpg"><a href="/cn/webcomic/ep01_Potion-of-Flight.html">第1集：飞行魔药</a>';
const src = n => `${origin}/0_sources/ep01_Potion-of-Flight/low-res/cn_Pepper-and-Carrot_by-David-Revoy_E01P${String(n).padStart(2, '0')}.jpg`;
const chapter = `<img src="${src(0)}"><img src="${src(1)}"><img data-src="${src(2)}"><img src="${src(3)}"><img src="${src(4)}">`;
function fixture() {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('episodes.json')) return new Response(JSON.stringify([episode]), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/cn/webcomics/peppercarrot.html')) return new Response(catalogue);
    if (url.endsWith('/cn/webcomic/ep01_Potion-of-Flight.html')) return new Response(chapter);
    throw new Error('Unexpected request: ' + url);
  };
  return { calls, adapter: createPepperSourceAdapter({ fetcher }) };
}
const source = { kind: 'comic', engine: 'peppercarrot' };

test('official index keeps complete Chinese chapters, validates paths and page bounds, sorts and deduplicates', () => {
  assert.deepEqual(parsePepperEpisodes([
    { name: 'ep02_Rainbow-potions', total_pages: 6, translated_languages: ['cn'] }, episode, episode,
    { name: '../evil', total_pages: 4, translated_languages: ['cn'] },
    { name: 'ep03_The-secret-ingredients', total_pages: 8, translated_languages: ['en'] },
    { name: 'ep04_Stroke-of-genius', total_pages: 1000000, translated_languages: ['cn'] },
  ]), [
    { name: 'ep01_Potion-of-Flight', totalPages: 4, number: 1 },
    { name: 'ep02_Rainbow-potions', totalPages: 6, number: 2 },
  ]);
  assert.throws(() => parsePepperEpisodes({ episodes: [] }), /格式/);
});

test('Chinese title and official cover come from catalogue metadata, with no external image hosts accepted', () => {
  const value = parsePepperCatalogue(catalogue);
  assert.equal(value.titles.get(episode.name), '第1集：飞行魔药');
  assert.equal(value.summary, '《小辣椒与萝卜头》的官方主页。');
  assert.match(value.cover, /^https:\/\/www\.peppercarrot\.com\/data\//);
  assert.equal(parsePepperCatalogue('<meta property="og:image" content="https://evil.example/cover.jpg">').cover, '');
});

test('search supports Chinese, English and author, requests only small metadata, and unrelated queries do no network work', async () => {
  const { calls, adapter } = fixture();
  assert.deepEqual(await adapter.searchPublicSource(source, '航海王'), { items: [], hasMore: false });
  assert.equal(calls.length, 0);
  const result = await adapter.searchPublicSource(source, '胡椒与萝卜');
  assert.equal(result.items.length, 1); assert.equal(result.items[0].title, '小辣椒与萝卜头');
  assert.equal(result.items[0].author, 'David Revoy');
  assert.equal(result.items[0].detail.chapterCount, 1);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => !call.url.includes('/low-res/')));
  assert.equal((await adapter.searchPublicSource(source, 'Pepper & Carrot')).items.length, 1);
  assert.equal((await adapter.searchPublicSource(source, 'David Revoy')).items.length, 1);
  assert.equal(calls.length, 2, 'metadata is cached independently from chapter images');
  assert.deepEqual(await adapter.searchPublicSource(source, '', { page: 2 }), { items: [], hasMore: false });
});

test('directory has stable chapter IDs and opening a chapter only returns that chapter image URLs', async () => {
  const { calls, adapter } = fixture();
  const entry = (await adapter.searchPublicSource(source, '')).items[0];
  const chapters = await adapter.getPublicChapters(source, entry);
  assert.deepEqual(chapters, [{ id: episode.name, title: '第1集：飞行魔药', index: 0, number: 1 }]);
  assert.equal(calls.length, 2);
  const content = await adapter.getPublicContent(source, entry, chapters[0]);
  assert.equal(content.type, 'images'); assert.equal(content.pages.length, 5);
  assert.equal(content.pages[0].url, src(0)); assert.equal(content.pages.at(-1).url, src(4));
  assert.ok(content.attribution.includes('David Revoy')); assert.ok(content.licenseUrl);
  assert.equal(calls.length, 3, 'no manga image bytes are eagerly downloaded');
  await assert.rejects(adapter.getPublicContent(source, entry, { id: 'ep99_Invented' }), /没有这一章/);
  await assert.rejects(adapter.getPublicChapters(source, { externalId: 'different-book' }), /不属于/);
});

test('chapter parser rejects foreign domains, wrong episodes, wrong language and page-number overflow', () => {
  const parsed = { name: episode.name, totalPages: episode.total_pages, number: 1 };
  const invalid = `<img src="https://evil.example/page.jpg"><img src="${src(1).replace('E01', 'E02')}"><img src="${src(2).replace('/cn_', '/en_')}"><img src="${src(99)}">`;
  assert.deepEqual(parsePepperPages(invalid, parsed), []);
  assert.deepEqual(parsePepperPages(`<img src="${src(2)}"><img src="${src(1)}"><img src="${src(1)}">`, parsed), [{ url: src(1) }, { url: src(2) }]);
});

test('failed or oversized upstream responses are surfaced without fabricated available chapters', async () => {
  const unavailable = createPepperSourceAdapter({ fetcher: async () => new Response('', { status: 503 }) });
  await assert.rejects(unavailable.searchPublicSource(source, 'Pepper'), /HTTP 503/);
  const oversized = createPepperSourceAdapter({ fetcher: async () => new Response('', { headers: { 'Content-Length': '99999999' } }) });
  await assert.rejects(oversized.searchPublicSource(source, 'Pepper'), /响应过大/);
  const malformed = createPepperSourceAdapter({ fetcher: async () => new Response('not json') });
  await assert.rejects(malformed.searchPublicSource(source, 'Pepper'), /JSON/);
});
