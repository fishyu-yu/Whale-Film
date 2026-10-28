BEGIN;
/* 夸克网盘接入已移除，相关表由 008-drop-quark.sql 显式删除。
   版本号保留为空迁移，确保既有部署的迁移链连续、全新部署可重放。 */
INSERT INTO schema_migrations(version) VALUES(4) ON CONFLICT DO NOTHING;
COMMIT;
