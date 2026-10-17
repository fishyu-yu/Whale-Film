# 监控手册（内部）

> 现状：应用**没有**内置指标端点（没有 Prometheus `/metrics`），日志为 pino JSON 写入标准输出，健康检查接口是 `GET /api/health`。本文只使用现有能力，并给出不引入大型监控栈的最小方案。阈值均为**初始值**，上线后需根据真实负载和误报率调整。

## 1. 现有可观测性来源

| 来源              | 内容                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `GET /api/health` | 200 `{"status":"ok"}`；数据库不可达时 503。适合外部探测                                                  |
| Docker            | `docker compose ps`（healthy/unhealthy、重启次数）、`docker stats`、`docker events`                      |
| 应用日志          | `docker compose logs app`（pino JSON；`LOG_LEVEL` 控制；已对 `*.secrets`、`*.password`、`*.token` 脱敏） |
| 后台页面          | `/admin/sync`（同步任务状态与日志）、`/admin/providers`（来源/TMDB 状态）、`/admin/audit`（操作日志）    |
| 数据库            | `PlaybackSession`（`status`、`errorCode`）、`SyncJob`、`MetadataSyncJob`、`pg_stat_activity`             |
| 系统              | `df`、`free`、`uptime`、证书到期日期                                                                     |

## 2. 最小监控方案

1. **外部可用性探测**：使用任一外部探测服务（如 UptimeRobot、Better Stack、自建 Uptime Kuma 等，**按团队合规要求选择**）每 1 分钟请求 `https://<域名>/api/health`，期望 200 且正文含 `"status":"ok"`；同时探测首页。连续 3 次失败告警。
2. **宿主机指标**：安装 `node_exporter` 或使用云厂商的主机监控；没有现成工具时，用 cron 执行下文的巡检脚本并通过邮件/IM Webhook 推送。
3. **日志**：按 §3 的关键字定期检索；需要集中日志时再引入 Loki/ELK 等，**当前不是必须**。
4. **备份**：监控“最近一次成功备份时间”，见 §4。

## 3. 指标与建议阈值

| 项目          | 采集方法                                                                                                                                                               | 初始告警阈值                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 服务可用性    | 外部探测 `/api/health`                                                                                                                                                 | 连续 3 分钟失败                                        |
| 容器状态      | `docker compose ps --format json`，检查 `app` 非 `healthy`、`caddy`/`db` 非 running                                                                                    | 持续 > 2 分钟                                          |
| 容器重启      | `docker inspect -f '{{.RestartCount}}' $(docker compose ps -q app)`                                                                                                    | 24 小时内增加 ≥ 3                                      |
| CPU           | 主机监控                                                                                                                                                               | 5 分钟平均 > 80%                                       |
| 内存          | 主机监控 / `docker stats --no-stream`；`OOMKilled`                                                                                                                     | 可用内存 < 15%，或任何 OOMKilled                       |
| 磁盘          | `df -h /var/lib/docker /var/backups`                                                                                                                                   | 使用率 > 80% 警告，> 90% 严重                          |
| API 错误率    | 无内置指标；统计 Caddy/应用日志中的 5xx：`docker compose logs --since=5m caddy \| grep -c '"status":5'`（Caddy 默认访问日志需启用，**当前 Caddyfile 未启用访问日志**） | 5 分钟内 5xx > 5% 的请求                               |
| 登录失败      | 数据库中没有登录失败计数，应用默认也不输出失败登录日志（**未验证**）；可行方式是启用 Caddy 访问日志后统计 `/api/auth/sign-in/*` 的 4xx/429                             | 单 IP 1 小时 > 30 次，或总量突增 5 倍                  |
| 数据库连接    | `psql -c "SELECT count(*) FROM pg_stat_activity"`                                                                                                                      | > `DATABASE_POOL_MAX` × 0.8；或健康检查 503            |
| Provider 健康 | 后台 `/admin/providers`；`MediaSource.status` ≠ `CONNECTED`                                                                                                            | 任一生产来源非 CONNECTED 超过 15 分钟                  |
| 同步失败率    | `SELECT status, count(*) FROM "SyncJob" WHERE "createdAt" > now() - interval '1 day' GROUP BY 1;`                                                                      | 24 小时内 `FAILED` 占比 > 20%，或最近成功同步 > 2×间隔 |
| 同步任务积压  | 同上，`status` 为`QUEUED`/`RUNNING` 且心跳超过 10 分钟                                                                                                                 | 存在 > 10 分钟无心跳的任务（应用会自动标记为中断）     |
| 播放失败率    | `SELECT count(*) FILTER (WHERE status='FAILED')::float / NULLIF(count(*),0) FROM "PlaybackSession" WHERE "createdAt" > now() - interval '1 hour';`                     | 1 小时内 > 10%（且样本 ≥ 50）                          |
| 证书有效期    | `echo \| openssl s_client -connect <域名>:443 -servername <域名> 2>/dev/null \| openssl x509 -noout -enddate`                                                          | < 14 天（Caddy 通常在到期前 30 天自动续期）            |
| 备份新鲜度    | `find /var/backups/whale-film -name 'cineflow-*.dump*' -mtime -1 \| grep -q .`                                                                                         | 超过 26 小时没有新备份                                 |

> `SyncJob`/`PlaybackSession` 的具体状态取值以 `prisma/schema.prisma` 为准（`PlaybackStatus` = ACTIVE / FAILED / REVOKED；`SyncStatus` = QUEUED / RUNNING / SUCCEEDED / FAILED）。上表 SQL 在生产使用前请先在只读副本或预发库运行确认。

## 4. 巡检脚本示例

仓库**不包含**自动告警脚本，下面是一个可按需保存到服务器（例如 `/usr/local/bin/whale-film-check`）并由 cron 调用的最小示例。示例未经长期运行验证，使用前先手动执行：

```bash
#!/usr/bin/env bash
set -u
cd /opt/whale-film || exit 2
status=0
curl -fsS --max-time 10 https://<域名>/api/health | grep -q '"status":"ok"' || { echo "health FAIL"; status=1; }
docker compose ps --format '{{.Service}} {{.Health}} {{.State}}' | grep -E 'app (unhealthy|starting)|db (unhealthy)' && status=1
[ "$(df --output=pcent /var/lib/docker | tail -1 | tr -dc 0-9)" -lt 90 ] || { echo "disk > 90%"; status=1; }
find /var/backups/whale-film -name 'cineflow-*.dump*' -mtime -1 | grep -q . || { echo "no backup in 24h"; status=1; }
exit $status
```

将非零退出转为告警（如 cron 的邮件、或调用 IM Webhook），并避免在告警内容中包含密钥。

## 5. 告警处理

| 告警           | 首先做什么                                                              |
| -------------- | ----------------------------------------------------------------------- |
| 服务不可用     | [troubleshooting.md](troubleshooting.md) “首页无法加载”“数据库连接失败” |
| 磁盘 > 90%     | `docker system df`，清理未使用镜像/旧日志/旧备份（确认后）              |
| Provider 异常  | “Provider 授权失效”                                                     |
| 播放失败率升高 | “播放问题”，先看 `errorCode` 分布                                       |
| 备份缺失       | 立即手动执行 `scripts/backup/db-backup.sh`，并排查 cron                 |

## 6. 后续可选改进（未实现）

- 为应用增加结构化请求日志/指标端点；
- 在 Caddyfile 启用访问日志（JSON）以便统计状态码与延迟；
- 引入 Prometheus + Grafana 或托管监控；
- 增加就绪探针（readiness）与独立存活探针。
