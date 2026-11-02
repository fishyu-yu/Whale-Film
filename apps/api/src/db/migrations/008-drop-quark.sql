BEGIN;
/* 夸克网盘接入整体下线：清除凭证表与登录会话表。
   幂等写法，全新部署（从未建表）与既有部署都可安全执行。 */
DROP TABLE IF EXISTS quark_login_sessions;
DROP TABLE IF EXISTS quark_sources;

INSERT INTO schema_migrations(version) VALUES(8) ON CONFLICT DO NOTHING;
COMMIT;
