# 部署

## 目标环境

单台服务器，2–4 vCPU、4–8 GB 内存，Docker Engine + Compose v2，域名已解析到服务器，开放 80/443 端口。

## 首次部署（Docker Compose）

```bash
git clone <your-repo> cineflow && cd cineflow
cp .env.example .env
```

编辑 `.env`，至少填写：

| 变量                                       | 说明                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `CINEFLOW_DOMAIN`                          | 对外域名，Caddy 会为它自动申请 HTTPS 证书                                                             |
| `POSTGRES_PASSWORD`                        | 数据库密码（`openssl rand -base64 24`）；可含 `/`、`@`、`:`、`%` 等字符，Compose 分项传入后由应用编码 |
| `BETTER_AUTH_SECRET`                       | 认证密钥（`openssl rand -base64 32`）                                                                 |
| `CREDENTIALS_ENCRYPTION_KEY`               | 32 字节 base64，加密媒体来源凭证（`openssl rand -base64 32`）。**丢失后已保存的凭证无法解密。**       |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | 首个管理员账户（生产环境密码至少 12 位）                                                              |
| `SEED_DEMO`                                | 是否创建演示来源与演示作品（默认 `true`）                                                             |
| `SEED_WHALE_CATALOG`                       | 是否导入映集目录 `prisma/whale-catalog.json`（默认 `true`），会覆盖后台对这些作品的修改，见下文“升级” |

启动：

```bash
docker compose up -d --build
docker compose logs -f migrate app
```

`migrate` 任务执行 `prisma migrate deploy` 和幂等的种子脚本后退出，`app` 在其成功后启动。访问 `https://<CINEFLOW_DOMAIN>/admin` 使用管理员账户登录。

## 服务说明

| 服务      | 镜像                                                               | 端口        | 数据                    |
| --------- | ------------------------------------------------------------------ | ----------- | ----------------------- |
| `db`      | `postgres:17.11-alpine3.23`                                        | 不对外      | 卷 `db-data`            |
| `migrate` | 本仓库 Dockerfile `migrate` 阶段                                   | —           | —                       |
| `app`     | 本仓库 Dockerfile `runner` 阶段（非 root，`/api/health` 健康检查） | 仅内部 3000 | 无状态                  |
| `caddy`   | `caddy:2.11.4-alpine`                                              | 80、443     | 卷 `caddy-data`（证书） |

## 升级

```bash
git pull
docker compose up -d --build
```

迁移随 `migrate` 任务自动执行。升级前建议备份数据库。

`migrate` 每次启动都会运行种子脚本。`SEED_WHALE_CATALOG=true` 时，映集目录中已有作品的名称、简介、图片、推荐和排序等字段会被重新写入，**后台对这些作品的修改会被覆盖**。首次部署导入目录后，请在 `.env` 中设置 `SEED_WHALE_CATALOG=false`，再执行升级。

## 备份与恢复

```bash
docker compose exec db pg_dump -U cineflow cineflow | gzip > backup-$(date +%F).sql.gz
gunzip -c backup.sql.gz | docker compose exec -T db psql -U cineflow cineflow
```

## 媒体来源

- 演示来源由种子脚本创建，可直接播放。
- S3 兼容存储：后台 → 媒体来源 → 新增 → “S3-compatible storage”，填写 Bucket、Region、Endpoint 与访问密钥，然后“验证连接”“同步并自动匹配”。如果使用 HLS（`.m3u8`），需要在存储桶上为站点域名配置 CORS（允许 `GET`）。
- 只上传你有权向公众分发的内容。

## 不经 Docker 的部署

```bash
npm ci
npx prisma migrate deploy
npm run db:seed
npm run build
cp -r .next/static .next/standalone/.next/static && cp -r public .next/standalone/public
NODE_ENV=production node .next/standalone/server.js
```

需要自行提供 PostgreSQL 与 HTTPS 反向代理。

## 验证状态

- 已在本机（Windows，无 Docker）验证：对**真实 PostgreSQL 17**（临时启动的 embedded-postgres 17.10）执行 `prisma migrate deploy` 与种子脚本，生产构建的 standalone 服务器通过健康检查，全部 12 个 Playwright 端到端测试连续两轮通过，日志中无数据库连接错误。
- **尚未在本机验证 `docker compose up`**（开发机没有安装 Docker）。CI 中的 `docker` 任务会构建 `runner` 与 `migrate` 两个镜像目标；首次在服务器上部署时请按上文检查 `migrate` 与 `app` 日志。

## 本地开发

```bash
npm ci
npm run db:dev            # 启动本地 Prisma Postgres，输出连接串
cp .env.example .env      # 填入连接串（DATABASE_POOL_MAX=1）与本地密钥
npx prisma migrate deploy
npm run db:seed
npm run dev
```

`prisma dev` 是基于 PGlite 的开发数据库，**同一时间只能稳定服务一个客户端连接**。不要让 `npm run dev` 与 `npm start`（或第二个应用进程）同时连接它，否则会出现 `P1017 Server has closed the connection`。需要多进程、端到端或性能测试时，请使用真实的 PostgreSQL（Docker Compose 中的 `db` 服务、CI 的 Postgres 服务或本机安装的 PostgreSQL）。
