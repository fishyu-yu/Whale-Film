BEGIN;
SELECT pg_advisory_xact_lock(184321);
CREATE TABLE IF NOT EXISTS schema_migrations(version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS movies(
 id text PRIMARY KEY, ord bigint NOT NULL DEFAULT 0, title text NOT NULL DEFAULT '', originalTitle text NOT NULL DEFAULT '', year integer,
 channel text NOT NULL DEFAULT 'movie', type text NOT NULL DEFAULT 'movie', genres text[] NOT NULL DEFAULT '{}', countries text[] NOT NULL DEFAULT '{}',
 language text NOT NULL DEFAULT '', director text NOT NULL DEFAULT '', runtime integer NOT NULL DEFAULT 0, summary text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '',
 sourceUrl text NOT NULL DEFAULT '', poster text NOT NULL DEFAULT '', backdrop text NOT NULL DEFAULT '', logo text NOT NULL DEFAULT '', py text NOT NULL DEFAULT '', pyAb text NOT NULL DEFAULT '',
 extra jsonb NOT NULL DEFAULT '{}', search_text text NOT NULL DEFAULT '', search_grams text[] NOT NULL DEFAULT '{}', title_sort text COLLATE "C" NOT NULL DEFAULT '',
 year_sort integer NOT NULL DEFAULT 0, rating_sort double precision NOT NULL DEFAULT 0,
 CHECK(jsonb_typeof(extra)='object'), CHECK(rating_sort>=0 AND rating_sort<=10)
);
CREATE TABLE IF NOT EXISTS users(
 id text PRIMARY KEY, username text NOT NULL, role text NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
 builtin integer NOT NULL DEFAULT 0 CHECK(builtin IN (0,1)), mustChangePassword integer NOT NULL DEFAULT 0 CHECK(mustChangePassword IN (0,1)),
 createdAt bigint NOT NULL DEFAULT 0, salt text NOT NULL, hash text NOT NULL, tokenVer integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users(lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_one_builtin ON users(builtin) WHERE builtin=1;
CREATE INDEX IF NOT EXISTS users_created ON users(createdAt,id);
CREATE INDEX IF NOT EXISTS users_username_prefix ON users(lower(username) text_pattern_ops);
CREATE TABLE IF NOT EXISTS shelves(id text PRIMARY KEY,idx integer NOT NULL DEFAULT 0,name text NOT NULL,channel text NOT NULL DEFAULT '',region text NOT NULL DEFAULT '',genre text NOT NULL DEFAULT '',year text NOT NULL DEFAULT '',sort text NOT NULL DEFAULT 'curated',lim integer NOT NULL DEFAULT 20,enabled integer NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS hero(idx integer PRIMARY KEY,movie_id text NOT NULL REFERENCES movies(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS watched(user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,movie_id text NOT NULL REFERENCES movies(id) ON DELETE CASCADE,at bigint NOT NULL CHECK(at>=0),PRIMARY KEY(user_id,movie_id));
CREATE INDEX IF NOT EXISTS watched_recent ON watched(user_id,at DESC,movie_id);
CREATE TABLE IF NOT EXISTS watched_imports(user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,import_id text NOT NULL,PRIMARY KEY(user_id,import_id));
CREATE TABLE IF NOT EXISTS rate_limits(key text PRIMARY KEY,started_at bigint NOT NULL,amount integer NOT NULL);
CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits(started_at);
CREATE TABLE IF NOT EXISTS catalog_meta(key text PRIMARY KEY,value bigint NOT NULL DEFAULT 1);
INSERT INTO catalog_meta VALUES('revision',1) ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS idx_movies_ord ON movies(ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_channel_ord ON movies(channel,ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_language_ord ON movies(language,ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_newest ON movies(year_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_oldest ON movies(year_sort,ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_rating ON movies(rating_sort DESC,ord,id);
CREATE INDEX IF NOT EXISTS idx_movies_title ON movies(title_sort,id);
CREATE INDEX IF NOT EXISTS idx_movies_title_lookup ON movies(title);
CREATE INDEX IF NOT EXISTS idx_movies_genres ON movies USING gin(genres);
CREATE INDEX IF NOT EXISTS idx_movies_countries ON movies USING gin(countries);
CREATE INDEX IF NOT EXISTS idx_movies_grams ON movies USING gin(search_grams);
-- Derived filter counts stay small. Do not rescan a million movies for each filter menu.
CREATE TABLE IF NOT EXISTS catalog_counts(kind text NOT NULL,value text NOT NULL,amount bigint NOT NULL DEFAULT 0,PRIMARY KEY(kind,value));
CREATE OR REPLACE FUNCTION update_catalog_counts() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
 IF TG_OP<>'INSERT' THEN
  FOR r IN SELECT 'genre' kind,unnest(OLD.genres) value UNION SELECT 'region',unnest(OLD.countries) UNION SELECT 'language',OLD.language UNION SELECT 'visible','all' WHERE OLD.poster<>'' LOOP
   UPDATE catalog_counts SET amount=amount-1 WHERE kind=r.kind AND value=r.value;
  END LOOP;
 END IF;
 IF TG_OP<>'DELETE' THEN
  FOR r IN SELECT 'genre' kind,unnest(NEW.genres) value UNION SELECT 'region',unnest(NEW.countries) UNION SELECT 'language',NEW.language UNION SELECT 'visible','all' WHERE NEW.poster<>'' LOOP
   INSERT INTO catalog_counts VALUES(r.kind,r.value,1) ON CONFLICT(kind,value) DO UPDATE SET amount=catalog_counts.amount+1;
  END LOOP;
 END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS movies_counts ON movies;
CREATE TRIGGER movies_counts AFTER INSERT OR DELETE OR UPDATE OF genres,countries,language,poster ON movies FOR EACH ROW EXECUTE FUNCTION update_catalog_counts();
CREATE OR REPLACE FUNCTION bump_catalog_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE catalog_meta SET value=value+1 WHERE key='revision'; RETURN NULL; END $$;
DROP TRIGGER IF EXISTS movies_revision ON movies;
CREATE TRIGGER movies_revision AFTER INSERT OR UPDATE OR DELETE ON movies FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
DROP TRIGGER IF EXISTS shelves_revision ON shelves;
CREATE TRIGGER shelves_revision AFTER INSERT OR UPDATE OR DELETE ON shelves FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
DROP TRIGGER IF EXISTS hero_revision ON hero;
CREATE TRIGGER hero_revision AFTER INSERT OR UPDATE OR DELETE ON hero FOR EACH STATEMENT EXECUTE FUNCTION bump_catalog_revision();
INSERT INTO schema_migrations(version) VALUES(1) ON CONFLICT DO NOTHING;
COMMIT;
