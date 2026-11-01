-- Run as the schema owner after migrations. Create yingji_app LOGIN separately
-- using your cloud provider's credential manager, never commit its password.
GRANT CONNECT ON DATABASE yingji TO yingji_app;
GRANT USAGE ON SCHEMA public TO yingji_app;
GRANT SELECT ON schema_migrations TO yingji_app;
-- 影视作品表权限（漫画/小说由源实时驱动，音乐相关表已下线）。
GRANT SELECT,INSERT,UPDATE,DELETE ON movies TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON users,shelves,hero,watched,watched_imports,rate_limits,catalog_meta,catalog_counts TO yingji_app;
GRANT SELECT,INSERT,DELETE ON catalog_changes TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON reading_sources,reading_entries,reading_states,reading_virtual_works TO yingji_app;
-- 漫画首页题材货架：每天 04:00 抓取入库并切换批次。
GRANT SELECT,INSERT,UPDATE,DELETE ON comic_shelf_batches,comic_shelves,comic_shelf_items,comic_shelf_state TO yingji_app;
GRANT USAGE,SELECT ON SEQUENCE comic_shelf_batches_id_seq TO yingji_app;
-- 漫画搜索缓存：按关键词存命中结果与作品快照，24 小时有效。
GRANT SELECT,INSERT,UPDATE,DELETE ON comic_search_cache,comic_search_works TO yingji_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
