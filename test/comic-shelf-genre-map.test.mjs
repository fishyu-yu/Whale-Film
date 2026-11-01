import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgFixture } from './pg-fixture.mjs';

const enabled = !!(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

/* 用独立测试库验证「题材→源内分类名」映射：筛选浏览靠它把首页货架的
   归并题材展开成各源自己的分类；需要可用的 PostgreSQL。 */
test('题材→源内分类名映射：精确命中、归一键兜底与空结果', { skip: !enabled, timeout: 120000 }, async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'yingji-shelf-map-'));
  const fixture = await pgFixture({ dataDir });
  t.after(async () => { await fixture.close(); rmSync(dataDir, { recursive: true, force: true }); });
  process.env.DATABASE_URL = fixture.url;
  const shelves = await import('../backend/lib/comic-shelves.mjs');
  const now = Date.now();
  const created = await fixture.db.prepare(`INSERT INTO comic_shelf_batches(reason,status,started_at,finished_at,shelf_count,item_count)
    VALUES('test','active',?,?,2,2) RETURNING id`).get(now, now);
  const batch = Number(created.id);
  await fixture.db.prepare(`INSERT INTO comic_shelf_state(id,active_batch,updated_at) VALUES(1,?,?)`).run(batch, now);
  for (const [position, row] of [
    { sourceId: 'src-a', genre: '爱情', name: '爱情' },
    { sourceId: 'src-b', genre: '爱情', name: '愛情' },
  ].entries()) {
    await fixture.db.prepare('INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at) VALUES(?,?,?,?,?,?,?)')
      .run(batch, row.sourceId, row.genre, row.name, position, 1, now);
  }
  /* 精确命中：返回每个源入库时用的源内分类名。 */
  assert.deepEqual(await shelves.readComicShelfGenreMap('爱情'), {
    genre: '爱情',
    sources: { 'src-a': ['爱情'], 'src-b': ['愛情'] },
  });
  /* 归一键兜底：繁体写法也命中同一簇。 */
  const viaAlias = await shelves.readComicShelfGenreMap('愛情');
  assert.deepEqual(Object.keys(viaAlias.sources).sort(), ['src-a', 'src-b']);
  /* 没有这个题材：返回空映射，浏览端按归一键对实时分类兜底。 */
  assert.deepEqual(await shelves.readComicShelfGenreMap('格斗'), { genre: '格斗', sources: {} });
  assert.deepEqual(await shelves.readComicShelfGenreMap(''), { genre: '', sources: {} });
});
