# CineFlow

轻量化影视流媒体网站：管理员统一配置经过授权的媒体来源并维护全站影视库，用户注册后即可浏览、搜索、收藏、续播电影、剧集与动漫。网站不保存视频文件，播放时只签发短时授权，视频由媒体提供方直接传输。

> 原则：开源优先、集成优先、二次开发其次、自研最后。选型过程与依据见 [docs/open-source-evaluation.md](docs/open-source-evaluation.md)。

## 功能

- 前台：影院风格首页（主推、继续观看、最新、电影、剧集、动漫）、分类列表、搜索与筛选、详情页、季集选择、收藏、观看历史、响应式布局
- 播放：Video.js 10，MP4 / WebM / HLS，断点续播、下一集、失败提示与自动恢复
- 账户：注册、登录、管理员角色、封禁（Better Auth）
- 后台 `/admin`：概览、影视 CRUD 与季集、发布 / 下架、文件索引与映射、媒体来源配置与验证、同步任务、用户管理、操作日志
- 媒体来源：DemoProvider（开放电影，开箱即用）、S3 兼容存储、夸克网盘扩展点（**不可用**，见下文）

## 快速开始（本地开发）

需要 Node.js ≥ 22（开发使用 24）。不需要 Docker：

```bash
npm ci
npm run db:dev                 # 启动本地 Prisma Postgres（PGlite），记下输出的连接串
cp .env.example .env           # 填写 DATABASE_URL（DATABASE_POOL_MAX=1）、密钥与管理员账户
npx prisma migrate deploy
npm run db:seed                # 创建管理员 + 演示来源 + 演示作品
npm run dev
```

打开 http://localhost:3000 ，用 `.env` 中的 `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` 登录后访问 `/admin`。

> `prisma dev` 只适合单个开发进程。不要同时让 `npm run dev` 和 `npm start` 连接它；端到端测试或多进程场景请使用真实 PostgreSQL（见 [docs/deployment.md](docs/deployment.md)）。

生产部署（Docker Compose + PostgreSQL + Caddy 自动 HTTPS）见 [docs/deployment.md](docs/deployment.md)。

## 常用命令

| 命令                                           | 作用                                         |
| ---------------------------------------------- | -------------------------------------------- |
| `npm run dev` / `build` / `start`              | 开发 / 构建 / 运行                           |
| `npm run lint` / `typecheck` / `format:check`  | 代码检查                                     |
| `npm test`                                     | 单元与 Provider 契约测试（Vitest）           |
| `npm run test:e2e`                             | 端到端测试（Playwright，需要已播种的数据库） |
| `npm run license:check`                        | 运行时依赖许可证检查                         |
| `node scripts/generate-notices.mjs`            | 重新生成 THIRD_PARTY_NOTICES 与许可证文本    |
| `npm run db:migrate` / `db:deploy` / `db:seed` | 数据库迁移与种子                             |

## 代码来源

**CineFlow 不是任何项目的 Fork。** 上游代码以如下方式进入仓库：

| 来源                          | 位置                                | 方式                           |
| ----------------------------- | ----------------------------------- | ------------------------------ |
| `create-next-app@16.4.2`      | 初始工程配置                        | 官方脚手架                     |
| shadcn/ui（MIT）              | `src/components/ui/*`               | 官方 CLI 生成，未修改          |
| Better Auth CLI `auth@1.7.10` | `prisma/schema.prisma` 中的认证模型 | 生成，仅增加 CineFlow 关系字段 |
| 其余所有第三方功能            | `node_modules`                      | npm 软件包，锁定版本，未修改   |

**CineFlow 自行开发的部分**：影视 / 季 / 集与文件的关联模型，审核与发布流程，Provider 抽象与 Demo / S3 / Quark 实现，同步与自动匹配，播放授权（令牌与重定向），观看进度与续播逻辑，前台与后台业务页面，许可证检查与声明生成脚本，测试与部署配置。

主要复用：Next.js、React、Better Auth、Video.js 10 + hls.js、Prisma、shadcn/ui + Radix UI、Tailwind CSS、AWS SDK v3、@ctrl/video-filename-parser、Zod、pino、date-fns。完整清单与许可证：[docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)、[docs/OPEN_SOURCE_ATTRIBUTION.md](docs/OPEN_SOURCE_ATTRIBUTION.md)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[docs/LICENSE_COMPLIANCE.md](docs/LICENSE_COMPLIANCE.md)。

## 关于夸克网盘

截至 2026-10，我们没有找到夸克网盘面向第三方公开、允许服务器为公众提供在线播放的官方 API 与条款。现有开源工具使用浏览器 Cookie 调用私有网页接口，不属于正式授权。因此 **QuarkProvider 只提供接口与“不可用”状态，不实现任何逆向或 Cookie 登录**。取得官方授权后可按 [docs/provider-contract.md](docs/provider-contract.md) 实现。可用的替代方案是 S3 兼容对象存储。

## 尚未完成或受限的功能

- 夸克网盘接入（受外部授权限制）
- TMDB 元数据（商业使用需另行签约；当前未接入）
- S3Provider 只做了 mock 契约测试，未连接真实存储桶验证
- Docker Compose 未在开发机上实际运行（无 Docker），CI 会构建镜像
- 邮箱验证、找回密码、字幕、批量操作等，见 [docs/tasks.md](docs/tasks.md)
- 项目自身许可证尚未确定（仓库暂无 `LICENSE` 文件）

## 文档

[架构](docs/architecture.md) · [Provider 契约](docs/provider-contract.md) · [部署](docs/deployment.md) · [任务](docs/tasks.md) · [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [变更记录](CHANGELOG.md) · [AI 代理约定](AGENTS.md)

## 版权

影视作品、图片与文字的版权归其原始权利人所有。演示内容为 Blender Foundation 等发布的知识共享许可开放电影，署名见站点 `/credits` 页面。
