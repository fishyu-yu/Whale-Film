import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const reading = readFileSync(new URL('../frontend/reading.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../frontend/reading.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../frontend/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');

test('小说阅读器滚到底自动接下一章，正文按章分段渲染', () => {
  assert.match(reading, /current\.streamChapter = current\.chapter;/);
  assert.match(reading, /contentBox\.innerHTML = `<div class="reader-stream">\$\{readerChapterHTML\(current\.chapter, response\.content\)\}<\/div>`/);
  assert.match(reading, /async function appendReaderNextChapter\(\)/);
  assert.match(reading, /box\.insertAdjacentHTML\('beforeend', readerChapterDividerHTML\(next\) \+ readerChapterHTML\(next, response\.content\)\)/);
  assert.match(reading, /function maybeAppendReaderNext\(\)/);
  assert.match(reading, /remaining < 800/);
});

test('内嵌详情阅读同样自动接下一章：正文分支使用连续阅读容器', () => {
  assert.match(reading, /const inlineTextChapterHTML = \(chapter, content\) => `<section class="inline-chapter" data-chapter-id="\$\{esc\(chapterKey\(chapter\)\)\}">/);
  assert.match(reading, /`<div class="reading-preview-pages"><section class="inline-chapter" data-chapter-id="\$\{esc\(chapterKey\(chapter\)\)\}">\$\{body\}<\/section><\/div>`/);
  assert.match(reading, /detail\.streamChapter = chapter;\n\s+detail\.inlineResume = resume;/);
  assert.match(reading, /content\.type === 'text'\n\s+\? inlineTextChapterHTML\(next, content\)/);
  assert.match(reading, /detail\.work\.channel === 'novel' \? '正在加载下一章…' : '正在加载下一话…'/);
  assert.match(reading, /requestAnimationFrame\(\(\) => \{ if \(detail\?\.inline\) maybeAppendNext\(\); \}\);/);
});

test('小说内嵌进度按本章滚动比例保存，续读可以还原到章内位置', () => {
  assert.match(reading, /const range = chapterScrollRange\(\);\n\s+const position = range && range\.max > 0 \? Math\.max\(0, Math\.min\(1, \(detailDialog\.scrollTop - range\.top\) \/ range\.max\)\) : 0;\n\s+return \{ page: 0, total: 0, position \};/);
  assert.match(css, /#detail-body\[data-reader-theme=paper\] \.inline-chapter-divider\{color:#6d6459\}/);
  assert.match(css, /#detail-body\[data-reader-theme=sepia\] \.inline-chapter-divider\{color:#5d4b35\}/);
});

test('滚动时同步当前章、提前预取下一章，并在加载前不闪加载提示', () => {
  const scrollHandler = reading.slice(reading.indexOf('let readerScrollFrame = 0;'), reading.indexOf('let readerScrollFrame = 0;') + 700);
  assert.match(scrollHandler, /syncReaderStreamChapter\(\)/);
  assert.match(scrollHandler, /maybeAppendReaderNext\(\)/);
  assert.match(reading, /function prefetchReaderNext\(\)/);
  assert.match(reading, /const cached = cacheGet\(contentCache, reader\.entry\.id \+ ':' \+ chapterKey\(next\)\);/);
  assert.match(reading, /const marker = cached \? null : document\.createElement\('div'\);/);
});

test('跨章后更新标题与上下章状态，只回收当前章之前的旧章节', () => {
  assert.match(reading, /reader\.streamChapter = chapter; reader\.chapter = chapter;/);
  assert.match(reading, /document\.getElementById\('reader-chapter-title'\)\.textContent = chapter\.title;/);
  assert.match(reading, /function pruneReaderChapters\(chapter\)/);
  assert.match(reading, /const keep = new Set\(ids\.slice\(Math\.max\(0, index - 1\)\)\);/);
  assert.match(reading, /const delta = before - current\.offsetTop;/);
});

test('进度保存和进度条按当前章计算，不再按整段已拼接内容', () => {
  assert.match(reading, /function readerProgressRange\(\)/);
  assert.match(reading, /position = range\.max > 0 \? \(viewport\.scrollTop - range\.start\) \/ range\.max : 0;/);
  assert.match(reading, /const ratio = range\.max > 0 \? \(viewport\.scrollTop - range\.start\) \/ range\.max : 0;/);
  assert.match(reading, /viewport\.scrollTop = range\.start \+ \(Number\(progressInput\.value\) \/ 1000\) \* range\.max;/);
  assert.match(reading, /chapterId:chapterKey\(chapter\)/);
});

test('下一章按钮优先滚动已接好的章节，没有才加载', () => {
  assert.match(reading, /function scrollReaderTo\(chapter\)/);
  assert.match(reading, /if \(scrollReaderTo\(target\)\) return;/);
  assert.match(reading, /appendReaderNextChapter\(\)\.then\(\(\) => \{ if \(reader\) scrollReaderTo\(target\); \}\);/);
  assert.match(reading, /if \(direction > 0\) \{ appendReaderNextChapter\(\)/);
});

test('最后一章有明确结束提示，章短于一屏也会自动接下一章', () => {
  assert.match(reading, /function markReaderStreamEnd\(\)/);
  assert.match(reading, /已经是最后一章/);
  assert.match(reading, /if \(current\.type === 'text'\) \{ maybeAppendReaderNext\(\); markReaderStreamEnd\(\); \}/);
});

test('连续阅读样式与资源版本', () => {
  assert.match(css, /\.reader-chapter-divider\{/);
  assert.match(css, /\.reader-chapter-divider::before,\.reader-chapter-divider::after\{/);
  assert.match(css, /\.reader-content-text \.reader-chapter>p\{/);
  assert.match(css, /\.reader-stream-end\{/);
  const version = (html.match(/\/app\.js\?v=([\w.-]+)/) || [])[1];
  assert.ok(version, 'index.html 的 app.js 必须带 ?v= 版本号');
  assert.match(html, new RegExp('reading\\.css\\?v=' + version.replace(/\./g, '\\.')));
  assert.match(app, new RegExp('reading\\.js\\?v=' + version.replace(/\./g, '\\.')));
});
