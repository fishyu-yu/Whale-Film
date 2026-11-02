BEGIN;

/* 小说题材货架快照：Legado 源没有分类接口，货架是按题材关键词检索生成的，
   每次都去源站搜一遍会让首屏等十几秒（源站经常 8–20 秒才返回）。
   把每架结果落库，前台优先读库、过期了再在后台刷新，
   服务重启或换一天打开首页都不用重新抓。
   items 存作品列表的原样结构（含已代理好的封面地址），前端拿到就能直接渲染。 */

CREATE TABLE IF NOT EXISTS novel_shelf_cache(
  source_key   text NOT NULL,
  genre        text NOT NULL,
  items        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(items)='array'),
  errors       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(errors)='array'),
  refreshed_at bigint NOT NULL,
  PRIMARY KEY(source_key, genre)
);

CREATE INDEX IF NOT EXISTS idx_novel_shelf_cache_refreshed ON novel_shelf_cache(refreshed_at);

INSERT INTO schema_migrations(version) VALUES(16) ON CONFLICT DO NOTHING;
COMMIT;
