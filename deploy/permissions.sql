-- Run as the schema owner after migrations. Create yingji_app LOGIN separately
-- using your cloud provider's credential manager, never commit its password.
GRANT CONNECT ON DATABASE yingji TO yingji_app;
GRANT USAGE ON SCHEMA public TO yingji_app;
GRANT SELECT ON schema_migrations TO yingji_app;
-- 影视、漫画、小说、音乐分表存储，四张作品表权限一致。
GRANT SELECT,INSERT,UPDATE,DELETE ON movies,comics,novels,music TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON users,shelves,hero,watched,watched_imports,rate_limits,catalog_meta,catalog_counts TO yingji_app;
GRANT SELECT,INSERT,DELETE ON catalog_changes TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON reading_sources,reading_entries,reading_states TO yingji_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
