# 依赖登记（Dependencies）

本表登记所有**直接**依赖。版本以 `package-lock.json` 锁定版本为准；许可证已对照包内 LICENSE 文件核实（见 docs/LICENSE_COMPLIANCE.md）。间接依赖的完整清单与版权声明由 `node scripts/generate-notices.mjs` 生成到 `THIRD_PARTY_NOTICES.md`。

字段说明：**修改** = 是否修改了第三方代码；**署名** = 许可证是否要求保留版权/许可声明；**源码** = 分发时是否需要提供源码；**商业限制** = 许可证是否限制商业使用。Commit 列来自 npm 发布元数据 `gitHead`，未发布该字段的包标注 `—`（以 npm 版本为准）。

## 运行时依赖

| 名称                                              | 作者 / 组织                                                   | 项目地址                                               | 许可证     | 版本     | Commit  | 用途                                                       | 使用方式                      | 修改 | 署名               | 源码 | 商业限制 |
| ------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------ | ---------- | -------- | ------- | ---------------------------------------------------------- | ----------------------------- | ---- | ------------------ | ---- | -------- |
| next                                              | Vercel, Inc.                                                  | https://github.com/vercel/next.js                      | MIT        | 16.4.2   | —       | Web 框架                                                   | npm 包                        | 否   | 是                 | 否   | 无       |
| react / react-dom                                 | Meta Platforms, Inc. and affiliates                           | https://github.com/facebook/react                      | MIT        | 19.3.0   | 1d34f91 | UI 库                                                      | npm 包                        | 否   | 是                 | 否   | 无       |
| better-auth                                       | Bereket Engida                                                | https://github.com/better-auth/better-auth             | MIT        | 1.7.10   | —       | 认证、会话、密码哈希、admin 插件                           | npm 包 + 配置                 | 否   | 是                 | 否   | 无       |
| @videojs/react                                    | Video.js contributors                                         | https://github.com/videojs/video.js                    | Apache-2.0 | 10.1.0   | —       | 播放器 UI                                                  | npm 包                        | 否   | 是（含 NOTICE 时） | 否   | 无       |
| @videojs/hlsjs-video                              | Video.js contributors                                         | https://github.com/videojs/video.js                    | Apache-2.0 | 10.1.0   | —       | hls.js 适配器（引入 hls.js 1.6.19）                        | npm 包                        | 否   | 是                 | 否   | 无       |
| @prisma/client / @prisma/adapter-pg               | Prisma（package.json 作者 Tim Suchanek）                      | https://github.com/prisma/orm                          | Apache-2.0 | 7.10.1   | —       | ORM 客户端与 pg 驱动适配器                                 | npm 包 + 生成代码             | 否   | 是                 | 否   | 无       |
| pg                                                | Brian Carlson                                                 | https://github.com/brianc/node-postgres                | MIT        | 8.23.1   | 0980cef | PostgreSQL 驱动                                            | npm 包                        | 否   | 是                 | 否   | 无       |
| @aws-sdk/client-s3, @aws-sdk/s3-request-presigner | AWS SDK for JavaScript Team (Amazon)                          | https://github.com/aws/aws-sdk-js-v3                   | Apache-2.0 | 3.1152.0 | —       | S3 兼容 Provider                                           | npm 包                        | 否   | 是                 | 否   | 无       |
| @ctrl/video-filename-parser                       | Scott Cooper                                                  | https://github.com/scttcper/video-filename-parser      | MIT        | 5.12.0   | 84fece5 | 文件名识别                                                 | npm 包                        | 否   | 是                 | 否   | 无       |
| zod                                               | Colin McDonnell                                               | https://github.com/colinhacks/zod                      | MIT        | 4.6.7    | b500a2e | 输入与配置校验                                             | npm 包                        | 否   | 是                 | 否   | 无       |
| fast-xml-parser                                   | Amit Kumar Gupta                                              | https://github.com/NaturalIntelligence/fast-xml-parser | MIT        | 5.11.2   | —       | TVBox XML 配置与站点响应解析（关闭实体处理，拒绝 DOCTYPE） | npm 包                        | 否   | 是                 | 否   | 无       |
| pino                                              | Matteo Collina, David Mark Clements and the Pino contributors | https://github.com/pinojs/pino                         | MIT        | 10.4.0   | b29dbe9 | 日志                                                       | npm 包                        | 否   | 是                 | 否   | 无       |
| date-fns                                          | Sasha Koss and Lesha Koss                                     | https://github.com/date-fns/date-fns                   | MIT        | 4.4.0    | —       | 日期格式化                                                 | npm 包                        | 否   | 是                 | 否   | 无       |
| radix-ui                                          | WorkOS                                                        | https://github.com/radix-ui/primitives                 | MIT        | 1.8.1    | —       | 无障碍基础组件                                             | npm 包（shadcn 生成组件引用） | 否   | 是                 | 否   | 无       |
| cn                                                | shadcn                                                        | https://github.com/shadcn-ui/cn                        | MIT        | 0.5.0    | —       | 类名合并                                                   | npm 包                        | 否   | 是                 | 否   | 无       |
| class-variance-authority                          | Joe Bell                                                      | https://github.com/joe-bell/cva                        | Apache-2.0 | 0.7.1    | —       | 组件变体                                                   | npm 包（shadcn）              | 否   | 是                 | 否   | 无       |
| lucide-react                                      | Lucide Icons and Contributors                                 | https://github.com/lucide-icons/lucide                 | ISC        | 1.58.0   | —       | 图标                                                       | npm 包                        | 否   | 是                 | 否   | 无       |
| sonner                                            | Emil Kowalski                                                 | https://github.com/emilkowalski/sonner                 | MIT        | 2.0.8    | ecce184 | 消息提示                                                   | npm 包                        | 否   | 是                 | 否   | 无       |
| next-themes                                       | Paco Coursey                                                  | https://github.com/pacocoursey/next-themes             | MIT        | 0.4.6    | —       | shadcn Toaster 依赖                                        | npm 包                        | 否   | 是                 | 否   | 无       |
| tw-animate-css                                    | Luca Bosin (Wombosvideo)                                      | https://github.com/Wombosvideo/tw-animate-css          | MIT        | 1.4.0    | —       | 动画工具类                                                 | CSS 导入                      | 否   | 是                 | 否   | 无       |
| server-only                                       | 未在包内声明作者（React 团队发布的标记包）                    | https://www.npmjs.com/package/server-only              | MIT        | 0.0.1    | —       | 防止服务端模块进入客户端                                   | npm 包                        | 否   | 是                 | 否   | 无       |

## 复制进仓库的第三方源码

| 名称                      | 来源                                                                                   | 许可证                              | 位置                                                                          | 修改                                                  | 说明                                               |
| ------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------- |
| 映集前端（Whale-Film）    | https://github.com/fishyu-yu/Whale-Film @ 5c547b4                                      | 站点所有者自有（原以 GPL-3.0 发布） | `src/styles/site/`、`public/media/`、`prisma/whale-catalog.json`、`frontend/` | 样式未改；界面改写为 React（`src/components/whale/`） | Git 合并保留历史，见 docs/frontend.md              |
| Abyss 主题                | https://github.com/AumGupta/abyss-jellyfin @ 2f809171ed7f3a34b5e78297608b5f2b63dd3f0f  | MIT © 2026 Om Gupta                 | `src/styles/abyss/abyss.css`、`spotlight.css`                                 | 映集前端已移除 Google Fonts 导入、图标字体改为本地    | 需署名：保留 LICENSE，页脚与 /open-source          |
| Material Icons Round 字体 | npm material-icons@1.13.12（https://github.com/marella/material-icons），字体 © Google | Apache-2.0                          | `src/styles/abyss/material-icons-round.woff2`                                 | 否                                                    | 署名见 THIRD_PARTY_NOTICES                         |
| shadcn/ui 组件            | https://github.com/shadcn-ui/ui（CLI `shadcn@4.22.0`，preset radix-nova）              | MIT（© shadcn）                     | `src/components/ui/*`                                                         | 否                                                    | 由官方 CLI 生成；shadcn 的分发方式即复制源码到项目 |
| Better Auth 数据模型      | `auth@1.7.10 generate --adapter prisma`                                                | MIT                                 | `prisma/schema.prisma` 中 User/Session/Account/Verification                   | 仅为 User 增加 CineFlow 反向关系                      | 生成代码                                           |
| create-next-app 模板      | `create-next-app@16.4.2`                                                               | MIT                                 | 初始配置文件（`eslint.config.mjs`、`tsconfig.json` 等）                       | 是（配置调整）                                        | 脚手架                                             |

## 开发依赖（不随生产镜像分发）

| 名称                                 | 许可证       | 版本            | 用途                                                   |
| ------------------------------------ | ------------ | --------------- | ------------------------------------------------------ |
| prisma (CLI)                         | Apache-2.0   | 7.10.1          | 迁移、生成客户端、`prisma dev` 本地数据库              |
| typescript                           | Apache-2.0   | 5.9.3           | 类型检查                                               |
| eslint / eslint-config-next          | MIT          | 9.39.5 / 16.4.2 | 代码检查                                               |
| prettier                             | MIT          | 3.9.10          | 格式化                                                 |
| vitest                               | MIT          | 5.0.5           | 单元 / 契约测试                                        |
| @playwright/test                     | Apache-2.0   | 1.64.1          | 端到端测试                                             |
| aws-sdk-client-mock                  | MIT          | 4.1.0           | S3 Provider 契约测试                                   |
| shadcn (CLI)                         | MIT          | 4.22.0          | 组件生成；构建时提供 `shadcn/tailwind.css`             |
| tailwindcss / @tailwindcss/turbopack | MIT          | 4.3.3           | CSS 构建                                               |
| tsx                                  | MIT          | 4.23.15         | 运行 TypeScript 种子脚本（也用于 Docker migrate 任务） |
| dotenv                               | BSD-2-Clause | 18.0.8          | 读取 `.env`（Prisma 配置、Playwright）                 |
| @types/*                             | MIT          | —               | 类型定义                                               |

## 容器镜像与外部服务

| 名称                                     | 版本               | 许可证                                  | 用途                                        |
| ---------------------------------------- | ------------------ | --------------------------------------- | ------------------------------------------- |
| node（Docker 官方镜像）                  | 24.22.0-alpine3.23 | Node.js: MIT；Alpine 软件包各自许可证   | 构建与运行                                  |
| postgres（Docker 官方镜像）              | 17.11-alpine3.23   | PostgreSQL License                      | 数据库                                      |
| caddy（Docker 官方镜像）                 | 2.11.4-alpine      | Apache-2.0                              | HTTPS 反向代理                              |
| Wikimedia Commons / test-streams.mux.dev | —                  | 内容为 CC BY / CC BY-SA（见 /credits）  | DemoProvider 的公开测试媒体，直接从原站播放 |
| TMDB API v3（api.themoviedb.org）        | v3                 | TMDB API 使用条款（商业使用需另签协议） | 影视元数据（服务端 fetch 调用，未使用 SDK） |

TMDB 集成没有新增 npm 依赖。评估过的第三方 SDK（例如 tmdb-ts、moviedb-promise，均为 MIT）只是类型化的请求封装，不处理我们需要的逐字段语言回退、429 / 5xx 重试和可注入 `fetch` 的契约测试，因此直接用平台 `fetch` + Zod 实现，约 100 行。

## 更新流程

1. Dependabot 每周提交 npm 更新（`.github/dependabot.yml`）。
2. 合并前 CI 运行 `npm run license:check` 与 `npm audit --omit=dev --audit-level=high`。
3. 新增直接依赖时，更新本表并运行 `node scripts/generate-notices.mjs`。
