# 备份与恢复（内部）

> 脚本：[scripts/backup/db-backup.sh](../../../scripts/backup/db-backup.sh)、[scripts/backup/restore-verify.sh](../../../scripts/backup/restore-verify.sh)。
> **验证状态**：脚本通过了 `bash -n` 语法检查，并用一个假的 `docker`/`age` 命令验证了控制流（成功、数据库未就绪、空转储、校验失败、加密失败、保留期清理、校验和不符、迁移未完成），**但从未对真实的 PostgreSQL 与 Docker 运行过**（开发机没有 Docker）。首次上线前必须按 §5 做一次完整演练，并把结果记入发布记录。

## 1. 需要备份什么

| 数据                | 位置                                                           | 重要性                                                                       | 备份方式                                                                                                                                              |
| ------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 数据库   | 卷 `cineflow_db-data`                                          | **关键**：用户、作品、关联、收藏、观看进度、来源配置（含加密凭证）、审计日志 | `scripts/backup/db-backup.sh`（逻辑备份 `pg_dump -Fc`）                                                                                               |
| `.env` 与其中的密钥 | `/opt/whale-film/.env`                                         | **关键**：丢失 `CREDENTIALS_ENCRYPTION_KEY` 则数据库里的来源凭证无法解密     | 存入密码管理器/密钥库；**与数据库备份分开存放、分开授权**（见 [secrets-management.md](../security/secrets-management.md)）                            |
| Caddy 证书与账户    | 卷 `cineflow_caddy-data`                                       | 中：丢失后可重新申请，但有 CA 频率限制                                       | 可选：`docker run --rm -v cineflow_caddy-data:/data -v /var/backups/whale-film:/out alpine tar czf /out/caddy-data-$(date -u +%Y%m%d).tgz -C /data .` |
| 代码与迁移          | Git 仓库                                                       | 已在 GitHub                                                                  | 无需额外备份；记录部署的 SHA                                                                                                                          |
| 宿主机配置          | `/etc/whale-film/cron-header`、cron、`/etc/docker/daemon.json` | 低                                                                           | 记录在运维手册中，可重建                                                                                                                              |
| 视频文件            | 媒体提供方                                                     | 不在本系统内                                                                 | 由提供方负责；本系统只保存文件索引（可由同步重建）                                                                                                    |

数据库中**没有**明文凭证；来源凭证以 AES-256-GCM 加密。因此数据库备份本身不能泄露密钥，但仍包含用户邮箱、密码哈希、观看记录等隐私数据，必须加密存储并限制访问。

## 2. 备份策略（初始建议，需按数据量和 RPO/RTO 调整）

| 项目     | 建议                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------- |
| 频率     | 每日一次（低峰期，例如 UTC 19:00），每次升级前额外一次                                                                |
| 保留     | 本机保留 14 天（`RETENTION_DAYS`）；异地副本按每日 14 份 + 每周 8 份 + 每月 6 份轮换                                  |
| 加密     | 异地存储前必须加密；脚本支持 `BACKUP_AGE_RECIPIENT`（age 公钥）。**私钥离线保管，不放在备份所在服务器上**             |
| 异地     | 至少一份在另一个提供商/区域的对象存储（使用仅写权限的凭证，如 S3 `PutObject`，不授予删除权限，或启用对象锁/版本控制） |
| 访问权限 | 备份目录 `700`、文件 `600`；只有运维账户可读；异地桶只授权给备份任务和少数管理员                                      |
| 恢复目标 | RPO（可丢失数据窗口）= 备份间隔（每日备份则最多约 24 小时）。如需更小，需要引入 WAL 归档（本仓库未配置）              |

## 3. 执行备份

```bash
$ cd /opt/whale-film
$ scripts/backup/db-backup.sh
```

环境变量：`BACKUP_DIR`（默认 `/var/backups/whale-film`）、`RETENTION_DAYS`（默认 14，`0` 为不清理）、`BACKUP_AGE_RECIPIENT`（age 公钥）、`COMPOSE_DIR`。

脚本行为：检查 `docker`/`age`、获取锁（防止重叠）、确认 `db` 就绪、`pg_dump --format=custom --no-owner` 写入临时文件、检查非空并用 `pg_restore --list` 验证可读且包含 `_prisma_migrations`、移动为正式文件、写入 `.sha256`、可选 age 加密并删除明文、清理过期备份。任一步失败都以非零退出码结束（1 运行失败，2 配置/缺少工具）并删除未完成的临时文件。预期输出末行：`OK cineflow-<时间戳>.dump (<大小>)`。

### 自动化（cron）

```bash
$ crontab -e
0 19 * * * BACKUP_AGE_RECIPIENT=age1... /opt/whale-film/scripts/backup/db-backup.sh >>/var/log/whale-film-backup.log 2>&1 || logger -t whale-film "BACKUP FAILED"
```

（`age1...` 是公钥，可以出现在 crontab；私钥不能。）日志文件用 `logrotate` 轮换。**备份必须有失败告警**：至少监控“最近一次成功备份的时间”（见 [monitoring.md](monitoring.md)）。

### 异地同步

使用 `rclone`、`aws s3 cp` 等工具上传 `cineflow-*.dump.age` 与 `.sha256`，凭证仅限写入。上传后在目标端校验大小/校验和。具体工具和桶由运维选择；本仓库不绑定。

## 4. 恢复

### 4.1 只验证备份（演练，安全）

```bash
$ scripts/backup/restore-verify.sh /var/backups/whale-film/cineflow-<时间戳>.dump
# 加密备份：
$ AGE_IDENTITY=/secure/location/age.key scripts/backup/restore-verify.sh /path/cineflow-<时间戳>.dump.age
```

它会：校验 `.sha256`；启动一个**无网络、数据在内存盘**的一次性 PostgreSQL 容器；`pg_restore --exit-on-error`；确认迁移全部完成；输出 `user`、`Title`、`MediaSource`、`MediaFile`、`WatchProgress` 的行数；退出时删除容器。**不会连接生产数据库**。预期末行：`restore verified`，退出码 0。

### 4.2 恢复到生产

破坏性操作，必须按 [rollback.md §4](../deployment/rollback.md#4-恢复备份不兼容迁移或数据损坏) 的流程执行（停服务 → 备份当前状态 → 验证备份 → 恢复 → 验证）。**脚本不会自动覆盖生产库**，也不应该写成自动化。

### 4.3 灾难恢复（整机丢失）

1. 按 [production.md](../deployment/production.md) §3–§4 准备新服务器、取得代码（checkout 备份时对应的 SHA）；
2. 从密码管理器恢复 `.env`（含**原来的** `CREDENTIALS_ENCRYPTION_KEY`、`BETTER_AUTH_SECRET`）；
3. 启动空的 `db`：`docker compose up -d db`；
4. 取回最近的异地备份，解密，`restore-verify.sh` 验证；
5. 恢复到新库：`docker compose exec -T db pg_restore -U cineflow -d cineflow --no-owner --exit-on-error < cineflow-<时间戳>.dump`（新库为空，无需 `--clean`）；
6. `docker compose up -d --build`，`migrate` 会应用备份之后新增的迁移；
7. 更新 DNS 指向新服务器，等待 Caddy 申请证书；
8. 执行 [production.md §10](../deployment/production.md#10-部署验收清单)。

目标：RTO（恢复时间）需要通过演练得到，本文不做承诺。

## 5. 恢复演练计划

| 时机                      | 内容                                                                         |
| ------------------------- | ---------------------------------------------------------------------------- |
| 首次上线前                | 在生产服务器上运行一次 `db-backup.sh` 与 `restore-verify.sh`；记录耗时和结果 |
| 每月                      | 抽取最新备份运行 `restore-verify.sh`；检查行数是否合理                       |
| 每季度                    | 在临时服务器上按 §4.3 演练完整灾难恢复一次，记录 RTO                         |
| 密钥轮换/迁移到新服务器后 | 重新演练                                                                     |

演练记录（日期、备份文件、耗时、问题）保存在发布记录中。**从未演练过的备份不能视为有效备份。**

## 6. 常见问题

| 问题                              | 处理                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `database service is not ready`   | `docker compose ps`；`docker compose logs db`                                                     |
| `dump failed verification`        | 磁盘已满或 `pg_dump` 出错；`df -h`，查看 `docker compose logs db`                                 |
| 备份目录被清空/磁盘满             | 异地副本是最后防线；检查 `RETENTION_DAYS` 与容量告警                                              |
| 恢复后来源状态为错误/无法解密凭证 | `CREDENTIALS_ENCRYPTION_KEY` 与备份时不一致。找回原密钥；若已丢失，需在后台为每个来源重新填写凭证 |
| 恢复后所有用户被登出              | `BETTER_AUTH_SECRET` 不同导致会话失效，属预期；用户重新登录即可                                   |
