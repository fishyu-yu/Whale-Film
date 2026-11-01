BEGIN;

-- 历史/收藏自带作品快照：源被停用、被删除，或虚拟作品快照丢失后，仍能看出
-- 这条记录是哪部作品、哪个来源、第几话，不再依赖 reading_virtual_works 的内连接。
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_title text NOT NULL DEFAULT '';
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_author text NOT NULL DEFAULT '';
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_poster text NOT NULL DEFAULT '';
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_source text NOT NULL DEFAULT '';
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_channel text NOT NULL DEFAULT '';
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS work_source_id text NOT NULL DEFAULT '';

-- 回填漫画：从已有的虚拟作品快照里取。
UPDATE reading_states st SET
  work_title = COALESCE(NULLIF(st.work_title, ''), v.snapshot->'work'->>'title', ''),
  work_author = COALESCE(NULLIF(st.work_author, ''), v.snapshot->'work'->>'author', v.snapshot->'work'->>'director', ''),
  work_poster = COALESCE(NULLIF(st.work_poster, ''), v.snapshot->'work'->>'poster', ''),
  work_source = COALESCE(NULLIF(st.work_source, ''), v.snapshot->'work'->>'sourceName', ''),
  work_channel = COALESCE(NULLIF(st.work_channel, ''), 'comic'),
  work_source_id = COALESCE(NULLIF(st.work_source_id, ''), v.snapshot->>'sourceId', '')
FROM reading_virtual_works v
WHERE v.work_id = st.work_id AND st.work_title = '';

-- 回填小说：从阅读条目里取（同作品多来源时取最早一条）。
UPDATE reading_states st SET
  work_title = e.title,
  work_author = COALESCE(e.author, ''),
  work_poster = COALESCE(e.cover, ''),
  work_channel = COALESCE(NULLIF(st.work_channel, ''), 'novel')
FROM (
  SELECT DISTINCT ON (work_id) work_id, title, author, cover
  FROM reading_entries ORDER BY work_id, created_at
) e
WHERE e.work_id = st.work_id AND st.work_title = '';

INSERT INTO schema_migrations(version) VALUES(15) ON CONFLICT DO NOTHING;
COMMIT;
