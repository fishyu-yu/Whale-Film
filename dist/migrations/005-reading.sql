BEGIN;

/* 阅读来源：漫画/小说的取内容通道，只有管理员可配置。
   config 只保存引擎需要的约定字段，凭证类内容不在此表。 */
CREATE TABLE IF NOT EXISTS reading_sources(
 id text PRIMARY KEY,
 name text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('comic','novel')),
 engine text NOT NULL,
 enabled boolean NOT NULL DEFAULT true,
 config jsonb NOT NULL DEFAULT '{}',
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 CHECK(jsonb_typeof(config)='object')
);
CREATE INDEX IF NOT EXISTS idx_reading_sources_kind ON reading_sources(kind,enabled);

/* 作品与来源条目的映射。work_id 指向统一作品（movies 表，channel 为 comic/novel），
   同一作品可以有多个来源条目，来源删除时只清理映射。 */
CREATE TABLE IF NOT EXISTS reading_entries(
 id text PRIMARY KEY,
 work_id text NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
 source_id text NOT NULL REFERENCES reading_sources(id) ON DELETE CASCADE,
 external_id text NOT NULL,
 title text NOT NULL DEFAULT '',
 author text NOT NULL DEFAULT '',
 summary text NOT NULL DEFAULT '',
 cover text NOT NULL DEFAULT '',
 external_url text NOT NULL DEFAULT '',
 created_at bigint NOT NULL,
 updated_at bigint NOT NULL,
 UNIQUE(source_id,external_id)
);
CREATE INDEX IF NOT EXISTS idx_reading_entries_work ON reading_entries(work_id,source_id);
CREATE INDEX IF NOT EXISTS idx_reading_entries_source ON reading_entries(source_id);

/* 每账号的收藏与阅读进度。revision 用于拒绝过期写入。 */
CREATE TABLE IF NOT EXISTS reading_states(
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 work_id text NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
 favorite boolean NOT NULL DEFAULT false,
 entry_id text,
 chapter_id text,
 chapter_title text NOT NULL DEFAULT '',
 chapter_index integer NOT NULL DEFAULT 0,
 position double precision NOT NULL DEFAULT 0,
 page integer NOT NULL DEFAULT 0,
 revision integer NOT NULL DEFAULT 1,
 updated_at bigint NOT NULL,
 PRIMARY KEY(user_id,work_id),
 CHECK(position>=0 AND position<=1),
 CHECK(page>=0)
);
CREATE INDEX IF NOT EXISTS idx_reading_states_recent ON reading_states(user_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_reading_states_favorite ON reading_states(user_id,favorite) WHERE favorite;

INSERT INTO schema_migrations(version) VALUES(5) ON CONFLICT DO NOTHING;
COMMIT;
