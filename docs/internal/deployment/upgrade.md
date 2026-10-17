# 升级手册（内部）

> 适用于 [production.md](production.md) 描述的单机 Docker Compose 部署。回滚见 [rollback.md](rollback.md)，备份见 [backup-recovery.md](../operations/backup-recovery.md)。
> 原则：**先备份，再升级；升级固定版本（tag 或经 CI 的 SHA），不要追分支头；迁移只用 `prisma migrate deploy`。**

## 1. 升级前检查

| #   | 检查                | 命令 / 方法                                                                                                     | 通过标准                                                                               |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1   | 目标版本已通过 CI   | GitHub Actions 中该 commit 的 `CI` 全绿                                                                         | 全部 job 通过                                                                          |
| 2   | 阅读变更            | `git log --oneline <当前SHA>..<目标SHA>`、`CHANGELOG.md`；`git diff --stat <当前>..<目标> -- prisma/migrations` | 清楚是否有迁移、环境变量变化、破坏性变更                                               |
| 3   | 迁移是否向后兼容    | 阅读新迁移 SQL：是否含 `DROP`、`ALTER ... TYPE`、`NOT NULL` 无默认值、重命名                                    | 兼容（仅新增）→ 可直接回滚代码；否则按 [rollback.md](rollback.md) §4 制定停机/恢复计划 |
| 4   | 新增/变更的环境变量 | 对比 `.env.example`：`git diff <当前>..<目标> -- .env.example docker-compose.yml`                               | 已在服务器 `.env` 中补齐                                                               |
| 5   | 磁盘空间            | `df -h /var/lib/docker /var/backups/whale-film`                                                                 | 剩余 ≥ 数据库大小的 3 倍 + 镜像构建空间                                                |
| 6   | 当前服务健康        | `docker compose ps`、`curl -s https://<域名>/api/health`                                                        | 升级前就是健康的                                                                       |
| 7   | 同步任务            | 后台 `/admin/sync`                                                                                              | 没有正在运行的同步任务（有则等待完成）                                                 |
| 8   | 选择维护窗口并通知  | —                                                                                                               | `migrate` 与重建期间会有短暂中断                                                       |

**映集片库与种子**：`migrate` 服务每次都会运行种子。确认 `.env` 中**没有** `SEED_WHALE_CATALOG=true`（否则每次升级都会覆盖后台对这些作品的修改），没有 `SEED_DEMO=true`（除非有意展示演示内容），且 `SEED_ADMIN_PASSWORD` 已清空。Compose 默认两者均为 `false`。

## 2. 升级步骤

```bash
$ cd /opt/whale-film

# 2.1 记录当前版本与镜像，供回滚使用
$ git rev-parse HEAD | tee /tmp/whale-film-prev-sha
$ docker compose images
$ docker tag cineflow-app:latest cineflow-app:rollback-$(date -u +%Y%m%d%H%M) 2>/dev/null || true
```

> 镜像名以 `docker compose images` 的输出为准（项目名为 `cineflow`，服务名为 `app`；默认镜像名通常是 `cineflow-app`，若不同请替换）。该保留标签使回滚不需要重新构建。对 `migrate` 镜像同理。

```bash
# 2.2 备份（必须成功，否则中止）
$ scripts/backup/db-backup.sh        # 退出码 0 才继续；记录输出的备份文件名

# 2.3 获取目标版本
$ git fetch --tags origin
$ git checkout --detach <目标 tag 或 SHA>
$ git rev-parse HEAD                  # 记入发布记录

# 2.4 对比并补齐 .env（见检查 4）
$ docker compose config --quiet && echo ok

# 2.5 构建新镜像（此时旧版本仍在运行）
$ docker compose build

# 2.6 应用迁移并重启：db 保持运行，migrate 先执行，成功后 app 才替换
$ docker compose up -d
$ docker compose logs --tail=100 migrate
```

预期：`migrate` 日志出现 `All migrations have been successfully applied.` 或 `No pending migrations to apply.`，容器 `Exited (0)`；`app` 重建后进入 `healthy`。

若 `migrate` 失败：`app` 不会被替换（旧容器继续运行旧代码）。**不要重复尝试盲目重启**，保存日志并按 [troubleshooting.md](../operations/troubleshooting.md#migration-失败) 处理；必要时依据 [rollback.md](rollback.md) 恢复。

## 3. 升级后验证

```bash
$ docker compose ps
$ curl -s https://<域名>/api/health                       # {"status":"ok"}
$ docker compose exec db psql -U cineflow -d cineflow -c "SELECT migration_name, finished_at IS NOT NULL AS ok FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5;"
$ docker compose logs --since=10m app | grep -iE "error|fatal"
```

回归测试（至少）：[production.md §10](production.md#10-部署验收清单) 的第 3–8、11–13 项（首页、登录、后台、目录、详情、播放、续播）；若本次变更涉及某模块，补充该模块的人工测试（[docs/testing.md](../../testing.md)）。若升级后关键行数不一致（作品、收藏、观看记录），立即停止并回滚。

## 4. 发布成功确认

全部满足才算成功：

1. `docker compose ps` 中 `app` healthy、`migrate` Exited (0)；
2. 迁移表中新迁移 `ok = t`；
3. 回归测试通过，错误日志无新增持续错误；
4. 15–30 分钟观察期内无异常告警；
5. 发布记录已填写（日期、执行人、旧/新 SHA、备份文件名、验证结果）。

确认后保留 `rollback-*` 镜像标签至少一个发布周期，再用 `docker image rm` 清理。

## 5. 特殊版本说明

### 包含 `20261017120000_metadata_media_integration` 的版本

迁移只新增列、表、索引与枚举值，唯一的数据更新是把已关联文件的 `matchStatus` 设为 `CONFIRMED`；旧代码可以在新结构上继续运行。PostgreSQL 不能删除已添加的枚举值，因此“回退迁移”不可行，回滚代码即可（见 [rollback.md](rollback.md)）。

## 6. 依赖/基础镜像升级

Dependabot 会提出 npm、GitHub Actions、Docker 基础镜像的更新 PR。合并后按本手册正常发布；Postgres **主版本**升级（如 17 → 18）不是普通镜像升级，需要 `pg_dump` / 恢复或 `pg_upgrade`，必须单独制定方案并在预发验证。
