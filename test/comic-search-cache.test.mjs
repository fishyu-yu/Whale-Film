import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgFixture } from './pg-fixture.mjs';

const enabled = !!(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

test('搜索缓存按查询存作品顺序，读回不改序，过期失效', { skip: !enabled, timeout: 120000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'yingji-search-cache-'));
  const fixture = await pgFixture({ dataDir });
  t.after(async () => { await fixture.close(); rmSync(dataDir, { recursive: true, force: true }); });
  process.env.DATABASE_URL = fixture.url;
  const cache = await import('../backend/lib/comic-search-cache.mjs');

  const work = id => ({ id, title: '作品' + id, channel: 'comic', type: 'comic', poster: 'assets/reading-cover.svg', sourceId: 'src-a', sourceName: '源A' });
  const records = ['b', 'a', 'c'].map(id => ({
    workId: 'vw-' + id, entryId: 've-' + id, sourceId: 'src-a', sourceName: '源A', comicId: 'c-' + id, work: work('vw-' + id),
  }));
  const key = cache.searchCacheKey('海贼王', '', '');
  assert.equal(key, cache.searchCacheKey('海贼王', '', ''));
  assert.notEqual(key, cache.searchCacheKey('海贼王', 'src-a', ''));

  assert.equal(await cache.writeComicSearchCache(key, { query: '海贼王', items: records.map(r => r.work), records, errors: ['某源超时'], total: 12 }), true);
  const hit = await cache.readComicSearchCache(key);
  assert.deepEqual(hit.items.map(item => item.id), ['vw-b', 'vw-a', 'vw-c']);
  assert.deepEqual(hit.errors, ['某源超时']);
  assert.equal(hit.total, 12);

  const restored = await cache.readComicSearchWork('vw-a');
  assert.equal(restored.work.title, '作品vw-a');
  assert.equal(await cache.readComicSearchWork('vw-missing'), null);

  /* 过期条目按未命中处理，并顺手删掉。 */
  await fixture.db.prepare('UPDATE comic_search_cache SET expires_at=? WHERE key=?').run(Date.now() - 1000, key);
  assert.equal(await cache.readComicSearchCache(key), null);
  /* 过期行是读到后异步删除的，给它一个事件循环。 */
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await fixture.db.prepare('SELECT count(*) c FROM comic_search_cache').get()).c, 0);

  /* 作品快照过期后读不到，避免缓存结果点开 404。 */
  assert.equal((await cache.readComicSearchWork('vw-b')).work.id, 'vw-b');
  await fixture.db.prepare('UPDATE comic_search_works SET expires_at=?').run(Date.now() - 1000);
  assert.equal(await cache.readComicSearchWork('vw-b'), null);
  assert.equal(await cache.writeComicSearchCache(cache.searchCacheKey('空', '', ''), { query: '空', items: [], records: [] }), false);

  /* 源码变更后整体作废：旧关键词不能继续挡住新源的结果。 */
  await cache.writeComicSearchCache(cache.searchCacheKey('新源', '', ''), { query: '新源', items: records.map(r => r.work), records });
  assert.ok(await cache.readComicSearchCache(cache.searchCacheKey('新源', '', '')));
  await cache.clearComicSearchCache();
  assert.equal(await cache.readComicSearchCache(cache.searchCacheKey('新源', '', '')), null);
  assert.equal(await cache.readComicSearchWork('vw-a'), null);
  const status = await cache.comicSearchCacheStatus();
  assert.equal(status.entries, 0);
  assert.equal(status.works, 0);
});
