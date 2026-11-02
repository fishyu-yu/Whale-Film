# 备份与恢复（映集 v2 重写）

## 本次备份

| 项 | 值 |
|---|---|
| 文件 | `backups/yingji-2026-11-03-pre-rewrite.dump` |
| 格式 | `pg_dump --format=custom --no-owner`（PostgreSQL 18.4） |
| 校验和 | 见 `backups/yingji-2026-11-03-pre-rewrite.dump.sha256` |
| 内容 | 24 张表（含 `users`、`movies`、`watched`、`reading_*`、`comic_*`、`novel_shelf_cache`、`schema_migrations`） |
| 逻辑副本 | `backups/yingji-pre-rewrite-2026-11-03.json`（逐表 JSON，便于人工核对） |

生成命令：

```bash
pg_dump --format=custom --no-owner \
  --file=backups/yingji-2026-11-03-pre-rewrite.dump \
  "$DATABASE_URL"
```

## 恢复

```bash
# 1. 校验备份未被损坏
sha256sum -c backups/yingji-2026-11-03-pre-rewrite.dump.sha256

# 2. 恢复到空库（库名按实际环境替换）
createdb yingji_restore
pg_restore --no-owner --dbname="$RESTORE_DATABASE_URL" \
  backups/yingji-2026-11-03-pre-rewrite.dump

# 3. 校验行数（应与备份时一致）
psql "$RESTORE_DATABASE_URL" -c "SELECT count(*) FROM users;"
psql "$RESTORE_DATABASE_URL" -c "SELECT count(*) FROM movies;"
psql "$RESTORE_DATABASE_URL" -c "SELECT count(*) FROM reading_states;"
```

恢复只用于回滚，不要在生产库上直接 `pg_restore --clean`；先恢复到新库、比对后再切换连接串。

## 数据迁移脚本

`apps/api/src/scripts/migrate-data.ts`（构建后为 `apps/api/dist/scripts/migrate-data.js`）：

- 以主键为准，只补齐目标库缺失的行，`ON CONFLICT DO NOTHING`，**可重复执行**。
- 每张表一个事务，并按表名取 advisory lock，避免并发重复写入。
- 迁移前后对每张表做 `count(*)` 与 `md5(string_agg(...))` 校验和比对。
- 同一库运行时只做校验；`--source` 与 `--target` 不同时才复制。
- `--dry-run` 只统计不写入。

```bash
node apps/api/dist/scripts/migrate-data.js \
  --source="$OLD_DATABASE_URL" \
  --target="$NEW_DATABASE_URL"
```

### 演练记录（2026-11-03）

1. 用 `CREATE DATABASE … TEMPLATE yingji` 生成两份生产库副本 `yingji_copy1`、`yingji_copy2`。
2. 在 `yingji_copy1` 上人为删除 3 部影片、5 条阅读进度、3 条观影记录，制造差异。
3. 执行迁移：补齐 8 行，随后再执行一次，**0 行写入**（幂等）。
4. 对 13 张关键表比对行数与校验和：全部一致。
5. 在 `yingji_copy2` 上原样执行两遍：均 0 行写入。

| 表 | 行数 | 校验和一致 |
|---|---|---|
| users | 1 | 是 |
| movies | 168 | 是 |
| watched | 3 | 是 |
| reading_states | 53 | 是 |
| reading_entries | 775 | 是 |
| reading_sources | 22 | 是 |
| reading_virtual_works | 1755 | 是 |
| comic_shelf_items | 2562 | 是 |
| comic_shelves | 219 | 是 |
| novel_shelf_cache | 12 | 是 |
| comic_search_works | 834 | 是 |

## 注意

- 旧库 `movies` 等表的驼峰列名在 PostgreSQL 中被折叠成小写（`originaltitle`、`sourceurl`、`pyab`、`mustchangepassword`、`createdat`、`tokenver`）。迁移脚本直接按真实列名复制，新 API 在数据层统一映射回驼峰。
- `comic_home_shelves` 是旧站遗留表（302 行），迁移脚本原样复制，不参与新站读写。
