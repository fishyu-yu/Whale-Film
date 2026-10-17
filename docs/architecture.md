# 架构

## 总览

CineFlow 是一个 Next.js 16 单体应用（App Router，开启 Cache Components），连接一个 PostgreSQL 数据库。视频文件不经过应用服务器：应用只签发短时播放授权，然后把浏览器重定向到媒体提供方的地址。

```text
浏览器 ──HTTPS──> Caddy ──> Next.js（页面 / Server Actions / Route Handlers）──> PostgreSQL
   │                              │
   │  302 重定向（短时 URL）       └── Provider 适配器 ──> 媒体提供方 API（列文件、签发 URL）
   └──────────── 视频字节 ───────────────────────────────> 媒体提供方（S3 / 公开测试源）
```

运行服务：`app`、`db`，以及生产环境的 `caddy`；`migrate` 为一次性任务。没有队列、转码或缓存服务。

## 目录

| 路径                                                      | 内容                                                                                                     | 来源                                         |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `src/app/(site)/`                                         | 前台路由（映集设计，根布局只加载映集样式）；`@modal/(.)title` 拦截路由实现详情弹窗                       | 自研（界面来自映集前端）                     |
| `src/app/(console)/admin/`、`actions.ts`                  | 管理后台（Tailwind + shadcn/ui 根布局）与全部后台 Server Actions（每个都重新校验管理员身份并写审计日志） | 自研                                         |
| `src/components/ui/`                                      | shadcn/ui 组件                                                                                           | CLI 生成，未修改                             |
| `src/components/whale/`、`player/`、`admin/`、`console/`  | 前台组件（对应原 `app.js`）、播放器、后台组件                                                            | 自研                                         |
| `src/styles/abyss/`、`src/styles/site/`                   | Abyss 主题（MIT）与映集样式（原样保留），`bridge.css` 为 CineFlow 适配                                   | 映集前端 / 自研                              |
| `src/app/api/v1/catalog`、`api/poster`                    | 原 catalog.json 格式的片库接口、自动生成封面                                                             | 自研                                         |
| `src/server/catalog-filters.ts`                           | 频道、筛选、排序、相关推荐与 catalog.json 映射（纯函数，有单元测试）                                     | 自研                                         |
| `src/lib/auth.ts`、`auth-client.ts`                       | Better Auth 配置                                                                                         | 配置                                         |
| `src/lib/db.ts`                                           | Prisma 客户端单例（pg 适配器）                                                                           | 配置                                         |
| `src/server/session.ts`                                   | 数据访问层：`getUser` / `requireUser` / `requireAdmin`                                                   | 自研                                         |
| `src/server/catalog.ts`                                   | 前台查询（仅 PUBLISHED）                                                                                 | 自研                                         |
| `src/server/providers/`                                   | Provider 契约、Demo / S3 / Quark 实现、注册表                                                            | 自研（S3 基于 AWS SDK）                      |
| `src/server/sync-core.ts`、`media-parse.ts`               | 分页、可断点续跑的文件索引同步；文件名解析（含中文规则与置信度）与匹配打分                               | 自研（解析基于 @ctrl/video-filename-parser） |
| `src/server/matching.ts`                                  | 自动匹配（只处理高置信度）与人工审核操作                                                                 | 自研                                         |
| `src/server/metadata/`                                    | 元数据 Provider（TMDB、open-movies）、字段级合并策略、导入 / 关联 / 同步                                 | 自研（TMDB API v3，服务端 fetch）            |
| `src/server/playback.ts`、`playback-core.ts`、`crypto.ts` | 播放会话、文件选择与错误码、令牌、凭证加密                                                               | 自研（基于 node:crypto）                     |
| `src/server/playback-probe.ts`                            | 播放检测（Range、CORS、Content-Type、HLS 清单与分片）                                                    | 自研                                         |
| `src/app/api/cron/sync`                                   | 定时同步入口（Bearer `CRON_SECRET`）                                                                     | 自研                                         |
| `prisma/`                                                 | 模型、迁移、种子、演示目录                                                                               | 模型部分由 Better Auth CLI 生成              |
| `tests/e2e/`、`src/**/__tests__/`                         | Playwright 与 Vitest 测试                                                                                | 自研                                         |

## 数据模型

- Better Auth：`user`（含 `role`、`banned`）、`session`、`account`、`verification`。
- 影视：`Title`（MOVIE / SERIES，`isAnime`，国家、语言、导演、海报 / 背景 / Logo、精选排序 `sortOrder`、首页轮播 `featured`、资料来源、导入用 `externalId`，`status` = DRAFT / PUBLISHED / ARCHIVED，`metadataSource`，`credit` 版权说明）→ `Season` → `Episode`。
  - 元数据：`tmdbId`（与 `type` 组成唯一键）、`metadataProvider` + `metadataRef`（唯一）、`metadataLanguage`、`metadataSyncedAt`、`metadataSyncError`、`metadataSnapshot`（来源值）、`metadataOverrides`（管理员覆盖的字段）、`voteCount`、`externalIds`、`cast`；`Season` / `Episode` 也有 `tmdbId`、`airDate`、图片与 `metadataOverrides`。
  - 播放权利：`rightsStatus`（UNSPECIFIED / CLEARED / RESTRICTED）、`rightsExpiresAt`。
- 媒体：`MediaSource`（= ProviderConnection；provider id、非敏感 `config`、AES-256-GCM 加密的 `secrets`、`rootPath`、状态、`syncIntervalMin`）→ `MediaFile`（`fileKey` = Remote File ID、`folderId`、`parsed` 解析结果、`missing` = UNAVAILABLE、映射到 `titleId` 或 `episodeId`（一集可有多个文件）、`priority`、`matchStatus` / `matchScore` / `matchCandidates`、`probe`）。
- 运营：`SyncJob`（游标、心跳、尝试次数、日志、触发方式）、`MetadataSyncJob`、`PlaybackSession`、`AuditLog`。
- 观众：`Favorite`、`WatchProgress`（`mediaKey` = 剧集 id 或 `movie`，保证唯一键非空）。

## 关键流程

### 同步与匹配

1. 管理员点击“同步并自动匹配”（或 `POST /api/cron/sync` 定时触发）→ 创建 `SyncJob`，用 `after()` 在响应发送后于进程内运行。
2. `runSyncJob` 逐页调用 `provider.listFiles({ cursor })`，按 `(sourceId, fileKey)` upsert，每页保存游标；失败可从断点继续。完整扫描后，未再出现的文件标记 `missing`（不删除作品与关联）。
3. `autoMatchSource` 解析文件名（SxxEyy、第N季第N集、EP02、片名 + 年份、“片名 (年份)”目录），对现有作品打分（名称相似度 80% + 年份 20%）。只有解析置信度 ≥ 0.8、分数 ≥ 0.9 且没有接近的第二名时才自动关联（AUTO_MATCHED）；其余进入 NEEDS_REVIEW。**同步不再自动创建作品**。
4. 管理员在“匹配审核”中按作品分组处理：关联现有作品、搜索元数据并“导入资料并关联”（电视剧自动建季集）、新建空白草稿或忽略；作品单独审核发布。

### 元数据

1. 管理员在“元数据”页搜索 TMDB（或 open-movies），预览资料与重复检查。
2. 导入：创建 DRAFT 作品（类型 + TMDB ID 唯一，重复导入返回已有作品）；电视剧读取每季剧集。关联：逐字段选择使用元数据还是保留现有内容，保留的字段记为覆盖。
3. 更新（单部或批量）：管理员覆盖的字段不变，空值不覆盖，季集只增不删，文件关联不受影响。生产环境未确认 TMDB 商业授权时一律拒绝调用。

### 播放授权

1. 播放页（需登录）调用 `POST /api/playback {titleId, episodeId}`。
2. 服务端依次检查：作品已发布 → 播放权利 → 已关联文件 → 文件可用 → 来源启用且 Provider 支持浏览器播放 → 浏览器可播放格式（MP4 / WebM / HLS 优先，MKV / MOV 其次，其他返回 `PLAYBACK_UNSUPPORTED`）。通过后创建 `PlaybackSession`，签发 HMAC-SHA256 令牌 `{fileId, userId, exp, sessionId}`，返回同源地址 `/api/stream/<token>`；失败返回错误码（`MEDIA_NOT_FOUND`、`PROVIDER_UNAVAILABLE`、`AUTHORIZATION_REQUIRED`、`PLAYBACK_UNSUPPORTED`、`PLAYBACK_URL_EXPIRED`、`CONTENT_RIGHTS_RESTRICTED`）与中文提示，失败尝试也记录在会话表中。
3. `GET /api/stream/<token>` 校验签名与过期时间，调用 `provider.getPlaybackSource()`（S3 为剩余时长的预签名 URL），返回 302。浏览器直接从提供方获取视频；HLS 由 hls.js 依据重定向后的地址解析分片。
4. 播放出错（令牌或预签名 URL 过期、网络错误）时，播放器重新申请授权并从原位置继续，最多自动重试 2 次，之后显示错误与“重试”。

### 观看进度

播放器每 10 秒、暂停、结束以及页面隐藏时（`sendBeacon`）向 `POST /api/progress` 上报；播放到 95% 视为看完。首页“继续观看”、历史页与剧集列表读取该表。

## 安全要点

- 所有权限判断在服务端（`requireAdmin` / `requireUser`），后台每个 Server Action 都重新校验。
- 密码哈希、会话、生产环境登录限流（3 次 / 10 秒）由 Better Auth 提供。
- Provider 凭证 AES-256-GCM 加密存储，表单只写不读；日志对敏感字段脱敏。
- 播放令牌短时有效且与用户、文件绑定；`/api/stream` 返回 `no-store` 与 `no-referrer`。
- 安全响应头（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`）在 `next.config.ts` 中设置，HSTS 由 Caddy 设置。
- 数据库端口不对外暴露（Compose 中只在内部网络）。

## 关于 Cache Components

保留脚手架默认开启的 `cacheComponents`。应用有两个根布局（`(site)` 与 `(console)`），因此启用了 `experimental.globalNotFound`。几乎所有页面都需要按请求读取会话或数据库，因此它们在 `loading.tsx` 的 Suspense 边界后流式输出；导航组件中的 `usePathname()` 也放在 Suspense 中。开发期的“即时导航”校验改为按需开启（`experimental.instantInsights.validationLevel = "manual-warning"`）。
