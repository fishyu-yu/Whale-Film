import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { prepareLegadoImport } from '../backend/lib/legado-import.mjs';
import { createLegadoAdapter, importLegadoSource, legadoRequest, parseLegadoPage, validateLegadoRule } from '../backend/lib/legado-source.mjs';
import { createLegadoFetcher, resolveLegadoAddress } from '../backend/lib/legado-net.mjs';
import { fetchSourceImage } from '../backend/lib/reading-providers.mjs';
import { compileRule, parseRequestOptions } from '../backend/lib/legado-declarative.mjs';

const base = 'https://public.example';
const rule = {
  bookSourceName: '原创分页源', bookSourceUrl: base, searchUrl: '/search?q={{key}}',
  ruleSearch: { bookList: 'class.item', name: 'tag.h3.0@tag.a.0@text', bookUrl: 'tag.a.0@href', author: 'tag.p.0@text##作者：' },
  ruleBookInfo: {},
  ruleToc: { chapterList: 'id.chapters.0@tag.a', chapterName: 'text', chapterUrl: 'href', nextTocUrl: '.next@href' },
  ruleContent: { content: 'id.content.0@html', nextContentUrl: '.next@href', replaceRegex: '##广告词' },
};

async function parse(text, stage, value = rule) {
  return parseLegadoPage({ text, rule: validateLegadoRule(value), stage, url: base });
}

test('Legado 默认链式规则、数字索引、排除、子元素及正文清理使用原创夹具', async () => {
  const result = await parse('<div class="item"><h3><a href="/b/1">原创作品</a></h3><p>作者：原创作者</p></div>', 'search');
  assert.equal(result[0].title, '原创作品');
  assert.equal(result[0].author, '原创作者');
  const toc = await parse('<div id="chapters"><a href="/header">目录</a><a href="/one">第一章</a><a href="/two">第二章</a></div>', 'toc', { ...rule, ruleToc: { ...rule.ruleToc, chapterList: 'id.chapters.0@tag.a!0' } });
  assert.deepEqual(toc.items.map(row => row.title), ['第一章', '第二章']);
  const reversed = await parse('<div id="chapters"><a href="/one">第一章</a><a href="/two">第二章</a></div>', 'toc', { ...rule, ruleToc: { ...rule.ruleToc, chapterList: 'id.chapters.0@children[-1:0]' } });
  assert.deepEqual(reversed.items.map(row => row.title), ['第二章', '第一章']);
  const content = await parse('<div id="content">广告词<p>原创第一段<br>原创第二段</p><script>process.exit()</script></div>', 'content');
  assert.deepEqual(content.paragraphs, ['原创第一段', '原创第二段']);
});

test('目录分页去重与循环终止，正文分页合并，空内容不伪造成功', async () => {
  const calls = [];
  const pages = new Map([
    ['/search?q=%E5%8E%9F%E5%88%9B', '<div class="item"><h3><a href="/book">原创作品</a></h3></div>'],
    ['/book', '<div id="chapters"><a href="/one">第一章</a></div><a class="next" href="/toc2">下一页</a>'],
    ['/toc2', '<div id="chapters"><a href="/one">第一章</a><a href="/two">第二章</a></div><a class="next" href="/book">循环页</a>'],
    ['/one', '<div id="content"><p>原创第一页</p></div><a class="next" href="/one_2">下一页</a>'],
    ['/one_2', '<div id="content"><p>原创第二页</p></div>'],
    ['/empty', '<div></div>'],
  ]);
  const adapter = createLegadoAdapter({ fetchText: async url => { const key = new URL(url).pathname + new URL(url).search; calls.push(key); assert.ok(pages.has(key), key); return { url, text: pages.get(key) }; } });
  const source = importLegadoSource(rule);
  const { items } = await adapter.search(source, '原创');
  const chapters = await adapter.chapters(source, items[0]);
  assert.equal(chapters.length, 2);
  assert.equal(calls.filter(url => url === '/book').length, 1);
  assert.deepEqual((await adapter.content(source, items[0], chapters[0])).paragraphs, ['原创第一页', '原创第二页']);
  await assert.rejects(adapter.content(source, items[0], { id: base + '/empty' }), /未返回正文/);
});

test('声明式 POST 单引号选项不执行 JS，GBK 关键词正确编码', () => {
  const request = legadoRequest("/search,{'method':'post','charset':'gbk','body':'searchkey={{key}}&page={{page}}'}", base, '书生&');
  assert.equal(request.method, 'POST');
  assert.equal(request.body, 'searchkey=%CA%E9%C9%FA%26&page=1');
  assert.equal(request.charset, 'gbk');
  assert.deepEqual(JSON.parse(JSON.stringify(parseRequestOptions('{"method":"POST"}'))), { method: 'POST' });
  for (const text of ["{'method':process.exit()}", "{'method':'GET'};process.exit()", "{'__proto__':{}}", "{'method':'GET','method':'POST'}"]) assert.throws(() => parseRequestOptions(text));
  assert.throws(() => legadoRequest("/search,{'method':'POST','headers':{'Cookie':'x'}}", base), /请求选项/);
});

test('网络 POST 重定向不携带表单，GBK 响应解码，DNS 钉扎持续有效', async () => {
  const calls = [];
  const fetcher = createLegadoFetcher({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: (url, options, callback) => {
      const request = new EventEmitter(); request.destroy = () => {};
      request.end = body => {
        calls.push({ url: String(url), options, body });
        queueMicrotask(() => {
          const response = Readable.from([calls.length === 1 ? Buffer.from('') : Buffer.from([0xCA, 0xE9, 0xC9, 0xFA])]);
          response.statusCode = calls.length === 1 ? 302 : 200;
          response.headers = calls.length === 1 ? { location: '/result' } : { 'content-type': 'text/html; charset=gbk' };
          callback(response);
        });
      };
      return request;
    },
  });
  assert.equal((await fetcher(base, { method: 'POST', body: 'q=test' })).text, '书生');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].body.toString(), 'q=test');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(calls[1].body, undefined);
  assert.equal(calls[1].options.headers.Cookie, undefined);
});

test('批次保留不兼容源为停用并附原因，单项错误仍明确拒绝', () => {
  const raw = { ...rule, bookSourceName: '脚本源', searchUrl: '@js:process.exit()' };
  const batch = prepareLegadoImport([rule, raw, null]);
  assert.equal(batch.total, 3);
  assert.equal(batch.sources.length, 2);
  assert.equal(batch.disabled, 1);
  assert.equal(batch.sources[1].enabled, false);
  assert.match(batch.sources[1].config.importError, /声明式/);
  assert.equal(batch.errors.length, 2);
  assert.equal(prepareLegadoImport(JSON.stringify(rule)).batch, false);
  assert.throws(() => prepareLegadoImport([]), /1 至 100/);
  assert.throws(() => prepareLegadoImport(Array(101).fill(rule)), /1 至 100/);
  assert.throws(() => prepareLegadoImport(' '.repeat(2 * 1024 * 1024 + 1)), /2 MiB/);
  const single = prepareLegadoImport(raw);
  assert.equal(single.sources.length, 0);
  assert.match(single.errors[0].error, /声明式/);
});

test('搜索可选字段中的脚本可省略，必要字段脚本不得放行', () => {
  const result = prepareLegadoImport([{ ...rule, enabledCookieJar: true, ruleSearch: { ...rule.ruleSearch, coverUrl: '@js:notExecuted()' } }]);
  assert.equal(result.sources[0].enabled, true);
  assert.equal(result.sources[0].config.rule.ruleSearch.coverUrl, undefined);
  assert.match(result.sources[0].config.warnings[0], /coverUrl/);
  assert.equal(prepareLegadoImport([{ ...rule, ruleSearch: { ...rule.ruleSearch, bookUrl: '@js:notExecuted()' } }]).sources[0].enabled, false);
});

test('有限 XPath、候选与合并规则不依赖 vm', async () => {
  const source = { ...rule, ruleContent: { content: '//p[@class="body"]/text()||.fallback@text' } };
  assert.deepEqual((await parse('<p class="body">原创 XPath</p>', 'content', source)).paragraphs, ['原创 XPath']);
  assert.deepEqual((await parse('<p class="fallback">原创回退</p>', 'content', source)).paragraphs, ['原创回退']);
  assert.throws(() => compileRule('$.items[?(@.id)]'), /JSONPath/);
  assert.throws(() => compileRule('p@js:process.exit()'), /脚本/);
});

test('人机验证页面不当成正常空搜索，跨源分页仍被拒绝', async () => {
  const source = importLegadoSource(rule);
  const challenge = createLegadoAdapter({ fetchText: async url => ({ url, text: '<script src="/_guard/auto.js"></script>' }) });
  await assert.rejects(challenge.search(source, '原创'), /人机验证/);
  const redirected = createLegadoAdapter({ fetchText: async url => ({ url, text: '<div id="chapters"><a href="/one">第一章</a></div><a class="next" href="http://127.0.0.1/secret">下一页</a>' }) });
  await assert.rejects(redirected.chapters(source, { externalId: base + '/book' }), /同源/);
});

test('小说封面保留二进制字节并拒绝 HTML/SVG，代理仍遵循同源与公网检查', async () => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x80]);
  const fetcher = mime => createLegadoFetcher({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: (_url, _options, callback) => {
      const request = new EventEmitter(); request.destroy = () => {};
      request.end = () => queueMicrotask(() => {
        const response = Readable.from([image]);
        response.statusCode = 200; response.headers = { 'content-type': mime };
        callback(response);
      });
      return request;
    },
  });
  const result = await fetcher('image/jpeg')(base + '/cover.jpg', { binary: true });
  assert.deepEqual(result.data, image);
  assert.equal(result.mime, 'image/jpeg');
  for (const mime of ['text/html', 'image/svg+xml']) await assert.rejects(fetcher(mime)(base + '/cover', { binary: true }), /封面图片/);
  const source = importLegadoSource(rule);
  await assert.rejects(fetchSourceImage(source, 'https://other.example/cover.jpg'), /同源/);
  await assert.rejects(fetchSourceImage(importLegadoSource({ ...rule, bookSourceUrl: 'http://127.0.0.1' }), 'http://127.0.0.1/cover.jpg'), /公网/);
});

test('不可信的跨源封面省略，不阻止同源搜索结果正常返回', async () => {
  const source = importLegadoSource({ ...rule, ruleSearch: { ...rule.ruleSearch, coverUrl: 'img@src' } });
  const adapter = createLegadoAdapter({ fetchText: async url => ({ url, text: '<div class="item"><h3><a href="/book">原创作品</a></h3><img src="https://other.example/cover.jpg"></div>' }) });
  const result = await adapter.search(source, '原创');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].cover, '');
});

test('正文分页不会把下一章误合并，解析队列容纳多个并行来源', async () => {
  const source = { ...rule, ruleContent: { content: '#content@text', nextContentUrl: '.next@href' } };
  const result = await parse('<div id="content">原创章节</div><a class="next" href="/chapter2">下一章</a>', 'content', source);
  assert.equal(result.next, '');
  const results = await Promise.all(Array.from({ length: 6 }, () => parse('<div id="content">原创章节</div>', 'content', source)));
  assert.equal(results.length, 6);
  assert.ok(results.every(row => row.paragraphs[0] === '原创章节'));
});

test('单独的 @css 选择器不误当作属性提取，搜索节点不退成文档根节点', async () => {
  const source = { ...rule, ruleSearch: { bookList: '@css:.item', name: '@css:h3 a', bookUrl: '@css:a@href' }, ruleContent: { content: '@css:#content' } };
  const rows = await parse('<div class="item"><h3><a href="/one">原创一</a></h3></div><div class="item"><h3><a href="/two">原创二</a></h3></div>', 'search', source);
  assert.deepEqual(rows.map(row => row.title), ['原创一', '原创二']);
  assert.deepEqual((await parse('<div id="content">原创正文</div>', 'content', source)).paragraphs, ['原创正文']);
  assert.deepEqual((await parse('<p>原创 HTML</p>', 'content', { ...source, ruleContent: { content: '@css:html' } })).paragraphs, ['原创 HTML']);
});

test('JSONPath 的下一页地址会实际请求，目录与正文不静默截断', async () => {
  const source = importLegadoSource({ ...rule,
    ruleToc: { chapterList: '$.chapters[*]', chapterName: '$.title', chapterUrl: '$.url', nextTocUrl: '$.next' },
    ruleContent: { content: '$.paragraphs[*]', nextContentUrl: '$.next' },
  });
  const pages = new Map([
    ['/book', { chapters: [{ title: '原创第一章', url: '/one' }], next: '/toc2' }],
    ['/toc2', { chapters: [{ title: '原创第二章', url: '/two' }], next: '' }],
    ['/one', { paragraphs: ['原创正文上半'], next: '/one2' }],
    ['/one2', { paragraphs: ['原创正文下半'], next: '' }],
  ]);
  const calls = [];
  const adapter = createLegadoAdapter({ fetchText: async url => { const path = new URL(url).pathname; calls.push(path); assert.ok(pages.has(path)); return { url, text: JSON.stringify(pages.get(path)) }; } });
  const entry = { externalId: base + '/book' };
  const chapters = await adapter.chapters(source, entry);
  assert.equal(chapters.length, 2);
  assert.deepEqual((await adapter.content(source, entry, chapters[0])).paragraphs, ['原创正文上半', '原创正文下半']);
  assert.deepEqual(calls, ['/book', '/toc2', '/one', '/one2']);
});

test('双栈域名只查询并钉扎公网 IPv4，IPv6 字面地址仍然拒绝', async () => {
  const record = await resolveLegadoAddress('dual.example', async (hostname, options) => {
    assert.equal(hostname, 'dual.example');
    assert.equal(options.family, 4);
    assert.equal(options.all, true);
    return [{ address: '93.184.216.34', family: 4 }];
  });
  assert.equal(record.address, '93.184.216.34');
  await assert.rejects(resolveLegadoAddress('2606:4700::1111'), /公网 IPv4/);
});
