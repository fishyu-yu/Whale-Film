BEGIN;
ALTER TABLE reading_states ADD COLUMN last_visited_at bigint NOT NULL DEFAULT 0;
UPDATE reading_states SET last_visited_at=updated_at WHERE chapter_id IS NOT NULL;
CREATE INDEX idx_reading_history ON reading_states(user_id,last_visited_at DESC) WHERE last_visited_at>0;
CREATE TABLE reading_virtual_works(
 work_id text PRIMARY KEY,
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object')
);
INSERT INTO schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING;
COMMIT;
