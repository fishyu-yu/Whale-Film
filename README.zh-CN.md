# Whale-Film（映集）

[English](README.md)

围绕“影视目录运营、元数据整合和已授权云存储媒体来源”构建的流媒体平台。站点不保存视频文件：管理员接入已授权的媒体来源，服务端只签发短时播放授权，浏览器直接从媒体提供方取流。

> 专有商业软件，内部仓库。本 README 只是导航，不是自部署教程。部署与运维文档属于内部文档，见 [docs/internal](docs/internal/README.md)。
>
> 项目处于发布前阶段（`0.x`）。部分集成依赖尚未取得的第三方授权（见[项目状态](#项目状态)）。包名与 Docker Compose 中使用的代号是 **CineFlow**。

## 项目介绍

观众可以浏览、搜索、收藏和续播；管理员在同一个后台维护全站影视库、接入媒体来源并审核自动匹配结果。

- **浏览**：Spotlight 轮播首页、横排推荐、可筛选的片库（频道、国家、类型、年份、语言、排序）与实时搜索，采用映集设计。
- **目录**：影视 / 季 / 集，发布与下架，作品级播放权利，精选排序。
- **元数据**：TMDB 搜索、预览、导入和逐字段更新（保护管理员覆盖的字段）；内置 open-movies 元数据供开发使用。
- **媒体来源**：统一的 Provider 契约，实现有 Demo、S3 兼容存储，以及仅保留扩展点的夸克网盘。
- **匹配**：分页、可断点续跑的文件同步，文件名解析（含中文季集命名），置信度打分与人工审核队列。
- **播放**：Video.js 10 播放器（MP4、WebM、HLS），断点续播、下一集、明确的错误码、地址过期后自动恢复。
- **账户**：注册、登录、管理员角色、封禁；按账户保存收藏和观影历史。

## 功能模块

| 模块       | 代码中已有的内容                                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 前台       | `/`、`/library`、`/title/[slug]`（详情弹窗）、`/watch/[slug]`、`/favorites`、`/history`、`/login`、`/register`、`/credits`、`/about`、`/open-source` |
| 管理后台   | `/admin`：影视与季集、元数据搜索导入、媒体来源、提供方总览、文件与映射、匹配审核、同步任务、用户、操作日志                                           |
| 元数据     | TMDB API v3 客户端（仅服务端）、字段级覆盖保护、批量更新；zh-CN 优先并逐字段回退                                                                     |
| 媒体提供方 | `DemoProvider`（开放许可影片）、`S3Provider`、`QuarkProvider`（已禁用，见项目状态）                                                                  |
| 播放       | `POST /api/playback` 签发 HMAC 令牌；`GET /api/stream/{token}` 302 重定向到提供方地址；`POST /api/progress` 保存进度                                 |
| 运维       | `GET /api/health`、`POST /api/cron/sync` 定时同步、操作日志、结构化日志（pino）                                                                      |

详见[架构](docs/architecture.md)、[HTTP 接口](docs/api.md)、[Provider 契约](docs/provider-contract.md)。

## 技术架构

```mermaid
flowchart LR
  B[浏览器] -- HTTPS --> C[Caddy]
  C --> A["Next.js 应用（页面、Server Actions、/api）"]
  A --> D[(PostgreSQL)]
  A -- Provider API --> P["媒体提供方（S3 等）"]
  A -. 元数据 .-> T[TMDB API]
  B -. "视频字节（302 重定向）" .-> P
  M[migrate 任务] --> D
```

| 层级      | 技术（来自 `package.json` 与 Dockerfile）                                            |
| --------- | ------------------------------------------------------------------------------------ |
| Web + API | Next.js 16（App Router、Cache Components、standalone 输出）、React 19、TypeScript    |
| 界面      | 映集设计（Abyss 主题，MIT）；管理后台使用 Tailwind CSS 与 shadcn/ui                  |
| 数据库    | PostgreSQL 17，Prisma 7（`pg` 适配器），迁移位于 `prisma/migrations`                 |
| 认证      | Better Auth（邮箱密码 + admin 插件）                                                 |
| 播放器    | Video.js 10 + hls.js                                                                 |
| 媒体适配  | `MediaProvider` 契约；S3 基于 AWS SDK v3                                             |
| 运行      | Node.js 24 容器；Docker Compose（`db`、`migrate`、`app`、`caddy`）；Caddy 提供 HTTPS |
| 质量      | Vitest、Playwright、ESLint、Prettier、GitHub Actions                                 |

## 项目截图

仓库中暂时没有提交真实的产品截图。`public/media/` 中的海报由站点所有者提供，不是产品截图。

## 项目状态

**已实现**

- 目录、片库筛选、搜索、详情页、收藏、观影历史与续播；
- 账户与管理后台，含操作日志；
- 媒体来源管理、分页可续跑同步、文件名解析与匹配审核；
- TMDB 客户端与导入 / 更新流程（仅通过契约 Mock 验证）；
- 播放会话、错误码、格式选择与播放检测；
- Docker Compose（PostgreSQL、一次性迁移、Caddy）；CI 覆盖 lint、类型检查、测试、构建、E2E、依赖审计、许可证检查与镜像构建。

**开发中或尚未验证**

- S3 Provider：只有 Mock 测试，未连接真实存储桶；
- Docker Compose 部署：镜像在 CI 构建，但 `docker compose up` 尚未在生产服务器上执行过；
- 映集片库 54 部作品只有资料与图片，没有片源，仅 7 部演示开放电影可播放；
- 邮箱验证、找回密码、字幕、后台批量操作、播放会话清理。

**受第三方授权限制**

- **生产环境使用 TMDB** 需要与 TMDB 另签书面商业协议。运营方确认前（`TMDB_COMMERCIAL_LICENSE_CONFIRMED`），生产环境按设计拒绝调用。本项目尚未发起过真实的 TMDB 调用。
- **夸克网盘**：没有找到允许服务器访问并向公众播放的官方文档化接口。`QuarkProvider` 保持禁用（`AUTHORIZATION_REQUIRED`），不会以 Cookie、抓包令牌或私有接口实现。

任务清单见 [docs/tasks.md](docs/tasks.md)，最新审计见 [docs/internal/project-audit.md](docs/internal/project-audit.md)。

## 内部开发入口

维护人员需要 Node.js 22 或更高版本和 PostgreSQL（`npm run db:dev` 可启动本地数据库）。

```bash
npm ci
cp .env.example .env     # 然后填写开发环境的值
npm run db:dev           # 输出本地数据库连接串，填入 .env
npx prisma migrate deploy
npm run db:seed
npm run dev
```

完整步骤、测试与排错见[开发环境指南](docs/internal/deployment/development.md)；生产部署只在内部[生产部署指南](docs/internal/deployment/production.md)中说明。

## 文档导航

| 主题               | 文档                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 全部文档索引       | [docs/README.md](docs/README.md)                                                                                                                            |
| 架构               | [docs/architecture.md](docs/architecture.md)                                                                                                                |
| HTTP 接口          | [docs/api.md](docs/api.md)                                                                                                                                  |
| 生产部署           | [docs/internal/deployment/production.md](docs/internal/deployment/production.md)                                                                            |
| 开发环境           | [docs/internal/deployment/development.md](docs/internal/deployment/development.md)                                                                          |
| 升级 / 回滚 / 备份 | [升级](docs/internal/deployment/upgrade.md)、[回滚](docs/internal/deployment/rollback.md)、[备份](docs/internal/operations/backup-recovery.md)              |
| 故障排查           | [docs/internal/operations/troubleshooting.md](docs/internal/operations/troubleshooting.md)                                                                  |
| Git、PR、发布      | [Git](docs/internal/github/git-workflow.md)、[Pull Request](docs/internal/github/pull-request-workflow.md)、[发布](docs/internal/github/release-process.md) |
| 安全               | [SECURITY.md](SECURITY.md)、[密钥管理](docs/internal/security/secrets-management.md)                                                                        |
| 内部贡献指南       | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                                                                          |
| 版本更新记录       | [CHANGELOG.md](CHANGELOG.md)                                                                                                                                |
| AI 代理约定        | [AGENTS.md](AGENTS.md)                                                                                                                                      |

## Issue 与反馈

维护人员通过 [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE/) 下的结构化表单提交：[Bug 报告](.github/ISSUE_TEMPLATE/bug_report.yml)、[功能需求](.github/ISSUE_TEMPLATE/feature_request.yml)、[文档问题](.github/ISSUE_TEMPLATE/documentation.yml)。已禁用空白 Issue。安全问题绝不能放进公开 Issue，请按 [SECURITY.md](SECURITY.md) 处理。流程见 [Issue 工作流](docs/internal/github/issue-workflow.md)。

## 许可证与版权

Whale-Film 是其所有者的专有商业软件，保留所有权利。不作为开源软件发布，不面向公众 Fork、再分发或自行部署。

第三方开源组件保留各自的许可证与声明：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)、[docs/OPEN_SOURCE_ATTRIBUTION.md](docs/OPEN_SOURCE_ATTRIBUTION.md)、[docs/LICENSE_COMPLIANCE.md](docs/LICENSE_COMPLIANCE.md)。

> **许可证文件状态（需要所有者处理）**：仓库中的 `LICENSE` 与 `package.json` 的 `license` 字段仍是早先决定采用的 GNU GPL-3.0（见变更记录 0.2.0），与上述专有商业软件的意图不一致。文档不能改变法律条款：需要权利人决定并替换许可证文件。在此之前，仓库对外声明的仍是 `LICENSE`。跟踪见 [docs/internal/project-audit.md](docs/internal/project-audit.md)。

影视作品、海报与资料的版权归其权利人所有。`public/media/` 中的图片由站点所有者提供并声明已获授权。演示影片为开放许可（Blender Foundation 等），署名见站点 `/credits` 页面。启用 TMDB 时本产品使用 TMDB API，但未获 TMDB 认可或认证。
