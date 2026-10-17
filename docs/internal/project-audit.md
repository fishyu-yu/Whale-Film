# 项目审计报告（内部）

审计日期：2026-10-18　审计提交：`4119e48`（分支 `docs/production-readiness` 的起点）　方法：读取仓库文件与源码，并在开发机上实际运行检查命令。**没有访问 GitHub 设置、没有 Docker、没有生产或预发服务器。**

## 1. 实际技术栈

| 项目      | 事实（来源）                                                                                                                                               |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 语言/框架 | TypeScript 5；Next.js 16.4.2（App Router、`cacheComponents`、`output: "standalone"`）；React 19.3.0 （`package.json`、`next.config.ts`）                   |
| 运行时    | Node.js ≥ 22（`engines`）；镜像 `node:24.22.0-alpine3.23`（`Dockerfile`）；开发机 Node 24.20.0                                                             |
| 数据库    | PostgreSQL 17（`postgres:17.11-alpine3.23`）；Prisma 7.10.1 + `@prisma/adapter-pg`；本地开发可用 `prisma dev`（PGlite）                                    |
| 迁移      | `prisma/migrations/`：`20261016161409_init`、`20261017100000_frontend_fields`、`20261017120000_metadata_media_integration`；生产用 `prisma migrate deploy` |
| 认证      | Better Auth 1.7（邮箱密码、admin 插件）；密码最短 8 位；会话 30 天                                                                                         |
| 播放      | Video.js 10 + hls.js；`/api/playback` 签发 HMAC 令牌 → `/api/stream/{token}` 302                                                                           |
| 媒体层    | `MediaProvider` 契约；`DemoProvider`、`S3Provider`（AWS SDK v3）、`QuarkProvider`（禁用）                                                                  |
| 元数据    | TMDB API v3 客户端（服务端 fetch）与内置 open-movies                                                                                                       |
| 任务调度  | 无独立调度器/队列。同步任务在进程内 `after()` 执行；定时由外部 cron 调用 `POST /api/cron/sync`                                                             |
| 文件存储  | 无本地文件存储；视频在媒体提供方；图片在 `public/media/`（随镜像）                                                                                         |
| 日志      | pino JSON 到标准输出，敏感字段脱敏；Docker `json-file`（现已配置轮换）                                                                                     |
| 缓存      | 无缓存服务；Next.js Cache Components                                                                                                                       |
| 反向代理  | Caddy 2.11.4（`deploy/Caddyfile`），自动 HTTPS、HSTS、压缩                                                                                                 |
| UI        | 前台：映集样式（Abyss 主题，原样保留）；后台：Tailwind CSS 4 + shadcn/ui                                                                                   |
| 测试      | Vitest 5（126 通过/20 集成测试需数据库）；Playwright（`tests/e2e`）                                                                                        |

## 2. 真实命令

| 用途                  | 命令                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------- |
| 安装                  | `npm ci`（`postinstall` 运行 `prisma generate`）                                             |
| 开发                  | `npm run db:dev`，`npx prisma migrate deploy`，`npm run db:seed`，`npm run dev`              |
| 构建                  | `npm run build`（`next build`）                                                              |
| 生产启动（无 Docker） | `NODE_ENV=production node .next/standalone/server.js`（需先复制 `.next/static` 与 `public`） |
| 生产启动（Docker）    | `docker compose up -d --build`                                                               |
| 测试                  | `npm test`、`npm run test:e2e`、`INTEGRATION_DATABASE_URL=… npm test`                        |
| 质量                  | `npm run format:check`、`npm run lint`、`npm run typecheck`、`npm run license:check`         |
| 文档检查（新增）      | `node scripts/check-docs.mjs`                                                                |

## 3. 必要与可选服务

| 服务                   | 必需？ | 说明                                          |
| ---------------------- | ------ | --------------------------------------------- |
| `app`（Next.js）       | 是     | 唯一的业务进程                                |
| PostgreSQL             | 是     | 唯一的有状态依赖                              |
| `migrate`              | 是     | 每次 `up` 运行；失败则 `app` 不启动           |
| Caddy                  | 生产是 | 也可换成其他反向代理，但仓库只提供 Caddy 配置 |
| 外部 cron              | 否     | 仅在需要定时同步时                            |
| 媒体提供方（S3 等）    | 否     | 没有则只有目录；Demo 来源可播放开放电影       |
| TMDB                   | 否     | 需要书面商业协议后才能用于生产                |
| 邮件、队列、缓存、转码 | 否     | 均不存在                                      |

## 4. 环境变量审计

| 变量                                                      | 用途                     | 必填                    | 敏感   | 默认值是否安全                              | 未配置时                        |
| --------------------------------------------------------- | ------------------------ | ----------------------- | ------ | ------------------------------------------- | ------------------------------- |
| `DATABASE_URL`                                            | 连接串（开发）           | 开发                    | 是     | 示例值含弱口令，仅开发                      | 回退到下面的分项变量            |
| `DATABASE_HOST/PORT/USER/PASSWORD/NAME`                   | 分项连接（Compose 注入） | 与上互斥                | 是     | —                                           | 无 `DATABASE_HOST` 则连接失败   |
| `DATABASE_POOL_MAX`                                       | 连接池大小               | 否                      | 否     | 10                                          | 10                              |
| `DATABASE_IDLE_TIMEOUT_MS`                                | 空闲超时                 | 开发（prisma dev 设 1） | 否     | 10000                                       | 10000                           |
| `BETTER_AUTH_SECRET`                                      | 会话密钥                 | 是                      | 是     | 无默认；Docker 构建用占位符，不进入运行镜像 | Compose 拒绝启动                |
| `BETTER_AUTH_URL`                                         | 站点基础 URL             | 是（Compose 自动派生）  | 否     | 示例 localhost                              | —                               |
| `CREDENTIALS_ENCRYPTION_KEY`                              | 加密来源凭证             | 是                      | 是     | 无默认                                      | 加密/解密抛错；Compose 拒绝启动 |
| `PLAYBACK_SIGNING_SECRET`                                 | 播放令牌 HMAC            | 否                      | 是     | 回退 `BETTER_AUTH_SECRET`                   | 回退                            |
| `PLAYBACK_TOKEN_TTL_SEC`                                  | 令牌有效期               | 否                      | 否     | 14400                                       | 14400                           |
| `CRON_SECRET`                                             | 定时同步令牌             | 定时同步时              | 是     | 空 = 关闭接口（安全）                       | 503                             |
| `TMDB_BEARER_TOKEN`                                       | TMDB 令牌                | 启用 TMDB               | 是     | 空                                          | `NOT_CONFIGURED`                |
| `TMDB_COMMERCIAL_LICENSE_CONFIRMED`                       | 商业授权确认标记         | 生产启用 TMDB           | 否     | `false`（安全，生产拒绝调用）               | 生产拒绝调用                    |
| `TMDB_LANGUAGE`、`TMDB_FALLBACK_LANGUAGES`                | 语言                     | 否                      | 否     | `zh-CN`；`en-US,original`                   | 默认                            |
| `TMDB_ATTRIBUTION_LOGO`                                   | `/credits` 标识          | 启用 TMDB               | 否     | 空                                          | 不显示                          |
| `SEED_ADMIN_EMAIL`、`SEED_ADMIN_PASSWORD`                 | 首个管理员               | 首次部署                | 是     | **模板里是 `admin@example.com`，必须改**    | 跳过创建                        |
| `SEED_DEMO`                                               | 演示数据                 | 否                      | 否     | **默认 `true`，生产不建议**                 | `true`                          |
| `SEED_WHALE_CATALOG`                                      | 映集片库导入             | 否                      | 否     | **默认 `true`，每次 `up` 覆盖后台修改**     | `true`                          |
| `LOG_LEVEL`                                               | 日志级别                 | 否                      | 否     | 生产 `info`                                 | `info`/`debug`                  |
| `CINEFLOW_DOMAIN`、`POSTGRES_PASSWORD`                    | 仅 Compose               | 生产是                  | 后者是 | —                                           | Compose 报错                    |
| `NODE_ENV`、`PORT`、`HOSTNAME`、`NEXT_TELEMETRY_DISABLED` | 容器内设置               | —                       | 否     | —                                           | —                               |
| `INTEGRATION_DATABASE_URL`、`E2E_BASE_URL`、`CI`          | 仅测试/CI                | 否                      | 前者是 | —                                           | 集成测试跳过 / 默认 localhost   |

没有废弃变量；没有 `NEXT_PUBLIC_*`。命名上 `CINEFLOW_DOMAIN` 保留旧代号，为保持部署兼容未改名。Compose 只传递清单中列出的变量，`.env` 里的其他变量不会进入容器。

## 5. 数据库

- 15 个模型：`user/session/account/verification`（Better Auth，`@@map` 为小写表名），`Title/Season/Episode`，`MediaSource/MediaFile`，`SyncJob/MetadataSyncJob`，`PlaybackSession`，`Favorite/WatchProgress`，`AuditLog`。
- 迁移：3 个，均已在 CI/开发库用 `migrate deploy` 验证；`migration_lock.toml` 为 PostgreSQL。
- 种子 `prisma/seed.ts`：管理员、演示来源与演示作品、映集片库；幂等但会覆盖映集目录中的作品修改。

## 6. 实际执行的验证（2026-10-18，Windows 11，Node 24.20.0）

| 检查                                      | 结果                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `npm ci`                                  | 通过（1131 个包；提示 eslint 9.39.5 已被标记为不再受支持）                                             |
| `npm run format:check`                    | 通过（基线）                                                                                           |
| `npm run lint`                            | 通过（基线）                                                                                           |
| `npm run typecheck`                       | 通过（基线）                                                                                           |
| `npm test`                                | 通过：126 通过，20 跳过（需要 `INTEGRATION_DATABASE_URL`）                                             |
| `npm run license:check`                   | 通过                                                                                                   |
| `npm run build`                           | 通过（占位环境变量）                                                                                   |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                                                      |
| `docker compose config` / `docker build`  | **未执行：本机没有 Docker**。CI 会构建镜像并校验 Compose（新增）                                       |
| 集成测试 / E2E                            | **未执行**：没有数据库实例（见 [development.md](deployment/development.md) 的方式运行）                |
| 备份/恢复脚本                             | `bash -n` 语法检查 + 假 `docker`/`age` 命令验证控制流与错误退出码；**未对真实 PostgreSQL/Docker 运行** |
| GitHub Actions 工作流                     | 用 YAML 解析器验证语法；**未在 GitHub 上运行**，也没有 actionlint                                      |
| Issue 表单                                | 用 YAML 解析器与结构检查验证（字段、id 唯一）；未在 GitHub 界面渲染                                    |
| 文档链接                                  | `node scripts/check-docs.mjs`（见最终提交前的运行结果）                                                |

## 7. 文档覆盖情况（审计前）

已有：架构、部署（单文件）、测试、Provider 契约、前端整合、依赖/许可证、任务、集成计划、测试报告、README（中文）。
缺口（本次补充）：生产部署逐步手册、开发环境、升级、回滚、备份与恢复、故障排查、监控、维护、密钥管理、安全清单、Issue/PR/Git/发布流程、API 文档、英文 README、Issue 与 PR 模板、CODEOWNERS、备份脚本、文档检查、发布检查工作流。

## 8. 风险清单

### Critical

- **C1 许可证与商业定位冲突。** `LICENSE`、`package.json`（`GPL-3.0-only`）、旧 README、`docs/LICENSE_COMPLIANCE.md`（“所有者确认用于整个项目”）、`CHANGELOG` 0.2.0 都声明 GPL-3.0；任务要求项目是商业闭源。GPL 授予接收者复制/修改/再分发的权利，已经以 GPL 发布的副本无法撤回；只有版权所有者能重新授权。本次**没有**修改 `LICENSE` 或 `package.json`（这是权利人的法律决定），README 如实标注了状态。需要所有者决定：保持 GPL，还是替换为专有声明（并核对映集前端仓库历史是否曾以 GPL 公开）。

### High

- **H1 Docker Compose 部署从未在真实服务器上运行**；备份/恢复脚本未在 Docker 主机运行。上线前必须按 [production.md §10](deployment/production.md#10-部署验收清单) 与 [backup-recovery.md §5](operations/backup-recovery.md#5-恢复演练计划) 完整演练。
- **H2 `main` 缺少集成工作。** 本分支起点 `4119e48` 领先 `main` 22 个提交（TMDB/Provider/匹配/播放集成）。从 `main` 部署会缺少这些功能；也要确认发布 tag 取自合并后的 `main`。
- **H3 生产种子默认值不安全。** `SEED_DEMO` 与 `SEED_WHALE_CATALOG` 默认 `true`，且 `migrate` 每次 `up` 都运行种子：会在生产创建演示内容，并覆盖后台对映集作品的修改。文档要求首次部署后设为 `false`；建议把 Compose 默认值改为 `false` 并显式 opt-in（改动会影响首次部署习惯，需所有者确认，本次未改）。
- **H4 GitHub 仓库设置未验证**：是否 Private、是否有分支保护、Secret scanning、Private vulnerability reporting 均不确定（没有 `gh`，匿名访问仓库页面返回 404，说明目前对匿名用户不可见，但这不等于已正确配置）。清单见 [git-workflow.md §5](github/git-workflow.md#5-github-仓库设置检查清单)。
- **H5 夸克与 TMDB 的授权阻塞。** 夸克没有官方授权接口；TMDB 需要商业协议且**从未发起过真实调用**。不要把这两者描述为生产可用。

### Medium

- M1 同步任务在 `app` 进程内运行，没有队列/分布式锁，只能单实例；进程重启会中断任务（有心跳检测与断点续跑）。
- M2 没有 Content-Security-Policy 响应头。
- M3 没有邮箱验证与找回密码；管理员密码遗忘只能由其他管理员或数据库操作处理（见 troubleshooting）。
- M4 `PlaybackSession`、`AuditLog`、`SyncJob` 等表无自动清理。
- M5 S3 Provider 只有 Mock 测试；HLS 需要存储桶 CORS 配置。
- M6 `caddy` 对 `app` 只有 `depends_on`（不等 healthy）；Docker 不会重启 `unhealthy` 容器；没有任何内置告警。
- M7 经 Cloudflare/负载均衡时客户端 IP 与登录限流的行为未验证；未配置 Caddy `trusted_proxies`。
- M8 `package.json` 版本 `0.1.0`，CHANGELOG 已有 `0.2.0`，仓库没有 tag/Release。
- M9 `CREDENTIALS_ENCRYPTION_KEY` 没有轮换工具（需手工重新填写所有来源凭证）；备份不含该密钥，丢失即不可恢复。
- M10 所有用户（含管理员）密码最短 8 位，无 MFA。
- M11 单服务器、单数据库：没有高可用；备份在本机，异地副本需要运维配置。
- M12 没有隐私政策/用户协议页面或法律文本（法律事项由运营方负责）。

### Low

- L1 开发机 Node 24.20.0 与镜像 24.22.0 版本略有差异。
- L2 `npm ci` 提示 `eslint@9.39.5` 已不再受支持（Dependabot 将处理）。
- L3 分支命名历史遗留（`claude/*`、`beta`）。其中 `claude/quark-login-cookie-f3b929` 名称容易引起误解——审计时它指向与当前起点相同的提交，代码中**没有** Cookie 登录实现，但建议所有者重命名或删除，避免误合并。
- L4 Caddy 访问日志未启用，登录失败/5xx 无法统计。
- L5 `migrate` 镜像包含开发依赖（体积较大，不影响运行时）。
- L6 没有 Husky/commitlint；改用 CI 的 PR 标题检查。

## 9. 本次对仓库做出的工程改动

仅限最小必要的配置与文档：备份脚本；`docker-compose.yml` 增加日志轮换；CI 固定 Action SHA、权限与超时、新增文档/脚本/YAML/Compose/PR 标题检查；新增 `release.yml`（只验证不部署）；Dependabot 调整；`.env.example` 注释；`.dockerignore` 排除文档；`.editorconfig`；`CODEOWNERS`；Issue/PR 模板；`scripts/check-docs.mjs`。**没有修改业务代码、数据库模型或迁移。**

## 10. 待确认事项

1. 许可证决定（C1）；
2. 仓库可见性与 GitHub 设置（H4）；是否有第二位维护者/组织团队（CODEOWNERS 只列了 `@fishyu-yu`）；
3. 生产服务器系统、地区与提供商；域名；是否使用 Cloudflare；
4. TMDB 商业协议是否在办理；使用哪种已授权的媒体存储（S3 兼容服务）；
5. 映集 54 部作品的片源与播放权利；
6. 异地备份目的地、备份加密密钥保管人；
7. 监控/告警渠道与值班安排；
8. 隐私政策、用户协议等法律文本；
9. 首个版本号与发布节奏（`0.2.0` 还是 `0.3.0`，何时 `1.0.0`）。

## 11. Issue 草稿（尚未提交到 GitHub）

需要所有者确认后再创建；创建前用 `gh issue list --search` 去重。

| 标题                                                                    | 标签                                  | 内容摘要 |
| ----------------------------------------------------------------------- | ------------------------------------- | -------- |
| Decide the repository licence (GPL-3.0 vs proprietary)                  | `documentation`, `priority: critical` | C1       |
| Run the first production deployment and backup/restore drill            | `priority: high`, `area: deploy`      | H1       |
| Merge the TMDB/provider integration branch into `main`                  | `priority: high`                      | H2       |
| Make seed defaults safe for production (SEED_DEMO / SEED_WHALE_CATALOG) | `enhancement`, `area: deploy`         | H3       |
| Apply GitHub repository settings checklist                              | `security`, `priority: high`          | H4       |
| Add a Content-Security-Policy                                           | `security`, `enhancement`             | M2       |
| Retention/cleanup for PlaybackSession, AuditLog and sync tables         | `enhancement`, `area: database`       | M4       |
| Align package.json version, CHANGELOG and tags                          | `documentation`                       | M8       |
