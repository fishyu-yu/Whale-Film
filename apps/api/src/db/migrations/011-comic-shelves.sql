BEGIN;

/* 漫画首页题材货架快照：所有题材都入库，不再依赖前台实时抓取。
   每天 04:00 抓取到新批次（building → ready），06:00 发布为当天内容（active）；
   前台只读 active 批次，当天内刷新页面内容不变。
   作品快照沿用 reading_virtual_works 的结构（workId/entryId/sourceId/comicId/work），
   进程重启后仍能打开详情、目录与章节图片。 */

CREATE TABLE IF NOT EXISTS comic_shelf_batches(
 id           bigserial PRIMARY KEY,
 reason       text NOT NULL DEFAULT '',
 status       text NOT NULL DEFAULT 'building',
 started_at   bigint NOT NULL,
 finished_at  bigint,
 published_at bigint,
 shelf_count  integer NOT NULL DEFAULT 0,
 item_count   integer NOT NULL DEFAULT 0,
 message      text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS comic_shelves(
 batch_id     bigint NOT NULL REFERENCES comic_shelf_batches(id) ON DELETE CASCADE,
 genre        text NOT NULL,
 name         text NOT NULL,
 ord          integer NOT NULL DEFAULT 0,
 item_count   integer NOT NULL DEFAULT 0,
 refreshed_at bigint NOT NULL,
 PRIMARY KEY(batch_id, genre)
);

CREATE TABLE IF NOT EXISTS comic_shelf_items(
 batch_id bigint NOT NULL,
 genre    text NOT NULL,
 ord      integer NOT NULL DEFAULT 0,
 work_id  text NOT NULL,
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 PRIMARY KEY(batch_id, genre, work_id),
 FOREIGN KEY(batch_id, genre) REFERENCES comic_shelves(batch_id, genre) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comic_shelf_items_work ON comic_shelf_items(work_id);

/* 单行指针：指向当前对外发布的批次。 */
CREATE TABLE IF NOT EXISTS comic_shelf_state(
 id           integer PRIMARY KEY CHECK(id=1),
 active_batch bigint,
 updated_at   bigint NOT NULL DEFAULT 0
);

INSERT INTO schema_migrations(version) VALUES(11) ON CONFLICT DO NOTHING;
COMMIT;
