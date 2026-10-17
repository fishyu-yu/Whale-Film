# 映集 · CineFlow

轻量化影视流媒体网站：管理员统一配置经过授权的媒体来源并维护全站影视库，用户注册后即可浏览、搜索、收藏、续播电影、剧集与动漫。网站不保存视频文件，播放时只签发短时授权，视频由媒体提供方直接传输。

前台界面为 **映集**（[fishyu-yu/Whale-Film](https://github.com/fishyu-yu/Whale-Film)，基于 Abyss 主题），已合并到本仓库并改写为 Next.js 页面；后端、播放、账户与管理后台为 CineFlow。整合说明见 [docs/frontend.md](docs/frontend.md)。

> 原则：开源优先、集成优先、二次开发其次、自研最后。选型过程与依据见 [docs/open-source-evaluation.md](docs/open-source-evaluation.md)。

## 功能

- 前台（映集设计）：Spotlight 轮播首页，观影历史 / 电影 / 电视剧 / 动漫横排，片库按频道、国家、类型、年份之前、语言筛选与排序，实时搜索，作品详情弹窗，选集，收藏，观影历史，响应式布局
- 播放：Video.js 10，MP4 / WebM / HLS，断点续播、下一集、失败提示与自动恢复
- 账户：注册、登录、管理员角色、封禁（Better Auth）
- 后台 `/admin`：概览、影视 CRUD（含国家、语言、导演、海报 / 背景 / Logo、精选排序、首页轮播）与季集、发布 / 下架、文件索引与映射、媒体来源配置与验证、同步任务、用户管理、操作日志
- 影视元数据：TMDB 搜索、预览、导入、关联与更新（字段级覆盖保护，季集导入），内置开放电影资料；生产环境需确认 TMDB 商业授权后才会调用
- 媒体匹配：分页、可断点续跑的同步与定时同步，文件名识别（含中文），置信度打分与人工审核，播放检测，媒体提供方总览
- 媒体来源：DemoProvider（开放电影，开箱即用）、S3 兼容存储、夸克网盘扩展点（**需要官方授权，不可用**，见下文）
- 前端接口：`/api/v1/catalog`（原 `catalog.json` 格式）、`/api/poster/[slug]`（自动生成封面）

## 快速开始（本地开发）

需要 Node.js ≥ 22（开发使用 24）。不需要 Docker：

```bash
npm ci
npm run db:dev                 # 启动本地 Prisma Postgres（PGlite），记下输出的连接串
cp .env.example .env           # 填写 DATABASE_URL、DATABASE_IDLE_TIMEOUT_MS=1、密钥与管理员账户
npx prisma migrate deploy
npm run db:seed                # 管理员 + 演示来源 / 演示作品 + 映集片库（54 部）
npm run dev
```

打开 http://localhost:3000 ，用 `.env` 中的 `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` 登录后访问 `/admin`。

> `prisma dev` 会主动关闭空闲连接，本地开发请设置 `DATABASE_IDLE_TIMEOUT_MS=1`。多进程、端到端或性能测试建议使用真实 PostgreSQL（见 [docs/deployment.md](docs/deployment.md)）。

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

| 来源                                       | 位置                                                                          | 方式                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------- | -------------------------------------- |
| 映集前端 Whale-Film（GPL-3.0，所有者自有） | `src/styles/site/`、`public/media/`、`prisma/whale-catalog.json`、`frontend/` | Git 合并（保留历史），界面改写为 React |
| Abyss 主题（MIT，Om Gupta）                | `src/styles/abyss/`                                                           | 随映集前端引入，保留 LICENSE           |
| `create-next-app@16.4.2`                   | 初始工程配置                                                                  | 官方脚手架                             |
| shadcn/ui（MIT）                           | `src/components/ui/*`                                                         | 官方 CLI 生成，未修改                  |
| Better Auth CLI `auth@1.7.10`              | `prisma/schema.prisma` 中的认证模型                                           | 生成，仅增加 CineFlow 关系字段         |
| 其余所有第三方功能                         | `node_modules`                                                                | npm 软件包，锁定版本，未修改           |

**CineFlow 自行开发的部分**：影视 / 季 / 集与文件的关联模型，审核与发布流程，Provider 抽象与 Demo / S3 / Quark 实现，同步与自动匹配，播放授权（令牌与重定向），观看进度与续播逻辑，映集界面的 React 实现与后端对接、管理后台，许可证检查与声明生成脚本，测试与部署配置。

主要复用：Next.js、React、Better Auth、Video.js 10 + hls.js、Prisma、shadcn/ui + Radix UI、Tailwind CSS、Abyss、AWS SDK v3、@ctrl/video-filename-parser、Zod、pino、date-fns。完整清单与许可证：[docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)、[docs/OPEN_SOURCE_ATTRIBUTION.md](docs/OPEN_SOURCE_ATTRIBUTION.md)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、[docs/LICENSE_COMPLIANCE.md](docs/LICENSE_COMPLIANCE.md)。

## 关于夸克网盘

截至 2026-10，夸克有面向其官方 Agent 工具、由用户本人授权的开放平台接口，但我们没有找到公开的开发者文档，也没有找到允许服务器读取管理员网盘并向公众提供在线播放的条款。现有开源工具使用浏览器 Cookie 调用私有网页接口，不属于正式授权。因此 **QuarkProvider 只提供接口、OAuth 扩展点与“需要官方授权”（AUTHORIZATION_REQUIRED）状态，不实现任何逆向或 Cookie 登录**。取得官方授权后可按 [docs/provider-contract.md](docs/provider-contract.md) 实现。可用的替代方案是 S3 兼容对象存储。

## 尚未完成或受限的功能

- 夸克网盘接入（BLOCKED_BY_EXTERNAL_AUTHORIZATION）
- TMDB 真实调用未验证（没有令牌与商业协议；全部为契约 Mock 测试）；商业运营需与 TMDB 签约，并提供官方标识
- 映集片库的 54 部作品目前只有资料与图片，没有片源（播放按钮禁用）；可播放的是 7 部演示开放电影
- 其他资料来源（Cinemeta、TVmaze、Wikipedia）的使用条款需运营方自行确认
- S3Provider 只做了 mock 契约测试，未连接真实存储桶验证
- Docker Compose 未在开发机上实际运行（无 Docker），CI 会构建镜像
- 邮箱验证、找回密码、字幕、批量操作等，见 [docs/tasks.md](docs/tasks.md)

## 文档

[前端整合](docs/frontend.md) · [测试流程](docs/testing.md) · [架构](docs/architecture.md) · [Provider 契约](docs/provider-contract.md) · [云盘与播放源](docs/cloud-media.md) · [部署](docs/deployment.md) · [任务](docs/tasks.md) · [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [变更记录](CHANGELOG.md) · [AI 代理约定](AGENTS.md)

## 许可证与版权

本项目以 [GNU General Public License v3.0](LICENSE) 发布（`GPL-3.0-only`）。第三方组件按其各自许可证使用，见上文清单。

影视作品、海报与资料的版权归其原始权利人所有；`public/media/` 中的图片由站点所有者提供并声明已获授权。演示视频为 Blender Foundation 等发布的知识共享许可开放电影，署名见站点 `/credits` 页面。
