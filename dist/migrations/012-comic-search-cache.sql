BEGIN;

/* 漫画搜索缓存：按「关键词 + 源 + 题材」存命中结果，不存全站作品。
   首次搜索仍然实时并发各源；完成后把「结果顺序 + 作品快照」落库，
   24 小时内同一个词（含跨浏览器、跨进程重启）直接命中，不再等源。
   作品快照用于详情/章节恢复，避免缓存结果点进去报「作品缓存已过期」。 */

CREATE TABLE IF NOT EXISTS comic_search_cache(
 key        text PRIMARY KEY,
 query      text NOT NULL,
 source     text NOT NULL DEFAULT '',
 genre      text NOT NULL DEFAULT '',
 payload    jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 item_count integer NOT NULL DEFAULT 0,
 hits       integer NOT NULL DEFAULT 0,
 created_at bigint NOT NULL,
 expires_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comic_search_cache_expiry ON comic_search_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_comic_search_cache_created ON comic_search_cache(created_at);

CREATE TABLE IF NOT EXISTS comic_search_works(
 work_id    text PRIMARY KEY,
 snapshot   jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 expires_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comic_search_works_expiry ON comic_search_works(expires_at);

INSERT INTO schema_migrations(version) VALUES(12) ON CONFLICT DO NOTHING;
COMMIT;
