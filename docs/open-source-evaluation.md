# 开源方案调研与选型报告

调研日期：2026-10-16。数据来源：GitHub REST API（许可证、Star、最近推送、最新 Release）、npm registry（版本、许可证、`gitHead`）、各项目 LICENSE 文件与 README 原文、官方文档。Star 数仅作参考，不作为选型依据。

## 1. 结论摘要

- **没有找到可以直接 Fork 作为 CineFlow 基础的完整开源影视网站**：现有完整系统要么是许可证/使用条款不允许商业运营（MoviePilot、LunaTV），要么是重型多服务媒体服务器（Jellyfin、Kyoo），要么定位不同（OpenList 文件列表、Seerr 求片管理、Stremio 插件客户端），要么依赖抓取第三方片源（movie-web 系列，已下线或归档）。
- 因此采用 **“组合成熟组件 + 只写业务代码”** 的 Next.js 单体架构：
  - 框架：Next.js 16（官方 `create-next-app` 脚手架）
  - 认证 / 会话 / 密码哈希 / RBAC：**Better Auth**（代替 Auth.js，原因见 §4.3）
  - 播放器：**Video.js 10**（React 版）+ 官方 hls.js 适配器（代替已弃用的 Vidstack）
  - UI：**shadcn/ui**（radix-nova 预设）+ Radix UI + Tailwind CSS 4
  - 数据库：PostgreSQL + **Prisma ORM 7**（迁移、类型安全查询）
  - 对象存储：**AWS SDK for JavaScript v3**（S3 兼容 Provider）
  - 文件名识别：**@ctrl/video-filename-parser**
  - 校验 / 日志 / 日期：Zod、pino、date-fns
  - 测试：Vitest、Playwright、aws-sdk-client-mock
- **夸克网盘**：未找到面向第三方开发者公开、可申请、允许服务器为公众提供在线播放的官方 API 与条款。现有开源实现（OpenList quark 驱动等）依赖复制浏览器 Cookie 调用网页私有接口，不属于正式授权。QuarkProvider 只保留接口与“不可用”状态。

## 2. 评分方法

每项 1–5 分（5 最好）：功能匹配度、维护状态、安全性（含历史漏洞与架构风险）、许可证适配（商业单服务器运营场景）、部署复杂度（越简单分越高）。总分仅用于排序，任何一项出现“阻断性问题”（许可证/条款冲突、授权问题）即不采用。

## 3. 完整应用候选（可否作为基础 Fork）

| 项目                              | URL                                          | 版本 / 活跃度                                           | 许可证（已核对）                                                                                              | 已实现功能                                       | 匹配度                                         | 使用方式                                                   | 二开工作量                                       | 许可证风险                                                                                         | 评分（功能/维护/安全/许可/部署） | 结论                                 |
| --------------------------------- | -------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------ |
| OpenList                          | https://github.com/OpenListTeam/OpenList     | v4.2.7（2026-10-15），2026-10-16 有推送，约 2.5 万 Star | AGPL-3.0（[LICENSE](https://github.com/OpenListTeam/OpenList/blob/main/LICENSE)）                             | 多网盘文件列表、WebDAV、在线预览                 | 低：不是影视站，无影视元数据、用户观看记录     | 若使用只能作为独立服务经 API 集成                          | 高                                               | **AGPL 网络服务源码义务**；夸克驱动基于 Cookie 调用私有网页接口，不构成授权                        | 2/5/3/2/4                        | **不采用**                           |
| MoviePilot                        | https://github.com/jxxghp/MoviePilot         | v3.1.6（2026-10-15）                                    | GPL-3.0；README 另有使用声明：仅供学习交流、**不得用于商业用途**、不得在国内平台宣传                          | NAS 媒体库自动化（订阅、下载、整理、刮削）       | 低：面向个人 NAS 与 PT 下载，非公众流媒体      | 不适用                                                     | 高                                               | **README 使用声明与商业运营冲突**（与 GPL 本身是否可附加限制存在疑问，按要求标记“待核实”，不纳入） | 2/5/3/1/3                        | **不采用（待核实，不纳入商业系统）** |
| MoviePilot-Plugins                | https://github.com/jxxghp/MoviePilot-Plugins | 2026-10-15 有发布                                       | GPL-3.0                                                                                                       | MoviePilot 插件市场                              | 低：依附 MoviePilot                            | 不适用                                                     | —                                                | 同上                                                                                               | 1/4/3/1/3                        | **不采用**                           |
| Jellyfin（server + jellyfin-web） | https://github.com/jellyfin/jellyfin-web     | jellyfin-web v12.2（2026-10-05）                        | GPL-2.0                                                                                                       | 完整媒体服务器：库扫描、元数据、转码、多端客户端 | 中：功能齐全，但以本地磁盘为媒体源、服务器转码 | 独立服务                                                   | 高（需要改造为管理员统一网盘来源、公众用户体系） | GPL-2.0 分发义务；需求明确“不要强行引入 Jellyfin”                                                  | 4/5/4/3/2                        | **不采用**                           |
| Kyoo                              | https://github.com/zoriya/Kyoo               | 活跃，v5 重构中                                         | GPL-3.0                                                                                                       | 媒体库、扫描器、转码、OIDC、Web/Android          | 中                                             | 多服务（api/auth/scanner/transcoder/front），官方提供 Helm | 高                                               | GPL-3.0                                                                                            | 4/4/3/3/1                        | **不采用**（服务过多，偏离轻量目标） |
| Stremio Web                       | https://github.com/Stremio/stremio-web       | v5.0.0-beta.42（2026-10-12）                            | GPL-2.0                                                                                                       | 插件化播放客户端                                 | 低：内容来自第三方插件生态                     | 不适用                                                     | 高                                               | GPL-2.0；插件生态版权风险                                                                          | 2/5/3/2/3                        | **不采用**                           |
| Seerr                             | https://github.com/seerr-team/seerr          | v3.5.0（2026-09-28）                                    | MIT                                                                                                           | Jellyfin/Plex 的求片与发现                       | 低：不提供播放                                 | 不适用                                                     | —                                                | 无                                                                                                 | 2/5/4/5/3                        | **不采用**（定位不符）               |
| LunaTV / MoonTV                   | https://github.com/MoonTechLab/LunaTV        | 活跃                                                    | 当前仓库据第三方资料为 **CC BY-NC-SA**（禁止商业，未能直接核对 LICENSE 文件，标记待核实）；早期 MoonTV 为 MIT | Next.js 影视聚合播放、收藏、历史                 | 中（前台相似）                                 | —                                                          | 中                                               | **非商业许可**；核心机制是聚合第三方采集站片源，存在版权风险                                       | 3/4/2/1/4                        | **不采用**                           |
| movie-web / P-Stream              | https://github.com/p-stream/p-stream         | movie-web 仓库已不存在（404）；p-stream 已归档          | MIT                                                                                                           | 抓取第三方片源的影视站                           | 低                                             | —                                                          | —                                                | 版权风险（抓取）                                                                                   | 1/1/2/3/4                        | **不采用**                           |

## 4. 组件候选

### 4.1 前端框架与 UI

| 项目         | URL                                         | 版本           | 许可证                              | 结论与理由                                                                                                                                          |
| ------------ | ------------------------------------------- | -------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next.js      | https://github.com/vercel/next.js           | 16.4.2         | MIT（`license.md`，© Vercel, Inc.） | **采用**。官方脚手架 `create-next-app@16.4.2` 生成；App Router + Server Actions 让后台 CRUD 无需单独 API 层。默认开启的 Cache Components 予以保留。 |
| shadcn/ui    | https://github.com/shadcn-ui/ui             | CLI 4.22.0     | MIT                                 | **采用**。通过官方 CLI 将组件源码复制到 `src/components/ui`（shadcn 的设计即为复制而非依赖），未修改。                                              |
| cn           | https://github.com/shadcn-ui/cn             | 0.5.0          | MIT（© 2026 shadcn）                | **采用**（shadcn CLI 自动引入的类名合并库）。                                                                                                       |
| Radix UI     | https://github.com/radix-ui/primitives      | radix-ui 1.8.1 | MIT（© WorkOS）                     | **采用**（shadcn/ui 底层）。                                                                                                                        |
| Tailwind CSS | https://github.com/tailwindlabs/tailwindcss | 4.3.3          | MIT                                 | **采用**。                                                                                                                                          |

### 4.2 播放器

| 项目        | URL                                 | 版本                                                        | 许可证                                                                                                        | 结论与理由                                                                   |
| ----------- | ----------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Video.js 10 | https://github.com/videojs/video.js | 10.1.0（2026-10-12）                                        | Apache-2.0（GitHub API 显示 NOASSERTION，已直接核对 LICENSE：“Copyright 2025-present Video.js contributors”） | **采用**。提供 React 组件、皮肤、`HlsJsVideo` 适配器与中文语言包；持续维护。 |
| Vidstack    | https://github.com/vidstack/player  | 无新 Release                                                | MIT                                                                                                           | **不采用**。仓库描述：已被 Video.js 10 取代，仅提供安全修复至 2028 年 1 月。 |
| hls.js      | https://github.com/video-dev/hls.js | 1.6.19（由 `@videojs/hlsjs-video@10.1.0` 锁定）；最新 1.7.3 | Apache-2.0（© 2017 Dailymotion；部分文件 © Brightcove）                                                       | **间接采用**（经 Video.js 官方适配器）。                                     |

### 4.3 认证与权限

| 项目                 | URL                                        | 版本                                          | 许可证                  | 结论与理由                                                                                                                                                   |
| -------------------- | ------------------------------------------ | --------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Better Auth          | https://github.com/better-auth/better-auth | 1.7.10（2026-10-15）                          | MIT（© Bereket Engida） | **采用**。内置邮箱密码注册登录、安全密码哈希、数据库会话、`admin` 插件（角色、封禁、用户管理）、生产环境登录限流；CLI（`auth@1.7.10`）直接生成 Prisma 模型。 |
| Auth.js（next-auth） | https://github.com/nextauthjs/next-auth    | next-auth 4.24.15（2026-07-20）；v5 长期 beta | ISC                     | **不采用**。2025-09 起由 Better Auth 团队维护并进入维护模式，官方建议新项目使用 Better Auth；Credentials 方式不提供注册与密码哈希，需要自行实现。            |

### 4.4 数据、存储与工具

| 项目                                    | URL                                               | 版本                          | 许可证                      | 结论与理由                                                                                         |
| --------------------------------------- | ------------------------------------------------- | ----------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------- |
| Prisma ORM                              | https://github.com/prisma/orm                     | 7.10.1（稳定）；8.0.0 仍为 RC | Apache-2.0                  | **采用 7.x 稳定版**。迁移、类型安全、`pg` 驱动适配器；`prisma dev` 提供无 Docker 的本地 Postgres。 |
| node-postgres                           | https://github.com/brianc/node-postgres           | 8.23.1                        | MIT                         | **采用**（Prisma 驱动适配器）。                                                                    |
| AWS SDK for JS v3                       | https://github.com/aws/aws-sdk-js-v3              | 3.1152.0                      | Apache-2.0                  | **采用**：S3 兼容 Provider（AWS S3、Cloudflare R2、Backblaze B2 等），预签名 URL 播放。            |
| @ctrl/video-filename-parser             | https://github.com/scttcper/video-filename-parser | 5.12.0                        | MIT                         | **采用**：发布名解析（片名、年份、季集）。                                                         |
| parse-torrent-title                     | npm `parse-torrent-title`                         | 3.0.1                         | MIT                         | 备选；不采用（TypeScript 类型与维护度不如上者）。                                                  |
| Zod / pino / date-fns / Sonner / Lucide | 见 docs/DEPENDENCIES.md                           | —                             | MIT / MIT / MIT / MIT / ISC | **采用**。                                                                                         |

### 4.5 元数据服务

| 服务       | 结论                                                                                                                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TMDB API   | **当前不接入**。[API 使用条款](https://www.themoviedb.org/api-terms-of-use)规定：未经另行书面协议不得用于商业用途；必须展示 TMDB 标识与指定免责声明；缓存不得超过 6 个月。CineFlow 默认使用管理员手动录入 + 文件名生成草稿，接入 TMDB 列为待办（需运营方确认用途与协议）。 |
| 海报与剧照 | 不内置任何第三方海报。管理员只能填写已获授权的图片 URL，未填写时使用生成的渐变封面。                                                                                                                                                                                       |

### 4.6 部署

| 项目                        | 版本                        | 许可证               | 结论                                        |
| --------------------------- | --------------------------- | -------------------- | ------------------------------------------- |
| Docker 官方 Node 镜像       | `node:24.22.0-alpine3.23`   | 镜像内软件各自许可证 | 采用（多阶段构建，Next.js standalone 输出） |
| Docker 官方 PostgreSQL 镜像 | `postgres:17.11-alpine3.23` | PostgreSQL License   | 采用                                        |
| Caddy                       | `caddy:2.11.4-alpine`       | Apache-2.0           | 采用（自动 HTTPS 反向代理）                 |

## 5. 媒体来源调研

| 来源                               | 结论                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 夸克网盘（Quark Drive）            | 未找到公开的开发者平台文档（接入流程、OAuth 参数、接口与可用条款）。公开报道中的接入（如 2026-09 与千问打通）属于合作方授权集成，不等于对第三方开放。开源工具普遍使用 Cookie + 私有网页接口，且会触发风控。**结论：不实现，保留 QuarkProvider 扩展点，状态为 UNSUPPORTED。** 获得官方书面授权与正式 API 后再实现。 |
| DemoProvider                       | 使用 Wikimedia Commons 托管的 Blender 开放电影（CC BY 2.5 / 3.0 / 4.0、CC BY-SA 3.0，许可证取自 Commons 文件元数据）与 Mux 公开 HLS 测试流。已实现并通过真实播放测试。                                                                                                                                             |
| S3 兼容存储（AlternativeProvider） | 基于官方 AWS SDK，支持主流 S3 兼容服务；运营方自行上传有权分发的内容。已用 aws-sdk-client-mock 做契约测试；尚未对真实存储桶做端到端验证（需真实凭证）。                                                                                                                                                            |

## 6. 复用方式汇总

| 优先级 | 方式              | 在本项目中的应用                                                                                                                 |
| ------ | ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1      | 官方软件包 / 镜像 | Next.js、Better Auth、Video.js、Prisma、AWS SDK、Zod 等全部经 npm 安装并锁定版本；Postgres、Caddy、Node 使用官方镜像             |
| 2      | 稳定 API / SDK    | S3 API（AWS SDK）、Better Auth 服务端 API（用户角色与封禁）                                                                      |
| 3      | 插件 / 适配器     | Better Auth `admin` 与 `nextCookies` 插件；Video.js `HlsJsVideo` 适配器；Prisma `pg` 驱动适配器；CineFlow 自身的 Provider 适配器 |
| 4      | Fork              | 无（没有合适的上游完整应用）                                                                                                     |
| 5      | 自研              | 影视与文件关联、审核发布、Provider 抽象、播放授权、观看进度、前后台业务界面                                                      |

## 7. 待核实事项

- MoviePilot README 附加的“禁止商业用途”声明与 GPL-3.0 的关系（未纳入，不影响本项目）。
- LunaTV 当前 LICENSE 文件原文（未纳入，不影响本项目）。
- 夸克官方是否提供第三方开放平台及其条款（需运营方向夸克官方书面确认）。
- TMDB 商业使用协议（如需接入）。

## 8. 补充：映集前端合并（2026-10-17）

所有者提供了自己的前端仓库 fishyu-yu/Whale-Film（当时以 GPL-3.0 发布；2026-10-18 起项目整体改为闭源专有，见 docs/LICENSE_COMPLIANCE.md 第 7 节），由 OpenAI Sites 生成的静态站，基于 [Abyss](https://github.com/AumGupta/abyss-jellyfin)（MIT，Om Gupta）主题。处理方式：

- 以 Git 合并方式引入并保留历史；当时所有者决定使用 GPL-3.0-only，后于 2026-10-18 改为闭源专有。现有依赖均允许闭源商业使用（见 `license:check`）。
- 样式文件原样复用；页面逻辑（原生 JS）改写为 React，以接入数据库、账户与播放。
- 海报等图片由所有者声明已获授权，记录在 docs/LICENSE_COMPLIANCE.md。
