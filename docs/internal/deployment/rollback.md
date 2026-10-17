# 回滚手册（内部）

> 配套：[upgrade.md](upgrade.md) · [备份与恢复](../operations/backup-recovery.md)
> **数据库迁移的“回滚”不是自动安全操作**：Prisma 没有自动 down 迁移，PostgreSQL 也无法删除已添加的枚举值。回滚的首选是“回退应用版本，保留向后兼容的数据库结构”；只有结构不兼容或数据被破坏时才恢复备份，而恢复会丢失备份之后产生的数据。

## 1. 决策

```text
升级后出现问题
 ├─ 迁移没有执行/失败，旧容器仍在运行        → §2 无需回滚，修复后重试
 ├─ 迁移已执行，且只“新增”结构（向后兼容）  → §3 仅回退应用版本（首选）
 └─ 迁移不兼容，或数据被错误改写/损坏         → §4 恢复备份（有数据丢失窗口）
```

判断迁移是否向后兼容：阅读 `prisma/migrations/<新迁移>/migration.sql`。仅含 `CREATE TABLE`、`ADD COLUMN`（可空或有默认值）、`CREATE INDEX`、`ADD VALUE`（枚举）可视为兼容；含 `DROP`、`RENAME`、改列类型、给已有列加 `NOT NULL`、数据批量 `UPDATE` 的需要谨慎，按不兼容处理。

## 2. 迁移失败（旧版本仍在运行）

`migrate` 失败时 `app` 不会被重建。保存 `docker compose logs migrate`，确认 `curl -s https://<域名>/api/health` 仍正常。问题在于新迁移本身，需要修复迁移后在新版本重新发布；**不要**手动编辑 `_prisma_migrations` 表。若 Prisma 报告迁移处于“失败”状态，参考 Prisma 文档的 `migrate resolve` 流程，并先做备份、在预发环境演练。

## 3. 仅回退应用版本（首选）

适用于兼容迁移，不需要停止数据库。

```bash
$ cd /opt/whale-film
$ cat /tmp/whale-film-prev-sha                  # 升级前记录的 SHA（也应在发布记录中）
$ git checkout --detach <旧 SHA>
```

### 3.1 使用保留的旧镜像（最快，无需重新构建）

```bash
$ docker image ls | grep cineflow
$ docker tag cineflow-app:rollback-<时间戳> cineflow-app:latest
$ docker compose up -d --no-build app
```

`--no-build` 让 Compose 使用本地已有镜像；`depends_on` 仍会先运行 `migrate`。如果旧镜像的 `migrate` 阶段已被清理，用 `docker compose up -d --no-deps --no-build app` 只替换 `app`（旧代码不需要新迁移）。

### 3.2 重新构建旧版本

```bash
$ docker compose build && docker compose up -d
```

旧版本的 `migrate` 会运行 `prisma migrate deploy`。数据库里多出旧代码不认识的迁移记录时，Prisma 的行为是提示数据库“领先”于迁移目录；如 `migrate` 因此失败，请改用 `docker compose up -d --no-deps app`，让旧 `app` 直接连接现有数据库（兼容迁移下旧代码可正常读写）。

### 3.3 环境变量回滚

`.env` 不在 Git 中。升级前如修改过 `.env`，保留一份旧副本（`cp .env .env.pre-<日期>`，权限 600，**不要**放进仓库）；回滚时还原并 `docker compose up -d`。密钥类变量（`BETTER_AUTH_SECRET` 等）不要因回滚而改回旧值，除非本次升级轮换了它们——轮换会使会话/播放令牌失效，回滚旧值会让它们再次可用，需要评估泄露风险。

### 3.4 验证

[upgrade.md §3](upgrade.md#3-升级后验证) 的全部检查，另外确认：新功能产生的数据（新列、新表）对旧版本不可见但**未丢失**，再次升级时仍可使用。

## 4. 恢复备份（不兼容迁移或数据损坏）

> 这是破坏性操作，会用备份覆盖当前数据库，备份之后的所有新数据（注册、观看进度、收藏、后台修改）都会丢失。执行前：宣布维护、记录当前时间、**先对当前（损坏的）数据库再做一次备份**留作取证和数据找回。需要两位运维人员确认。

```bash
$ cd /opt/whale-film
# 4.1 停止写入方
$ docker compose stop app caddy
# 4.2 备份当前状态（即使它已损坏）
$ scripts/backup/db-backup.sh
# 4.3 选择要恢复的备份并验证（在一次性容器中，不碰生产库）
$ scripts/backup/restore-verify.sh /var/backups/whale-film/cineflow-<时间戳>.dump
# 4.4 退回到与该备份结构匹配的代码版本
$ git checkout --detach <备份时对应的 SHA>
```

确认以上都通过后，才对生产库执行恢复（`--clean --if-exists` 会先删除对象再重建）：

```bash
$ docker compose exec -T db pg_restore -U cineflow -d cineflow --clean --if-exists --no-owner --exit-on-error < /var/backups/whale-film/cineflow-<时间戳>.dump
$ docker compose build && docker compose up -d
```

加密备份（`.age`）需先用 `age -d -i <私钥> -o restore.dump <文件>.age` 解密到权限 700 的临时目录，用后立即删除。

验证：`_prisma_migrations` 与备份时一致、行数符合预期、[production.md §10](production.md#10-部署验收清单) 第 1–8、11–13 项通过。恢复后评估备份之后丢失的数据范围，必要时通知受影响用户。

## 5. 回滚后

1. 记录事件时间线与根因，更新 CHANGELOG 或发布记录；
2. 在修复版本发布前，禁止重复发布同一个有问题的版本；
3. 如果迁移不向后兼容，在后续迁移中采用“扩展–迁移–收缩”（expand/contract）策略：先新增并双写/回填，下个版本再删除旧结构。

## 6. 预防

- 迁移保持向后兼容；不兼容变更拆成两次发布；
- 每次升级前备份并通过 `restore-verify.sh` 定期演练；
- 保留上一版镜像标签；
- 发布记录中写明旧/新 SHA 和备份文件名。
