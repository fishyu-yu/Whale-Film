BEGIN;

/* 漫画、小说、音乐不再落库。
   漫画与小说由源实时驱动（作品信息在 reading_virtual_works 快照与 reading_entries 条目里），
   音乐没有入库通道；「作品管理」里对应的三个分类早已下线，这里清掉遗留的空表。
   删除前请确认三表均无数据：SELECT count(*) FROM comics/novels/music; （本轮实测均为 0）。 */

DROP TABLE IF EXISTS comics;
DROP TABLE IF EXISTS novels;
DROP TABLE IF EXISTS music;

INSERT INTO schema_migrations(version) VALUES(10) ON CONFLICT DO NOTHING;
COMMIT;
