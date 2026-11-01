import test from 'node:test';
import assert from 'node:assert/strict';
import { createSfacgSourceAdapter, sfacgCover, parseSfacgSearch, parseSfacgChapters, parseSfacgContent } from '../backend/lib/reading-sfacg-source.mjs';

const source = { kind: 'novel', engine: 'sfacg' };
const search = '<ul><li class="Conjunction"><img src="//rs.sfacg.com/web/novel/images/NovelCover/big/2025/01/cover.jpg"></li><li><strong><a href="https://book.sfacg.com/Novel/672431">从前有座寻仙山</a></strong><br>\n综合信息： 飞鸟印/2025/6/4 21:08:59<br>\n官方作品简介。</li></ul>';
const directory = '<h3 class="catalog-title">【从前有座寻仙山】 第一集 细雨绵绵</h3><div class="catalog-list"><ul><li><a href="/Novel/672431/883072/8064771/" title="第一章 从前有座寻仙山">第一章</a></li><li><a href="/vip/c/9999/">VIP 第二章</a></li><li><a href="/Novel/672431/883072/8064772/" data-vip="1">付费章节</a></li><li><a href="https://evil.example/Novel/672431/883072/8064773/">外站</a></li><li><a href="/Novel/123/883072/8064773/">其他书</a></li></ul></div><h3 class="catalog-title">【从前有座寻仙山】 第二集 江湖</h3><div class="catalog-list"><a href="/Novel/672431/999/8064779/">第一章 重逢</a></div>';
const body = '<nav>下一章 下载APP</nav><h1 class="article-title">第一章 从前有座寻仙山</h1><div class="article-content"><p>第一段正文。</p><div class="advert"><p>这是广告。</p></div><p>第二段正文。</p><script>throw new Error("never execute")</script></div>';
function fixture() {
  const calls = [];
  const adapter = createSfacgSourceAdapter({ fetcher: async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith('https://s.sfacg.com/?')) return new Response(search);
    if (url.endsWith('/MainIndex/')) return new Response(directory);
    if (url.endsWith('/8064771/')) return new Response(body);
    throw new Error('Unexpected URL: ' + url);
  } });
  return { calls, adapter };
}

test('official search extracts book ID, author, summary and HTTPS cover from its result card', () => {
  const result = parseSfacgSearch(search);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].externalId, '672431'); assert.equal(result.items[0].title, '从前有座寻仙山');
  assert.equal(result.items[0].author, '飞鸟印'); assert.equal(result.items[0].summary, '官方作品简介。');
  assert.equal(result.items[0].cover, 'https://rs.sfacg.com/web/novel/images/NovelCover/big/2025/01/cover.jpg');
  assert.equal(result.items[0].detail.publicOnly, true); assert.equal(result.items[0].sourceUrl, 'https://book.sfacg.com/Novel/672431/');
  assert.equal(sfacgCover('http://rs.sfacg.com/web/novel/images/NovelCover/big/c.jpg'), 'https://rs.sfacg.com/web/novel/images/NovelCover/big/c.jpg');
  assert.equal(sfacgCover('https://evil.example/cover.jpg'), '');
  assert.equal(sfacgCover('https://rs.sfacg.com/track.js'), '');
});

test('directory retains volume information while excluding VIP, paid, foreign-host and foreign-book links', () => {
  const chapters = parseSfacgChapters(directory, '672431');
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].id, '672431:883072:8064771');
  assert.equal(chapters[0].title, '第一章 从前有座寻仙山');
  assert.equal(chapters[0].volume, '第一集 细雨绵绵');
  assert.equal(chapters[1].volume, '第二集 江湖');
  assert.ok(chapters.every(item => !item.sourceUrl.includes('/vip/')));
  const wrapped = directory.replace('<h3 class="catalog-title">【从前有座寻仙山】 第一集 细雨绵绵</h3>', '<div class="catalog-hd"><h3 class="catalog-title">【从前有座寻仙山】 第一集 细雨绵绵</h3></div>');
  assert.equal(parseSfacgChapters(wrapped, '672431')[0].volume, '第一集 细雨绵绵');
});

test('content parser selects only the actual article, preserves paragraph text and removes non-content markup', () => {
  assert.deepEqual(parseSfacgContent(body), { title: '第一章 从前有座寻仙山', paragraphs: ['第一段正文。', '第二段正文。'] });
  assert.throws(() => parseSfacgContent('<div class="article-content"><p>订阅后阅读</p></div>'), /公开免费/);
  assert.throws(() => parseSfacgContent('<div class="login">请登录</div>'), /公开免费/);
});

test('search then directory then a free chapter is strictly on demand with no VIP request', async () => {
  const { calls, adapter } = fixture();
  const result = await adapter.searchPublicSource(source, '从前有座寻仙山');
  assert.equal(calls.length, 1); assert.ok(calls[0].url.includes('S=1'));
  const entry = result.items[0], chapters = await adapter.getPublicChapters(source, entry);
  assert.equal(calls.length, 2);
  const content = await adapter.getPublicContent(source, entry, chapters[0]);
  assert.equal(calls.length, 3); assert.equal(content.type, 'text'); assert.deepEqual(content.paragraphs, ['第一段正文。', '第二段正文。']);
  assert.ok(calls.every(call => !call.url.includes('/vip/')));
  assert.ok(calls.every(call => call.options.redirect === 'error' && !('Cookie' in call.options.headers)));
  assert.ok(content.sourceUrl.includes('/672431/883072/8064771/'));
});

test('requesting an arbitrary, paid or different-book chapter is rejected before fetching it', async () => {
  const { calls, adapter } = fixture();
  await assert.rejects(adapter.getPublicContent(source, { externalId: '672431' }, { id: '/vip/c/9999/' }), /公开免费/);
  assert.equal(calls.length, 0);
  await assert.rejects(adapter.getPublicContent(source, { externalId: '672431' }, { id: '123:883072:8064771' }), /公开免费/);
  assert.equal(calls.length, 0);
  await assert.rejects(adapter.getPublicContent(source, { externalId: '672431' }, { id: '672431:883072:9999' }), /公开免费/);
  assert.equal(calls.length, 1, 'the only allowed request is the real public directory');
});

test('upstream denial and excessive response size are surfaced, not treated as an empty successful chapter', async () => {
  const denied = createSfacgSourceAdapter({ fetcher: async () => new Response('', { status: 403 }) });
  await assert.rejects(denied.searchPublicSource(source, '测试'), /公开免费/);
  const oversized = createSfacgSourceAdapter({ fetcher: async () => new Response('', { headers: { 'Content-Length': '99999999' } }) });
  await assert.rejects(oversized.searchPublicSource(source, '测试'), /响应过大/);
});
