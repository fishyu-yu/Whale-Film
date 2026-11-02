BEGIN;

/* 小说目录与正文缓存：源站一次请求要 5–20 秒，同一本书的目录、同一章正文
   在第二次打开（或换设备）时应该直接命中原样内容，不再打源站。
   目录变动很少，缓存 6 小时；正文是静态的，缓存 24 小时。
   漫画走虚拟条目（内存 + 图片票据），不进这张表。 */

CREATE TABLE IF NOT EXISTS reading_cache(
  cache_key    text PRIMARY KEY,
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  refreshed_at bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_cache_kind_time ON reading_cache(kind, refreshed_at);

INSERT INTO schema_migrations(version) VALUES(17) ON CONFLICT DO NOTHING;
COMMIT;
