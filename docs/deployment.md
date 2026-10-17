# 部署（已迁移）

部署与运维说明已整理到内部文档，请使用：

| 任务               | 文档                                                                             |
| ------------------ | -------------------------------------------------------------------------------- |
| 首次生产部署       | [internal/deployment/production.md](internal/deployment/production.md)           |
| 升级               | [internal/deployment/upgrade.md](internal/deployment/upgrade.md)                 |
| 回滚               | [internal/deployment/rollback.md](internal/deployment/rollback.md)               |
| 备份与恢复         | [internal/operations/backup-recovery.md](internal/operations/backup-recovery.md) |
| 本地开发           | [internal/deployment/development.md](internal/deployment/development.md)         |
| 定时同步、TMDB、S3 | production.md 的 §9                                                              |

## 保留的专项备注：`20261017120000_metadata_media_integration`

该迁移只新增列、表、索引与枚举值（`SourceStatus.AUTHORIZATION_REQUIRED`、`MatchStatus`、`RightsStatus`、`PlaybackStatus`、`MetadataSyncJob`、`PlaybackSession`），不删除也不改写已有数据；唯一的数据更新是把已关联文件的 `matchStatus` 设为 `CONFIRMED`。

- 升级前备份（`scripts/backup/db-backup.sh`），升级后检查“媒体提供方”“元数据”页面可以打开，已有作品、收藏、观看记录数量不变。
- 回退应用版本时不需要恢复数据库：新增列与表对旧代码不可见，旧代码可正常读写。PostgreSQL 无法删除已添加的枚举值，以后重新升级时 Prisma 会认为该迁移已经执行过。
- 不要手动编辑 `_prisma_migrations` 表或已有迁移文件。

## TMDB 合规要点

- 商业运营必须先与 TMDB 签署书面协议，再设置 `TMDB_COMMERCIAL_LICENSE_CONFIRMED=true`；未设置时生产环境拒绝调用，后台显示 `BLOCKED_BY_EXTERNAL_AUTHORIZATION`。
- 按 TMDB 条款在 `/credits` 展示标识（`TMDB_ATTRIBUTION_LOGO`）。
- TMDB 数据缓存不得超过 6 个月；许可终止时须删除全部 TMDB 内容。
