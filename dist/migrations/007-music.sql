BEGIN;

/* 音乐独立存储。
   与影视/漫画/小说同构，便于复用分页、筛选与搜索；
   音乐特有字段放 extra：album 专辑、artist 艺人、trackCount 曲目数、discNo 碟号。 */

CREATE TABLE IF NOT EXISTS music(
 id text PRIMARY KEY, ord bigint NOT NULL DEFAULT 0, title text NOT NULL DEFAULT '', originalTitle text NOT NULL DEFAULT '', year integer,
 channel text NOT NULL DEFAULT 'music', type text NOT NULL DEFAULT 'music', genres text[] NOT NULL DEFAULT '{}', countries text[] NOT NULL DEFAULT '{}',
 language text NOT NULL DEFAULT '', director text NOT NULL DEFAULT '', runtime integer NOT NULL DEFAULT 0, summary text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
 sourceUrl text NOT NULL DEFAULT '', poster text NOT NULL DEFAULT '', backdrop text NOT NULL DEFAULT '', logo text NOT NULL DEFAULT '', py text NOT NULL DEFAULT '', pyAb text NOT NULL DEFAULT '',
 extra jsonb NOT NULL DEFAULT '{}', search_text text NOT NULL DEFAULT '', search_grams text[] NOT NULL DEFAULT '{}', title_sort text COLLATE "C" NOT NULL DEFAULT '',
 year_sort integer NOT NULL DEFAULT 0, rating_sort double precision NOT NULL DEFAULT 0,
 CHECK(jsonb_typeof(extra)='object'), CHECK(rating_sort>=0 AND rating_sort<=10), CHECK(channel='music')
);

CREATE INDEX IF NOT EXISTS idx_music_ord ON music(ord,id);
CREATE INDEX IF NOT EXISTS idx_music_newest ON music(year_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_music_rating ON music(rating_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_music_title ON music(title_sort,id);
CREATE INDEX IF NOT EXISTS idx_music_title_lookup ON music(title);
CREATE INDEX IF NOT EXISTS idx_music_genres ON music USING gin(genres);
CREATE INDEX IF NOT EXISTS idx_music_countries ON music USING gin(countries);
CREATE INDEX IF NOT EXISTS idx_music_grams ON music USING gin(search_grams);

DROP TRIGGER IF EXISTS music_counts ON music;
CREATE TRIGGER music_counts AFTER INSERT OR DELETE OR UPDATE OF genres,countries,language,poster ON music FOR EACH ROW EXECUTE FUNCTION update_catalog_counts();
DROP TRIGGER IF EXISTS music_revision ON music;
CREATE TRIGGER music_revision AFTER INSERT OR UPDATE OR DELETE ON music FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();

INSERT INTO schema_migrations(version) VALUES(7) ON CONFLICT DO NOTHING;
COMMIT;
