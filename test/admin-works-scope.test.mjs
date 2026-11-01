import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const adminHtml = readFileSync(new URL('../frontend/admin.html', import.meta.url), 'utf8');
const adminScript = readFileSync(new URL('../frontend/admin.js', import.meta.url), 'utf8');

const tabStart = adminHtml.indexOf('<section id="tab-movies"');
const tabEnd = adminHtml.indexOf('<section id="tab-comic-sources"');
const moviesPanel = adminHtml.slice(tabStart, tabEnd);

test('作品管理只保留影视，不再有漫画 / 小说 / 音乐子标签', () => {
  assert.ok(tabStart > 0 && tabEnd > tabStart, '找不到作品管理面板');
  assert.doesNotMatch(moviesPanel, /data-media=/);
  assert.doesNotMatch(moviesPanel, /id="media-switch"/);
  assert.doesNotMatch(moviesPanel, /漫画|小说|音乐/);
  assert.match(moviesPanel, /影视列表/);
  assert.match(moviesPanel, /\+ 新增影视/);
});

test('影片表单的频道只保留电影 / 电视剧 / 动漫', () => {
  const select = adminHtml.match(/<select id="mv-channel">([\s\S]*?)<\/select>/)?.[1];
  assert.ok(select, '找不到频道下拉');
  const values = [...select.matchAll(/value="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(values, ['movie', 'tv', 'anime']);
});

test('后台作品列表固定只查影视频道，且不再保留类型切换逻辑', () => {
  assert.match(adminScript, /const ADMIN_CHANNELS = 'movie,tv,anime';/);
  assert.match(adminScript, /params\.set\('channels',ADMIN_CHANNELS\)/);
  assert.doesNotMatch(adminScript, /media-switch/);
  assert.doesNotMatch(adminScript, /adminMedia/);
  assert.doesNotMatch(adminScript, /MEDIA_LABELS/);
});
