BEGIN;

-- 阅读进度补充章节总数：历史卡片用「已看 N / M 章」绘制进度条。
ALTER TABLE reading_states ADD COLUMN IF NOT EXISTS chapter_total integer NOT NULL DEFAULT 0;

INSERT INTO schema_migrations(version) VALUES(14) ON CONFLICT DO NOTHING;
COMMIT;
