BEGIN;

/* 货架从「题材」维度改成「源 × 题材」维度：
   每个启用源各自抓它自己的分类，每个题材单独存一批作品。
   原来跨源抓一页再均分，多源题材每源只剩 3-4 部，单源题材又只属于一个源，
   选源后经常凑不满一行；按源存之后选任意一个源都能直接拿到 12 部。 */

ALTER TABLE comic_shelves ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT '';
ALTER TABLE comic_shelf_items ADD COLUMN IF NOT EXISTS source_id text NOT NULL DEFAULT '';

/* 老批次按作品快照里的 sourceId 回填，升级过程中首页仍可正常读取。 */
UPDATE comic_shelf_items SET source_id=coalesce(snapshot->>'sourceId','') WHERE source_id='';

CREATE TEMP TABLE shelf_split ON COMMIT DROP AS
SELECT i.batch_id, i.source_id, i.genre, s.name, s.ord, count(*)::int AS item_count, s.refreshed_at
FROM comic_shelf_items i
JOIN comic_shelves s ON s.batch_id=i.batch_id AND s.genre=i.genre
GROUP BY i.batch_id, i.source_id, i.genre, s.name, s.ord, s.refreshed_at;

ALTER TABLE comic_shelf_items DROP CONSTRAINT IF EXISTS comic_shelf_items_batch_id_genre_fkey;
ALTER TABLE comic_shelf_items DROP CONSTRAINT IF EXISTS comic_shelf_items_pkey;
ALTER TABLE comic_shelves DROP CONSTRAINT IF EXISTS comic_shelves_pkey;

DELETE FROM comic_shelves;
INSERT INTO comic_shelves(batch_id,source_id,genre,name,ord,item_count,refreshed_at)
SELECT batch_id,source_id,genre,name,ord,item_count,refreshed_at FROM shelf_split;

ALTER TABLE comic_shelves ADD PRIMARY KEY(batch_id,source_id,genre);
ALTER TABLE comic_shelf_items ADD PRIMARY KEY(batch_id,source_id,genre,work_id);
ALTER TABLE comic_shelf_items ADD CONSTRAINT comic_shelf_items_shelf_fkey
  FOREIGN KEY(batch_id,source_id,genre) REFERENCES comic_shelves(batch_id,source_id,genre) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_comic_shelves_source ON comic_shelves(batch_id,source_id,ord);

/* 批次上的货架数一直按题材计（不是源内行数），拆分后重算一次保持口径一致。 */
UPDATE comic_shelf_batches b SET
  shelf_count=(SELECT count(DISTINCT genre) FROM comic_shelves s WHERE s.batch_id=b.id),
  item_count=(SELECT coalesce(sum(item_count),0) FROM comic_shelves s WHERE s.batch_id=b.id);

INSERT INTO schema_migrations(version) VALUES(13) ON CONFLICT DO NOTHING;
COMMIT;
