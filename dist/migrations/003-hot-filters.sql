BEGIN;
SELECT pg_advisory_xact_lock(184321);
SET LOCAL statement_timeout=0;
-- The existing US/science-fiction shelf and benchmark share this predicate.
CREATE INDEX IF NOT EXISTS idx_movies_hot_us_scifi_newest ON movies(year_sort DESC,ord,id)
 WHERE poster<>'' AND genres @> ARRAY['科幻']::text[] AND countries @> ARRAY['美国']::text[];
CREATE INDEX IF NOT EXISTS idx_movies_hot_us_scifi_ord ON movies(ord,id)
 WHERE poster<>'' AND genres @> ARRAY['科幻']::text[] AND countries @> ARRAY['美国']::text[];
INSERT INTO schema_migrations(version) VALUES(3);
COMMIT;
