import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgFixture } from './pg-fixture.mjs';

const enabled = !!(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

/* 用独立测试库验证「按源入库→切换→沿用→删旧批次」与读接口；需要可用的 PostgreSQL。 */
test('货架批次切换：新批次立即生效、缺失的源×题材沿用旧内容、旧批次删除', { skip: !enabled, timeout: 120000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'yingji-shelves-'));
  const fixture = await pgFixture({ dataDir });
  t.after(async () => { await fixture.close(); rmSync(dataDir, { recursive: true, force: true }); });
  process.env.DATABASE_URL = fixture.url;
  const shelves = await import('../backend/lib/comic-shelves.mjs');

  const now = Date.now();
  const work = (id, sourceId = 'src-a', sourceName = '源A') => ({
    id, title: '作品' + id, channel: 'comic', type: 'comic',
    poster: 'assets/reading-cover.svg', sourceId, sourceName,
  });
  /* 每个货架都属于某个源：同一题材在不同源是两行。 */
  async function makeBatch(status, rows) {
    const genres = [...new Set(rows.map(row => row.genre))];
    const created = await fixture.db.prepare(`INSERT INTO comic_shelf_batches(reason,status,started_at,finished_at,shelf_count,item_count)
      VALUES('test',?,?,?,?,?) RETURNING id`).get(status, now, now, genres.length, rows.reduce((sum, row) => sum + row.works.length, 0));
    const id = Number(created.id);
    for (const row of rows) {
      await fixture.db.prepare('INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, row.sourceId, row.genre, row.genre, genres.indexOf(row.genre), row.works.length, now);
      for (const [position, item] of row.works.entries()) {
        const snapshot = { workId: item.id, entryId: 've-' + item.id, sourceId: item.sourceId, sourceName: item.sourceName, comicId: 'c-' + item.id, work: item };
        await fixture.db.prepare('INSERT INTO comic_shelf_items(batch_id,source_id,genre,ord,work_id,snapshot) VALUES(?,?,?,?,?,?::jsonb)')
          .run(id, row.sourceId, row.genre, position, item.id, JSON.stringify(snapshot));
      }
    }
    return id;
  }

  const oldBatch = await makeBatch('active', [
    { sourceId: 'src-a', genre: '冒险', works: [work('a1'), work('a2')] },
    { sourceId: 'src-b', genre: '科幻', works: [work('s1', 'src-b', '源B')] },
  ]);
  await fixture.db.prepare('INSERT INTO comic_shelf_state(id,active_batch,updated_at) VALUES(1,?,?)').run(oldBatch, now);

  const freshBatch = await makeBatch('ready', [
    { sourceId: 'src-a', genre: '冒险', works: [work('n1')] },
    /* 同一题材另一个源：读库时应按源区分，不能互相串。 */
    { sourceId: 'src-b', genre: '冒险', works: [work('m1', 'src-b', '源B')] },
  ]);
  const published = await shelves.publishComicShelfSnapshot({ batch: freshBatch });
  assert.equal(published.ok, true);

  const rows = await fixture.db.prepare('SELECT batch_id,source_id,genre,item_count FROM comic_shelves ORDER BY genre,source_id').all();
  assert.deepEqual(rows.map(row => [Number(row.batch_id), row.source_id, row.genre, Number(row.item_count)]), [
    [freshBatch, 'src-a', '冒险', 1],
    [freshBatch, 'src-b', '冒险', 1],
    /* 这一轮没抓到的「科幻 / 源B」整组沿用旧内容。 */
    [freshBatch, 'src-b', '科幻', 1],
  ]);
  const batches = await fixture.db.prepare('SELECT id,shelf_count,item_count FROM comic_shelf_batches').all();
  assert.deepEqual(batches.map(row => Number(row.id)), [freshBatch]);
  /* 货架数按题材计：冒险 + 科幻 = 2，不是 3 行。 */
  assert.equal(Number(batches[0].shelf_count), 2);
  assert.equal(Number(batches[0].item_count), 3);

  const index = await shelves.readComicShelfIndex();
  assert.equal(index.batch, freshBatch);
  assert.deepEqual(index.shelves.map(item => item.genre), ['冒险', '科幻']);
  assert.ok(index.refreshedAt > 0);

  /* 不选源：跨源混合，但同一部作品不重复。 */
  const mixed = await shelves.readComicShelfItems('冒险');
  assert.deepEqual(mixed.items.map(item => item.id).sort(), ['m1', 'n1']);

  /* 选了源：只读该源自己的货架。 */
  assert.deepEqual((await shelves.readComicShelfItems('冒险', { source: 'src-a' })).items.map(item => item.id), ['n1']);
  assert.deepEqual((await shelves.readComicShelfItems('冒险', { source: 'src-b' })).items.map(item => item.id), ['m1']);
  const carried = await shelves.readComicShelfItems('科幻', { source: 'src-b' });
  assert.deepEqual(carried.items.map(item => item.id), ['s1']);

  const filtered = await shelves.readComicShelfIndex({ source: 'src-b' });
  assert.deepEqual(filtered.shelves.map(item => item.genre), ['冒险', '科幻']);
  /* 没有快照的源退回「全部作品」实时兜底，不会给用户一个空白首页。 */
  const missing = await shelves.readComicShelfIndex({ source: 'src-c' });
  assert.equal(missing.fallback, true);
  assert.deepEqual(missing.shelves.map(item => item.genre), ['__all__']);
  assert.equal((await shelves.readComicShelfItems('友情', { source: 'src-b' })), null);

  const restored = await shelves.restoreComicShelfWork('s1');
  assert.equal(restored.work.id, 's1');
  assert.equal(await shelves.restoreComicShelfWork('missing'), null);

  /* 停用/删除源后立即摘掉它的作品：src-b 两行都消失，只剩冒险 / src-a。 */
  assert.equal(await shelves.removeComicShelfSources(['src-b']), 2);
  const afterRemoval = await shelves.readComicShelfIndex();
  assert.deepEqual(afterRemoval.shelves.map(item => item.genre), ['冒险']);
  assert.equal(await shelves.readComicShelfItems('科幻'), null);
  assert.equal(await shelves.restoreComicShelfWork('s1'), null);
  const batch = await fixture.db.prepare('SELECT shelf_count,item_count FROM comic_shelf_batches WHERE id=?').get(freshBatch);
  assert.equal(Number(batch.shelf_count), 1);
  assert.equal(Number(batch.item_count), 1);
});
