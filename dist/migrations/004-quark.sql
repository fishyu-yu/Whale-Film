BEGIN;
SELECT pg_advisory_xact_lock(184321);
CREATE TABLE quark_sources (
 id text PRIMARY KEY,
 name text NOT NULL,
 root_path text NOT NULL DEFAULT '',
 credentials text,
 status text NOT NULL DEFAULT 'DISCONNECTED',
 message text NOT NULL DEFAULT '',
 checked_at bigint,
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 busy_token text NOT NULL DEFAULT '',
 busy_until bigint NOT NULL DEFAULT 0
);
CREATE TABLE quark_login_sessions (
 id text PRIMARY KEY,
 source_id text NOT NULL REFERENCES quark_sources(id) ON DELETE CASCADE,
 admin_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 admin_version integer NOT NULL,
 payload text NOT NULL,
 expires_at bigint NOT NULL,
 last_polled bigint NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX quark_one_login_per_source ON quark_login_sessions(source_id);
CREATE INDEX quark_login_expiry ON quark_login_sessions(expires_at);
INSERT INTO schema_migrations(version) VALUES(4);
COMMIT;
