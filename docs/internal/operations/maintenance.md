# 维护手册（内部）

> 定期维护清单。每项都注明频率、操作、验证。所有会改动生产的操作都应先备份、在维护窗口执行，并记录。

## 1. 周期总览

| 频率   | 项目                                                                                |
| ------ | ----------------------------------------------------------------------------------- |
| 每日   | 检查备份是否成功；查看告警；浏览 `/admin/sync` 与 `/admin/providers`                |
| 每周   | 处理 Dependabot PR；`npm audit`；检查磁盘与镜像占用；查看 `/admin/audit` 异常操作   |
| 每月   | 恢复演练（`restore-verify.sh`）；检查证书与域名到期；检查来源凭证轮换到期；系统补丁 |
| 每季度 | 完整灾难恢复演练；密钥轮换评估；第三方 Provider/TMDB 条款与兼容性检查；访问权限审计 |
| 每年   | 域名续费、GitHub Deploy Key 与访问令牌审查、基础镜像大版本评估                      |

## 2. 依赖更新与安全漏洞

- Dependabot（`.github/dependabot.yml`）每周对 npm 提出合并后的 minor/patch PR，每月对 GitHub Actions 与 Docker 基础镜像提 PR。
- 处理流程：PR 的 CI 全绿 → 阅读发布说明 → 合并 → 按 [upgrade.md](../deployment/upgrade.md) 发布。**主版本升级**（Next.js、Prisma、Better Auth、Node、PostgreSQL）需单独评估，并先在预发环境验证。
- 新增或更新依赖后运行 `npm run license:check` 并重新生成声明：`node scripts/generate-notices.mjs`；在 `docs/DEPENDENCIES.md` 登记新增直接依赖。
- 高危漏洞：CI 的 `npm audit --omit=dev --audit-level=high` 会失败。评估可利用性，优先升级；无法立即升级时记录缓解措施和期限。
- 宿主机：`sudo apt-get update && sudo apt-get -y upgrade`，内核更新后在维护窗口重启，并确认 `docker compose ps` 全部恢复（容器有 `restart: unless-stopped`）。

## 3. 数据库维护

PostgreSQL 的 autovacuum 默认启用，通常无需手工 VACUUM。需要关注：

```bash
# 数据库大小与最大的表
docker compose exec db psql -U cineflow -d cineflow -c "SELECT pg_size_pretty(pg_database_size('cineflow'));"
docker compose exec db psql -U cineflow -d cineflow -c "SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 10;"
```

- `PlaybackSession`、`AuditLog`、`SyncJob`、`MetadataSyncJob` 会持续增长，**当前没有自动清理任务**（已列入 [docs/tasks.md](../../tasks.md)）。设定保留策略前，先确认合规与排障需要；清理必须先备份，并用明确的 `WHERE ... < now() - interval` 条件在事务中执行、先 `SELECT count(*)` 确认范围。
- PostgreSQL 小版本升级：更新镜像标签 → 备份 → `docker compose pull db && docker compose up -d db`；**主版本升级需要 dump/restore 或 pg_upgrade**，单独制定方案。

## 4. 日志与磁盘

- Docker 日志轮换见 [production.md §7.4](../deployment/production.md#74-日志轮换)；
- `docker system df` 检查；`docker image prune` 清理悬空镜像（保留最近的 `rollback-*` 标签镜像）；
- 备份目录由 `RETENTION_DAYS` 自动清理，异地副本按 [backup-recovery.md](backup-recovery.md) 的保留策略。

## 5. 备份检查

每日确认最新备份存在且大小合理；每月运行 `restore-verify.sh`；每季度演练灾难恢复。详见 [backup-recovery.md](backup-recovery.md)。

## 6. 密钥与凭证轮换

按 [secrets-management.md](../security/secrets-management.md) 的轮换表执行：`BETTER_AUTH_SECRET`、`PLAYBACK_SIGNING_SECRET`、`CRON_SECRET`、数据库密码、`CREDENTIALS_ENCRYPTION_KEY`、S3 密钥、TMDB 令牌、Deploy Key。人员离职或疑似泄露时立即轮换。

## 7. 存储容量与来源

- 媒体存储（对象存储桶）的容量/费用由提供方侧监控；
- 检查 `/admin/files` 中“不可用”文件数量，确认是否是源端误删；
- 对象存储访问密钥保持最小权限（只读 + 指定前缀）。

## 8. 证书与域名

Caddy 自动续期。每月检查到期日期（见 [monitoring.md](monitoring.md)）；确认域名注册到期时间与 DNS 提供商账户安全（启用 MFA）。

## 9. 第三方 Provider 兼容性

- **TMDB**：关注 API 条款/版本变更；缓存数据不得超过 6 个月，使用 `/admin/metadata` 批量更新；获得/终止授权时更新 `TMDB_COMMERCIAL_LICENSE_CONFIRMED`；
- **S3 兼容存储**：关注端点、签名与 CORS 变更；
- **夸克**：仅当出现官方书面授权与正式 API 文档时才开发接入，遵循 [docs/provider-contract.md](../../provider-contract.md)；任何 Cookie/抓包方案一律不接受；
- 变更后运行 Provider 契约测试（`npm test`）与来源“验证连接”“播放检测”。

## 10. 维护记录

每次维护记录：日期、执行人、内容、结果、遗留问题。建议放在内部工单系统或私有仓库的 Issue 中（使用 [Issue 工作流](../github/issue-workflow.md)），不要记录任何密钥。
