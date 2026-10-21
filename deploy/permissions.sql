-- Run as the schema owner after migrations. Create yingji_app LOGIN separately
-- using your cloud provider's credential manager, never commit its password.
GRANT CONNECT ON DATABASE yingji TO yingji_app;
GRANT USAGE ON SCHEMA public TO yingji_app;
GRANT SELECT ON schema_migrations TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON movies,users,shelves,hero,watched,watched_imports,rate_limits,catalog_meta,catalog_counts TO yingji_app;
GRANT SELECT,INSERT,DELETE ON catalog_changes TO yingji_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON quark_sources,quark_login_sessions TO yingji_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
