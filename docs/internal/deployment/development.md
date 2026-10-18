# 开发环境指南（内部）

> 面向内部开发人员。**不要用生产数据库做本地开发**，也不要把生产密钥复制到开发机。开发环境使用演示开放电影和契约 Mock，不需要任何第三方账号。
> 生产部署见 [production.md](production.md)。测试清单见 [docs/testing.md](../../testing.md)。

## 1. 依赖

| 工具              | 版本                                                                   | 说明                                                         |
| ----------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| Node.js           | ≥ 22（`package.json` engines）；CI 与镜像使用 24.22.0                  | 建议用 nvm / fnm / Volta 管理                                |
| npm               | 随 Node 安装（lockfile 由 npm 生成）                                   | 使用 `npm ci`，不要用 `npm install` 改动 `package-lock.json` |
| Git               | 任意较新版本                                                           |                                                              |
| 数据库            | 二选一：`prisma dev`（PGlite，无需安装）或 PostgreSQL 17（与生产一致） | 多进程/端到端/性能测试建议用真实 PostgreSQL                  |
| Docker（可选）    | Docker Desktop / Engine                                                | 只在需要本机运行 PostgreSQL 或验证镜像构建时使用             |
| Playwright 浏览器 | `npx playwright install chromium`                                      | 仅跑端到端测试时需要                                         |

开发机系统：Windows 11、macOS、Linux 均可（仓库在 Windows 11 + Node 24 上开发和验证）。

## 2. 获取代码

```bash
git clone git@github.com:fishyu-yu/Whale-Film.git
cd Whale-Film
git switch -c feat/<topic>        # 分支命名见 docs/internal/github/git-workflow.md
npm ci                            # 会触发 postinstall: prisma generate → src/generated/prisma（不入库）
```

预期：`npm ci` 结束且无错误。如果后续报 `Cannot find module '@/generated/prisma/client'`，运行 `npm run db:generate`。

## 3. 环境变量

```bash
cp .env.example .env              # Windows PowerShell：Copy-Item .env.example .env
```

`.env` 已被 `.gitignore` 忽略，**绝不提交**。开发所需的最小配置：

| 变量                                       | 开发值                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                             | 见 §4（`prisma dev` 打印的连接串，或本地 PostgreSQL）                                                                                       |
| `DATABASE_IDLE_TIMEOUT_MS`                 | 使用 `prisma dev` 时设为 `1`                                                                                                                |
| `DATABASE_POOL_MAX`                        | 使用 `prisma dev` 时设为 `1`；真实 PostgreSQL 可保留 `10`                                                                                   |
| `BETTER_AUTH_SECRET`                       | 随机值：`openssl rand -base64 32`（开发专用，不要与生产相同）                                                                               |
| `BETTER_AUTH_URL`                          | `http://localhost:3000`                                                                                                                     |
| `CREDENTIALS_ENCRYPTION_KEY`               | `openssl rand -base64 32`（开发专用）。Windows 无 openssl 时：`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | 开发管理员账户（密码自拟，非生产环境无长度限制）                                                                                            |

TMDB 在后台 `/admin/metadata` 的“TMDB 设置”中配置（令牌加密存入数据库，无需写进 `.env`；`TMDB_*` 环境变量仅作后备）。TMDB 在开发环境允许调用（商业授权确认只在生产环境强制）。没有令牌时 TMDB 显示 `NOT_CONFIGURED`，用内置 open-movies 元数据即可走通完整流程。**不要把真实 TMDB 令牌或任何云盘凭证提交到仓库。**

## 4. 数据库

### 方案 A：`prisma dev`（零依赖，默认）

```bash
npm run db:dev          # = prisma dev -n cineflow-local -d，后台运行并打印连接串
npx prisma dev ls       # 查看实例及状态
```

把输出中的连接串写入 `.env` 的 `DATABASE_URL`。限制：PGlite 同一时间只稳定服务**一个**连接，所以 `DATABASE_POOL_MAX=1`、`DATABASE_IDLE_TIMEOUT_MS=1`，并且不要同时运行 `npm run dev` 与 `npm start`。

### 方案 B：本机 PostgreSQL 17（与生产一致）

```bash
docker run -d --name whale-film-dev-db -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=cineflow -e POSTGRES_PASSWORD=cineflow -e POSTGRES_DB=cineflow \
  postgres:17.11-alpine3.23
```

`.env`：`DATABASE_URL="postgresql://cineflow:cineflow@localhost:5432/cineflow"`。端口只绑定 `127.0.0.1`。

### 迁移与种子

```bash
npx prisma migrate deploy       # 应用已有迁移
npm run db:seed                 # 管理员 + 演示来源/演示作品 + 映集片库（54 部），可重复执行
```

`npm run db:migrate -- --name <change>`（即 `prisma migrate dev`）只在**修改了 `prisma/schema.prisma`** 之后使用，它会创建新迁移文件；它可能要求重置开发库——只在开发库上同意。绝不编辑已有迁移。

## 5. 启动与热更新

```bash
npm run dev             # http://localhost:3000，Turbopack 热更新
curl http://localhost:3000/api/health      # 预期 {"status":"ok"}
```

用 `.env` 中的管理员账户登录，访问 `/admin`。演示视频直接从 Wikimedia Commons 与 test-streams.mux.dev 加载，开发机需要能访问这两个站点。

## 6. 测试

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check
```

| 命令                                      | 说明                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `npm test`                                | Vitest 单元/契约测试；集成测试在未设置 `INTEGRATION_DATABASE_URL` 时跳过                                |
| `INTEGRATION_DATABASE_URL=<url> npm test` | 加上数据库集成测试（会创建并清理以 `it` 开头的测试数据，**只对开发库运行**）                            |
| `npm run test:e2e`                        | Playwright 端到端；需要已播种数据库；复用已运行的服务，否则执行 `npm run start`（需先 `npm run build`） |
| `npm run build`                           | 生产构建；Docker 相关改动请额外在 CI 或有 Docker 的机器上构建镜像                                       |

生产模式下登录有限流（每 10 秒 3 次），端到端测试已按此设计。

## 7. 常见错误

| 现象                                                         | 原因与处理                                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `P1017 Server has closed the connection`                     | 使用 `prisma dev` 时没设置 `DATABASE_IDLE_TIMEOUT_MS=1` / `DATABASE_POOL_MAX=1`，或同时有两个进程连接 |
| `Cannot find module '@/generated/prisma/client'`             | 运行 `npm run db:generate`                                                                            |
| `BETTER_AUTH_SECRET` / `CREDENTIALS_ENCRYPTION_KEY` 相关报错 | `.env` 未填写或密钥不是 32 字节 base64                                                                |
| 端口 3000 被占用                                             | 结束旧进程，或 `npm run dev -- -p 3001` 并同步修改 `BETTER_AUTH_URL`                                  |
| 登录后立刻掉线                                               | `BETTER_AUTH_URL` 与浏览器访问的地址（含端口）不一致                                                  |
| E2E 报找不到管理员                                           | 先 `npm run db:seed`，且 `.env` 里有 `SEED_ADMIN_EMAIL/PASSWORD`                                      |
| Windows 下 shell 脚本不能运行                                | `scripts/backup/*.sh` 面向 Linux 服务器；在 WSL 或 Git Bash 中检查语法即可                            |

## 8. 清理开发环境

```bash
npx prisma dev stop cineflow-local      # 停止 prisma dev 实例
npx prisma dev rm cineflow-local        # 删除实例及其数据（仅开发数据）
docker rm -f whale-film-dev-db          # 若使用了方案 B
rm -rf .next test-results playwright-report   # 构建与测试产物
```

确认命令针对的是**开发**实例后再执行删除。
