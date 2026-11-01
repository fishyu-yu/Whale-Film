import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { importLegadoSource, validateLegadoRule, createLegadoAdapter, parseLegadoPage, checkedUrl } from '../backend/lib/legado-source.mjs';
import { validateSource, probeSource, searchSource, getSourceChapters, getSourceContent } from '../backend/lib/reading-providers.mjs';
import { createLegadoFetcher, fetchLegadoText, isPublicLegadoAddress, resolveLegadoAddress } from '../backend/lib/legado-net.mjs';

const base = 'https://fixture.example';
const rule = {
  bookSourceName: '原创测试书源', bookSourceUrl: base, bookSourceType: 0,
  searchUrl: '/search?q={{key}}&page={{page}}',
  ruleSearch: { bookList: '.book', name: 'a@text', bookUrl: 'a@href', author: '.author@text' },
  ruleBookInfo: { tocUrl: 'a.toc@href' },
  ruleToc: { chapterList: '.chapters a', chapterName: '@text', chapterUrl: '@href' },
  ruleContent: { content: '#content p@text' },
};

test('Legado JSON 导入、provider校验与能力探测', async () => {
  const source = validateSource(importLegadoSource(JSON.stringify(rule)));
  assert.equal(source.engine, 'legado');
  assert.equal(source.kind, 'novel');
  /* 离线校验只验规则；默认 probeSource 会真连一次源站（后台「测试」按钮用的就是它）。 */
  assert.equal((await probeSource(source, { online: false })).validationOnly, true);
  await assert.rejects(() => probeSource(source), /访问不通|检测失败/);
  assert.throws(() => validateSource({ ...source, kind: 'comic' }), /不匹配/);
  assert.throws(() => importLegadoSource('['), /JSON/);
  assert.throws(() => importLegadoSource([rule]), /单个/);
  assert.throws(() => importLegadoSource(' '.repeat(65537)), /64 KiB/);
});

test('最小CLI实际执行离线JSON导入校验', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yingji-legado-test-'));
  const file = path.join(dir, 'source.json');
  try {
    fs.writeFileSync(file, JSON.stringify(rule));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/legado-check.mjs', import.meta.url)), file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.ok, true);
    assert.equal(output.validationOnly, true);
    assert.equal(output.source.engine, 'legado');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('原创HTML fixture完整搜索、作品目录跳转、目录、正文链路', async () => {
  const calls = [];
  const pages = new Map([
    ['/search?q=%E6%98%9F%E6%B2%B3%26&page=1', '<div class="book"><a href="/book/1">星河札记</a><span class="author">测试作者</span></div>'],
    ['/book/1', '<a class="toc" href="/toc/1">目录</a>'],
    ['/toc/1', '<div class="chapters"><a href="/chapter/1">第一章</a><a href="/chapter/2">第二章</a></div>'],
    ['/chapter/1', '<div id="content"><p>这是为测试原创的段落。</p><script>process.exit()</script><p>第二段，不含第三方作品。</p></div>'],
  ]);
  const adapter = createLegadoAdapter({ fetchText: async (url, options) => {
    assert.equal(options.origin, base);
    const key = new URL(url).pathname + new URL(url).search;
    calls.push(key);
    assert.ok(pages.has(key), key);
    return { text: pages.get(key), url };
  } });
  const source = importLegadoSource(rule);
  const result = await adapter.search(source, '星河&');
  assert.equal(result.items[0].title, '星河札记');
  assert.equal(result.items[0].author, '测试作者');
  assert.equal(result.hasMore, false);
  const entry = result.items[0];
  const chapters = await adapter.chapters(source, entry);
  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].id, base + '/chapter/1');
  assert.deepEqual(await adapter.content(source, entry, chapters[0]), { type: 'text', paragraphs: ['这是为测试原创的段落。', '第二段，不含第三方作品。'] });
  assert.equal(calls.length, 4);
});

test('移植的上游JSONPath模块实际支撑JSON搜索、目录、正文', async () => {
  const jsonRule = { ...rule, ruleSearch: { bookList: '$.books[*]', name: '$.name', bookUrl: '$.url' }, ruleBookInfo: {}, ruleToc: { chapterList: '$.chapters[*]', chapterName: '$.title', chapterUrl: '$.url' }, ruleContent: { content: '$.paragraphs[*]' } };
  const adapter = createLegadoAdapter({ fetchText: async url => ({ url, text: JSON.stringify(url.includes('/search') ? { books: [{ name: '原创JSON作品', url: '/book/1' }] } : url.includes('/book') ? { chapters: [{ title: '开篇', url: '/chapter/1' }] } : { paragraphs: ['原创第一段', '原创第二段'] }) }) });
  const source = importLegadoSource(jsonRule);
  const { items } = await adapter.search(source, '原创');
  const chapters = await adapter.chapters(source, items[0]);
  assert.equal(items[0].title, '原创JSON作品');
  assert.deepEqual((await adapter.content(source, items[0], chapters[0])).paragraphs, ['原创第一段', '原创第二段']);
});

test('危险和未实现能力在导入时明确拒绝，不回落到vm骨架', () => {
  for (const extra of [{ loginUrl: '/login' }, { header: '{"Cookie":"secret"}' }, { webView: true }, { jsLib: 'process.exit()' }]) assert.throws(() => validateLegadoRule({ ...rule, ...extra }), /尚未安全实现/);
  for (const content of ['@js:process.exit()', '<js>1</js>', '{{process.env}}', '@get:{x}', '$.data[?(true)]']) assert.throws(() => validateLegadoRule({ ...rule, ruleContent: { content } }));
  assert.throws(() => validateLegadoRule({ ...rule, searchUrl: '/q?x={{process.env}}' }), /GET/);
  assert.throws(() => validateLegadoRule({ ...rule, searchUrl: '/q,{"method":"DELETE"}' }), /GET/);
  assert.throws(() => validateLegadoRule({ ...rule, ruleContent: { content: 'p', nextContentUrl: '@js:fetch()' } }), /脚本/);
  assert.equal(validateLegadoRule({ ...rule, ruleExplore: { bookList: '@js:notExecuted()' } }).ruleExplore, undefined);
  assert.throws(() => checkedUrl('https://evil.example/x', base), /同源/);
  assert.throws(() => checkedUrl('file:///etc/passwd'), /HTTP/);
  assert.throws(() => checkedUrl('https://user:pass@fixture.example'), /无凭据/);
});

test('网络拦截私网、保留网段、IPv6、混合DNS及本机fixture', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '198.18.0.1', '192.0.2.1', '::1', '::ffff:7f00:1', '2001:db8::1']) assert.equal(isPublicLegadoAddress(ip), false, ip);
  assert.equal(isPublicLegadoAddress('93.184.216.34'), true);
  await assert.rejects(resolveLegadoAddress('mixed.example', async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]), /公网/);
  const record = await resolveLegadoAddress('public.example', async () => [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(record.address, '93.184.216.34');
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.end('不应访问'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(fetchLegadoText('http://127.0.0.1:' + server.address().port), /HTTP/);
    await assert.rejects(fetchLegadoText('http://127.0.0.1/'), /公网/);
    await assert.rejects(fetchLegadoText(base, { origin: 'https://another.example' }), /同源/);
    assert.equal(hits, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('provider执行分支已接线且不会绕过内网限制', async () => {
  const source = importLegadoSource({ ...rule, bookSourceUrl: 'http://127.0.0.1' });
  await assert.rejects(searchSource(source, '测试'), /公网/);
  await assert.rejects(getSourceChapters(source, { externalId: 'http://127.0.0.1/book/1' }), /公网/);
  await assert.rejects(getSourceContent(source, { externalId: 'http://127.0.0.1/book/1' }, { id: 'http://127.0.0.1/chapter/1' }), /公网/);
});

test('真实HTTP传输层契约：DNS钉扎、逐跳检查、跳转上限和响应体上限', async () => {
  const run = (responses, lookup = async () => [{ address: '93.184.216.34', family: 4 }]) => {
    let count = 0;
    const fetcher = createLegadoFetcher({ lookup, request: (url, options, callback) => {
      assert.equal(options.agent, false);
      options.lookup(url.hostname, {}, (error, address, family) => {
        assert.ifError(error); assert.equal(address, '93.184.216.34'); assert.equal(family, 4);
      });
      options.lookup(url.hostname, { all: true }, (error, records) => { assert.ifError(error); assert.equal(records[0].address, '93.184.216.34'); });
      const response = responses[Math.min(count++, responses.length - 1)];
      const req = new EventEmitter(); req.destroy = () => {};
      req.end = () => queueMicrotask(() => {
        const res = Readable.from([Buffer.from(response.text || '')]);
        res.statusCode = response.status || 200; res.headers = response.headers || {};
        callback(res);
      });
      return req;
    } });
    return { fetcher, count: () => count };
  };
  const ok = run([{ status: 302, headers: { location: '/next' } }, { text: '原创网络fixture' }]);
  assert.equal((await ok.fetcher(base)).text, '原创网络fixture');
  assert.equal(ok.count(), 2);
  for (const location of ['http://127.0.0.1/', 'https://evil.example/', 'file:///private']) {
    const redirect = run([{ status: 302, headers: { location } }]);
    await assert.rejects(redirect.fetcher(base), /同源/);
    assert.equal(redirect.count(), 1);
  }
  let resolutions = 0;
  const rebound = run([{ status: 302, headers: { location: '/next' } }], async () => [{ address: ++resolutions === 1 ? '93.184.216.34' : '127.0.0.1', family: 4 }]);
  await assert.rejects(rebound.fetcher(base), /公网/);
  assert.equal(rebound.count(), 1);
  const loop = run([{ status: 302, headers: { location: '/loop' } }]);
  await assert.rejects(loop.fetcher(base), /次数/); assert.equal(loop.count(), 4);
  await assert.rejects(run([{ text: '12345' }]).fetcher(base, { maxBytes: 4 }), /过大/);
  await assert.rejects(run([{ headers: { 'content-length': '999' } }]).fetcher(base, { maxBytes: 4 }), /过大/);
});

test('解析线程超时会终止、超大输入拒绝', async () => {
  await assert.rejects(parseLegadoPage({ text: '<p>原创</p>', rule: validateLegadoRule(rule), stage: 'content', url: base }, { timeoutMs: 1 }), /超时/);
  await assert.rejects(parseLegadoPage({ text: 'x'.repeat(2 * 1024 * 1024 + 1) }), /过大/);
});
