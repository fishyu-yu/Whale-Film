BEGIN;

/* 漫画、小说、影视分表存储。
   三张表结构一致，便于复用查询与写入逻辑；作品类型由所在表决定，
   channel 列保留给返回结构与前端频道判断使用。 */

CREATE TABLE IF NOT EXISTS comics(
 id text PRIMARY KEY, ord bigint NOT NULL DEFAULT 0, title text NOT NULL DEFAULT '', originalTitle text NOT NULL DEFAULT '', year integer,
 channel text NOT NULL DEFAULT 'comic', type text NOT NULL DEFAULT 'comic', genres text[] NOT NULL DEFAULT '{}', countries text[] NOT NULL DEFAULT '{}',
 language text NOT NULL DEFAULT '', director text NOT NULL DEFAULT '', runtime integer NOT NULL DEFAULT 0, summary text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
 sourceUrl text NOT NULL DEFAULT '', poster text NOT NULL DEFAULT '', backdrop text NOT NULL DEFAULT '', logo text NOT NULL DEFAULT '', py text NOT NULL DEFAULT '', pyAb text NOT NULL DEFAULT '',
 extra jsonb NOT NULL DEFAULT '{}', search_text text NOT NULL DEFAULT '', search_grams text[] NOT NULL DEFAULT '{}', title_sort text COLLATE "C" NOT NULL DEFAULT '',
 year_sort integer NOT NULL DEFAULT 0, rating_sort double precision NOT NULL DEFAULT 0,
 CHECK(jsonb_typeof(extra)='object'), CHECK(rating_sort>=0 AND rating_sort<=10), CHECK(channel='comic')
);

CREATE TABLE IF NOT EXISTS novels(
 id text PRIMARY KEY, ord bigint NOT NULL DEFAULT 0, title text NOT NULL DEFAULT '', originalTitle text NOT NULL DEFAULT '', year integer,
 channel text NOT NULL DEFAULT 'novel', type text NOT NULL DEFAULT 'novel', genres text[] NOT NULL DEFAULT '{}', countries text[] NOT NULL DEFAULT '{}',
 language text NOT NULL DEFAULT '', director text NOT NULL DEFAULT '', runtime integer NOT NULL DEFAULT 0, summary text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
 sourceUrl text NOT NULL DEFAULT '', poster text NOT NULL DEFAULT '', backdrop text NOT NULL DEFAULT '', logo text NOT NULL DEFAULT '', py text NOT NULL DEFAULT '', pyAb text NOT NULL DEFAULT '',
 extra jsonb NOT NULL DEFAULT '{}', search_text text NOT NULL DEFAULT '', search_grams text[] NOT NULL DEFAULT '{}', title_sort text COLLATE "C" NOT NULL DEFAULT '',
 year_sort integer NOT NULL DEFAULT 0, rating_sort double precision NOT NULL DEFAULT 0,
 CHECK(jsonb_typeof(extra)='object'), CHECK(rating_sort>=0 AND rating_sort<=10), CHECK(channel='novel')
);

CREATE INDEX IF NOT EXISTS idx_comics_ord ON comics(ord,id);
CREATE INDEX IF NOT EXISTS idx_comics_newest ON comics(year_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_comics_rating ON comics(rating_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_comics_title ON comics(title_sort,id);
CREATE INDEX IF NOT EXISTS idx_comics_title_lookup ON comics(title);
CREATE INDEX IF NOT EXISTS idx_comics_genres ON comics USING gin(genres);
CREATE INDEX IF NOT EXISTS idx_comics_countries ON comics USING gin(countries);
CREATE INDEX IF NOT EXISTS idx_comics_grams ON comics USING gin(search_grams);

CREATE INDEX IF NOT EXISTS idx_novels_ord ON novels(ord,id);
CREATE INDEX IF NOT EXISTS idx_novels_newest ON novels(year_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_novels_rating ON novels(rating_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_novels_title ON novels(title_sort,id);
CREATE INDEX IF NOT EXISTS idx_novels_title_lookup ON novels(title);
CREATE INDEX IF NOT EXISTS idx_novels_genres ON novels USING gin(genres);
CREATE INDEX IF NOT EXISTS idx_novels_countries ON novels USING gin(countries);
CREATE INDEX IF NOT EXISTS idx_novels_grams ON novels USING gin(search_grams);

/* 复用影视表的筛选统计与版本触发器函数。 */
DROP TRIGGER IF EXISTS comics_counts ON comics;
CREATE TRIGGER comics_counts AFTER INSERT OR DELETE OR UPDATE OF genres,countries,language,poster ON comics FOR EACH ROW EXECUTE FUNCTION update_catalog_counts();
DROP TRIGGER IF EXISTS novels_counts ON novels;
CREATE TRIGGER novels_counts AFTER INSERT OR DELETE OR UPDATE OF genres,countries,language,poster ON novels FOR EACH ROW EXECUTE FUNCTION update_catalog_counts();
DROP TRIGGER IF EXISTS comics_revision ON comics;
CREATE TRIGGER comics_revision AFTER INSERT OR UPDATE OR DELETE ON comics FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
DROP TRIGGER IF EXISTS novels_revision ON novels;
CREATE TRIGGER novels_revision AFTER INSERT OR UPDATE OR DELETE ON novels FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();

/* 迁移既有数据。触发器已就绪，新增与删除的计数增减互相抵消。 */
INSERT INTO comics SELECT * FROM movies WHERE channel = 'comic' ON CONFLICT (id) DO NOTHING;
INSERT INTO novels SELECT * FROM movies WHERE channel = 'novel' ON CONFLICT (id) DO NOTHING;
DELETE FROM movies WHERE channel IN ('comic','novel');

/* 作品分散在三张表后无法再对单表建外键，改由应用层校验归属。 */
ALTER TABLE reading_entries DROP CONSTRAINT IF EXISTS reading_entries_work_id_fkey;
ALTER TABLE reading_states DROP CONSTRAINT IF EXISTS reading_states_work_id_fkey;

INSERT INTO schema_migrations(version) VALUES(6) ON CONFLICT DO NOTHING;
COMMIT;
