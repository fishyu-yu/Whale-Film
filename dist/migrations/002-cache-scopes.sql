BEGIN;
SELECT pg_advisory_xact_lock(184321);
-- A bounded, transactional change journal lets every instance catch up in one read.
CREATE TABLE IF NOT EXISTS catalog_changes(revision bigint PRIMARY KEY,change jsonb NOT NULL);
CREATE OR REPLACE FUNCTION publish_catalog_change(payload jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rev bigint;
BEGIN
 UPDATE catalog_meta SET value=value+1 WHERE key='revision' RETURNING value INTO rev;
 IF octet_length(payload::text)>7500 THEN payload=jsonb_build_object('kind',payload->>'kind','all',true); END IF;
 INSERT INTO catalog_changes VALUES(rev,payload);
 DELETE FROM catalog_changes WHERE revision<=rev-512;
END $$;
CREATE OR REPLACE FUNCTION catalog_movie_profile(m movies) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object('id',m.id,'channel',m.channel,'genres',m.genres,'countries',m.countries,'language',m.language,'year',m.year_sort,'visible',m.poster<>'') END
$$;
CREATE OR REPLACE FUNCTION catalog_movie_card(m movies) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_array(m.id,m.ord,m.title,m.originalTitle,m.year,m.channel,m.type,m.genres,m.countries,m.language,m.director,m.poster,m.rating_sort,m.year_sort,m.title_sort)
$$;
CREATE OR REPLACE FUNCTION record_movie_changes() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE amount integer; changes jsonb;
BEGIN
 IF TG_OP='DELETE' THEN SELECT count(*) INTO amount FROM (SELECT 1 FROM before_rows LIMIT 21) s;
 ELSE SELECT count(*) INTO amount FROM (SELECT 1 FROM after_rows LIMIT 21) s; END IF;
 IF amount=0 THEN RETURN NULL; END IF;
 IF amount>20 THEN PERFORM publish_catalog_change('{"kind":"movies","all":true}'); RETURN NULL; END IF;
 IF TG_OP='UPDATE' THEN
  SELECT jsonb_agg(jsonb_build_object(
   'before',catalog_movie_profile(o),'after',catalog_movie_profile(n),
   'card',catalog_movie_card(o) IS DISTINCT FROM catalog_movie_card(n),
   'member',catalog_movie_profile(o) IS DISTINCT FROM catalog_movie_profile(n),
   'search',o.search_text IS DISTINCT FROM n.search_text OR o.search_grams IS DISTINCT FROM n.search_grams,
   'filters',jsonb_build_array(o.genres,o.countries,o.language,o.poster<>'') IS DISTINCT FROM jsonb_build_array(n.genres,n.countries,n.language,n.poster<>'')
  )) INTO changes FROM before_rows o FULL JOIN after_rows n USING(id) WHERE to_jsonb(o) IS DISTINCT FROM to_jsonb(n);
 ELSIF TG_OP='INSERT' THEN
  SELECT jsonb_agg(jsonb_build_object('before',NULL,'after',catalog_movie_profile(n),'card',true,'member',true,'search',true,'filters',true)) INTO changes FROM after_rows n;
 ELSE
  SELECT jsonb_agg(jsonb_build_object('before',catalog_movie_profile(o),'after',NULL,'card',true,'member',true,'search',true,'filters',true)) INTO changes FROM before_rows o;
 END IF;
 IF changes IS NOT NULL THEN PERFORM publish_catalog_change(jsonb_build_object('kind','movies','items',changes)); END IF;
 RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION record_catalog_config() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' AND TG_TABLE_NAME='movies' THEN
  DELETE FROM catalog_counts;
  PERFORM publish_catalog_change('{"kind":"movies","all":true}');
 ELSE PERFORM publish_catalog_change(jsonb_build_object('kind',TG_TABLE_NAME)); END IF;
 RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS movies_revision ON movies;
DROP TRIGGER IF EXISTS shelves_revision ON shelves;
DROP TRIGGER IF EXISTS hero_revision ON hero;
CREATE TRIGGER movies_insert_revision AFTER INSERT ON movies REFERENCING NEW TABLE AS after_rows FOR EACH STATEMENT EXECUTE FUNCTION record_movie_changes();
CREATE TRIGGER movies_update_revision AFTER UPDATE ON movies REFERENCING OLD TABLE AS before_rows NEW TABLE AS after_rows FOR EACH STATEMENT EXECUTE FUNCTION record_movie_changes();
CREATE TRIGGER movies_delete_revision AFTER DELETE ON movies REFERENCING OLD TABLE AS before_rows FOR EACH STATEMENT EXECUTE FUNCTION record_movie_changes();
CREATE TRIGGER movies_truncate_revision AFTER TRUNCATE ON movies FOR EACH STATEMENT EXECUTE FUNCTION record_catalog_config();
CREATE TRIGGER shelves_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON shelves FOR EACH STATEMENT EXECUTE FUNCTION record_catalog_config();
CREATE TRIGGER hero_revision AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON hero FOR EACH STATEMENT EXECUTE FUNCTION record_catalog_config();
SELECT publish_catalog_change('{"kind":"all"}');
INSERT INTO schema_migrations(version) VALUES(2);
COMMIT;
