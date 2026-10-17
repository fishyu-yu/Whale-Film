# 故障排查手册（内部）

> 格式：症状 → 常见原因 → 检查命令 → 解决步骤 → 预防。命令默认在服务器 `/opt/whale-film` 中执行（Docker Compose 部署）。
> 排查时**不要**把含密钥的输出（`docker compose config`、`.env`、完整请求头/Cookie）贴到工单或聊天。

先看全局状态：

```bash
docker compose ps
docker compose logs --since=30m --tail=200 app
curl -s https://<域名>/api/health
```

## 目录

[服务无法启动](#服务无法启动) · [数据库连接失败](#数据库连接失败) · [Migration 失败](#migration-失败) · [登录失败与会话失效](#登录失败与会话失效) · [首页无法加载](#首页无法加载) · [元数据异常与 TMDB](#元数据异常与-tmdb) · [Provider 授权失效与夸克](#provider-授权失效与夸克) · [同步与匹配失败](#同步与匹配失败) · [播放问题](#播放问题) · [HTTPS 证书](#https-证书异常) · [健康检查失败](#docker-健康检查失败)

## 服务无法启动

- **症状**：`docker compose up -d` 报错；`app` 不断重启或不出现。
- **常见原因**：`.env` 缺少必填变量；`migrate` 失败导致 `app` 不启动；端口 80/443 被占用；磁盘/内存不足；镜像构建失败。
- **检查**：
  ```bash
  docker compose config --quiet            # 缺变量会指出名称
  docker compose ps -a
  docker compose logs migrate | tail -50
  sudo ss -tlnp | grep -E ':(80|443)\b'
  df -h; free -m
  ```
- **解决**：补齐 `.env`；按下文处理 migrate；释放端口（停止占用的 nginx/apache）；清理磁盘（`docker image prune`，确认后）；内存不足时加 swap 或升配后重新 `docker compose build`。
- **预防**：升级前走 [upgrade.md](../deployment/upgrade.md) 检查表；磁盘/内存告警（[monitoring.md](monitoring.md)）。

## 数据库连接失败

- **症状**：`/api/health` 返回 503 `{"status":"degraded","database":"unreachable"}`；页面 500；日志出现 `P1001`/`P1017`/认证失败。
- **常见原因**：`db` 容器未运行/不健康；`.env` 中 `POSTGRES_PASSWORD` 与数据卷中实际密码不一致（改了 `.env` 但没改数据库）；连接池耗尽（`DATABASE_POOL_MAX` 太小或连接泄露）；磁盘已满导致 PostgreSQL 停止。
- **检查**：
  ```bash
  docker compose ps db && docker compose logs --tail=100 db
  docker compose exec db pg_isready -U cineflow -d cineflow
  docker compose exec db psql -U cineflow -d cineflow -c "SELECT count(*), state FROM pg_stat_activity GROUP BY state;"
  df -h /var/lib/docker
  ```
- **解决**：`db` 未运行 → `docker compose up -d db`；密码不一致 → 按 [production.md §6.3](../deployment/production.md#63-数据库密码) 同步；连接过多 → 调整 `DATABASE_POOL_MAX` 并重启 `app`；磁盘满 → 释放空间后重启 `db`。
- **预防**：磁盘告警；不要在生产改 `POSTGRES_PASSWORD` 而不改数据库。

## Migration 失败

- **症状**：`migrate` 容器 `Exited (1)`，`app` 未启动或仍是旧版本。
- **常见原因**：数据库不可达；迁移 SQL 与现有数据冲突（唯一约束、NOT NULL）；之前有迁移处于失败状态；有人手工改了表结构（schema drift）。
- **检查**：
  ```bash
  docker compose logs migrate | tail -80
  docker compose exec db psql -U cineflow -d cineflow -c "SELECT migration_name, started_at, finished_at, logs FROM _prisma_migrations ORDER BY started_at DESC LIMIT 5;"
  ```
- **解决**：先 `scripts/backup/db-backup.sh`。读日志定位原因；数据冲突 → 在预发库复现并写数据修复步骤；**不要**手工编辑 `_prisma_migrations`、**不要**运行 `migrate reset` / `db push`。无法快速修复 → 回滚到上一版本（旧容器仍在运行，见 [rollback.md §2](../deployment/rollback.md)）。
- **预防**：新迁移先在含生产数据副本的预发环境演练；保持迁移向后兼容。

## 登录失败与会话失效

- **症状**：无法登录；登录后立即掉线；所有人同时被登出；反复提示错误密码。
- **常见原因**：`BETTER_AUTH_URL`（= `https://<CINEFLOW_DOMAIN>`）与浏览器访问地址不一致（含 `www`、端口）；`BETTER_AUTH_SECRET` 被更换（所有会话失效，属预期）；登录限流（生产 3 次/10 秒）；账号被封禁；系统时间不准；经代理后 Cookie 未带 `Secure`。
- **检查**：
  ```bash
  docker compose logs --since=15m app | grep -iE "auth|session|rate"
  docker compose exec -T db psql -U cineflow -d cineflow -c "SELECT email, role, banned FROM \"user\" WHERE email = '<邮箱>';"
  timedatectl
  ```
  浏览器开发者工具查看 `/api/auth/*` 请求的状态码与 Set-Cookie 属性。
- **解决**：核对域名与 `.env`；限流等待 10 秒；解封用户（后台 `/admin/users`）；管理员密码遗忘 → 在后台由其他管理员处理，或按 §首个管理员恢复。
- **首个管理员恢复**：没有其他管理员时，设置 `SEED_ADMIN_EMAIL` 为一个**已注册**账号的邮箱，运行 `docker compose up -d`，种子脚本会把它提升为管理员（不改密码）；完成后清空该变量。
- **预防**：轮换 `BETTER_AUTH_SECRET` 前先通知并在维护窗口进行。

## 首页无法加载

- **症状**：502/504、空白页、浏览器报 SSL 错误。
- **常见原因**：`app` 未就绪（Caddy 返回 502）；`app` 崩溃/OOM；DNS 未指向；证书问题；数据库不可达。
- **检查**：
  ```bash
  docker compose ps
  curl -sI https://<域名>/
  docker compose exec app wget -qO- http://127.0.0.1:3000/api/health
  docker compose logs --tail=100 caddy
  docker inspect -f '{{.State.OOMKilled}}' $(docker compose ps -q app)
  ```
- **解决**：`app` 崩溃 → 看日志，`docker compose restart app`；OOMKilled=true → 升配；DNS/证书见下文。
- **预防**：监控 HTTP 探测与容器重启次数。

## 元数据异常与 TMDB

- **症状**：搜索不到、导入失败、作品信息缺失/语言不对、后台显示 `NOT_CONFIGURED` 或 `BLOCKED_BY_EXTERNAL_AUTHORIZATION`。
- **常见原因**：未设置 `TMDB_BEARER_TOKEN`；生产环境 `TMDB_COMMERCIAL_LICENSE_CONFIRMED` 不是 `true`（**这是设计行为**，未获商业授权时禁止调用）；令牌无效（401）；被限流（429）；出站网络被阻断；字段被管理员覆盖（同步不会改写）。
- **检查**：后台 `/admin/providers`、`/admin/metadata` 的状态与错误信息；作品页的“元数据同步错误”；
  ```bash
  docker compose logs --since=1h app | grep -i tmdb
  # 变量在容器内展开，令牌不会进入宿主机的 shell 历史；仅在已获 TMDB 授权后使用
  docker compose exec app sh -c 'wget -qO- --header="Authorization: Bearer $TMDB_BEARER_TOKEN" https://api.themoviedb.org/3/configuration' | head -c 200
  ```
- **解决**：补齐令牌与授权确认（仅在已签署协议时）；401 → 重新生成令牌；429 → 客户端会按 `Retry-After` 重试，稍后再试；确认需要同步的字段没有被覆盖（作品元数据卡片可恢复同步）。**TMDB 真实调用尚未验证过**，首次启用时请先在预发环境验证。
- **预防**：TMDB 数据缓存不超过 6 个月；终止授权时删除 TMDB 内容。

## Provider 授权失效与夸克

- **症状**：来源状态为 `ERROR` / 认证失败；同步失败；`AUTHORIZATION_REQUIRED`。
- **常见原因**：S3 访问密钥被轮换/吊销；Bucket/Endpoint 变更；`CREDENTIALS_ENCRYPTION_KEY` 与保存凭证时不同（无法解密）；夸克来源——**没有官方授权接口，本来就不可用**。
- **检查**：`/admin/sources/<id>` “验证连接”给出的信息；`/admin/providers` 总览；日志 `docker compose logs app | grep -iE "provider|decrypt"`。
- **解决**：S3 → 在来源设置中重新填写新密钥并验证；无法解密 → 找回原 `CREDENTIALS_ENCRYPTION_KEY`，否则重新填写所有来源凭证；夸克 → 不要尝试 Cookie/抓包令牌等变通方式，使用 S3 等已授权来源。
- **降级行为**：来源不可用时，已索引文件标记为不可用，作品和资料保留，播放返回明确错误码（如 `PROVIDER_UNAVAILABLE`/`AUTHORIZATION_REQUIRED`），不会删除数据。
- **预防**：为每个来源使用独立的最小权限密钥并记录轮换日期（[secrets-management.md](../security/secrets-management.md)）。

## 同步与匹配失败

- **症状**：同步任务状态为失败/中断；文件数不对；大量文件在“匹配审核”；定时同步不触发。
- **常见原因**：来源不可用；上游错误（会按页重试）；`app` 在同步中重启（进程内任务被中断，超过 10 分钟无心跳会标记为中断）；文件名不规范置信度低（需要人工审核，属设计行为）；`CRON_SECRET` 为空（接口返回 503）或 cron 令牌错误（401）；来源没有设置同步间隔。
- **检查**：`/admin/sync` 任务日志；`/admin/matching`；
  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H @/etc/whale-film/cron-header https://<域名>/api/cron/sync
  docker compose logs --since=1h app | grep -iE "sync|scheduled"
  ```
- **解决**：后台“从断点继续”；修复来源后重试；人工审核匹配项；修正 cron 令牌。
- **预防**：监控失败的同步任务数量与最近成功时间。

## 播放问题

- **症状**：点击播放报错；黑屏；卡顿；起播后中途失败。
- **播放错误码**（`POST /api/playback`）：`MEDIA_NOT_FOUND`（作品无关联文件）、`PROVIDER_UNAVAILABLE`（来源不可用）、`AUTHORIZATION_REQUIRED`（来源需要授权）、`PLAYBACK_UNSUPPORTED`（格式浏览器不能播放，如 MKV/AVI）、`PLAYBACK_URL_EXPIRED`（地址过期，播放器会自动重试 2 次）、`CONTENT_RIGHTS_RESTRICTED`（作品播放权利受限）。
- **常见原因**：作品未发布；`rightsStatus=RESTRICTED` 或已过期；文件缺失；格式不被浏览器支持；对象存储缺少 CORS（HLS）；预签名 URL 过期；用户未登录。
- **检查**：后台作品页的播放权利与已关联文件；运行“播放检测”（Range / CORS / Content-Type / HLS）；浏览器网络面板中 `/api/playback` 的响应与 `/api/stream/<token>` 的 302 目标；`PlaybackSession` 表中失败的记录：
  ```bash
  docker compose exec -T db psql -U cineflow -d cineflow -c "SELECT status, \"errorCode\", count(*) FROM \"PlaybackSession\" WHERE \"createdAt\" > now() - interval '1 day' GROUP BY 1, 2 ORDER BY 3 DESC;"
  ```
  （列名见 `prisma/schema.prisma` 的 `PlaybackSession`：`status` 为 ACTIVE / FAILED / REVOKED，失败原因在 `errorCode`。）
- **解决**：对应错误码处理；为存储桶配置 CORS；转码为 MP4(H.264/AAC) 或 HLS；确认权利后调整 `rightsStatus`。
- **预防**：上线新来源前运行播放检测；监控播放失败率。

## HTTPS 证书异常

- **症状**：浏览器提示证书无效/过期；Caddy 日志有 ACME 错误。
- **常见原因**：DNS 未指向本机；80/443 被防火墙或云安全组挡住；CA 频率限制（重复删除证书卷）；系统时间错误；Cloudflare 代理模式不是 Full (strict)。
- **检查**：
  ```bash
  docker compose logs caddy | grep -iE "error|acme|obtain" | tail -20
  dig +short <域名>; sudo ufw status
  echo | openssl s_client -connect <域名>:443 -servername <域名> 2>/dev/null | openssl x509 -noout -dates -issuer
  ```
- **解决**：修正 DNS/防火墙后 `docker compose restart caddy`；频率限制需等待限制期结束。**不要删除 `caddy-data` 卷。**
- **预防**：证书到期监控（[monitoring.md](monitoring.md)）；保留 `caddy-data` 卷备份。

## Docker 健康检查失败

- **症状**：`docker compose ps` 显示 `app` 为 `unhealthy`。
- **原因与检查**：健康检查请求 `/api/health`，包含 `SELECT 1`。因此数据库不可达、应用卡死、启动太慢（`start-period` 20 秒）都会触发。
  ```bash
  docker inspect --format '{{json .State.Health}}' $(docker compose ps -q app) | head -c 800
  docker compose exec app wget -qO- http://127.0.0.1:3000/api/health
  ```
- **解决**：按“数据库连接失败”/“服务无法启动”处理；仍异常则 `docker compose restart app`。
- **预防**：监控 unhealthy 状态并告警；Docker 本身不会因 unhealthy 自动重启容器。
