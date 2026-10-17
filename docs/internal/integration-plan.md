# TMDB 与夸克网盘集成计划（内部）

日期：2026-10-17　分支：`claude/whale-film-tmdb-quark-7ac38f`（同时建立 `feat/integrations-tmdb-quark` 指向同一提交）

## 1. 审计结论

| 项目          | 现状                                                                                                                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 框架          | Next.js 16.4.2（App Router、Cache Components、`proxy`）、React 19.3、TypeScript 5、Prisma 7.10（pg 适配器）、PostgreSQL                                                                                                 |
| 认证          | Better Auth 1.7（邮箱密码 + admin 插件），`src/server/session.ts` 的 `requireUser` / `requireAdmin`                                                                                                                     |
| 影视模型      | `Title`（MOVIE/SERIES）→ `Season` → `Episode`；`externalId`（映集片库用 `movie:<id>` 形式，取自原 catalog.json）；`metadataSource` = MANUAL/FILENAME/PROVIDER；`metadataRef`                                            |
| 媒体          | `MediaSource`（= ProviderConnection，凭证 AES-256-GCM 加密）→ `MediaFile`（`fileKey` = Remote File ID，`missing`，映射 `titleId` / `episodeId`，`priority`）；`SyncJob`                                                 |
| Provider 架构 | 已有统一契约 `MediaProvider`（getCapabilities / validateConnection / listFiles / getFileInfo / getPlaybackSource / disconnect）、注册表、Demo / S3 / Quark（UNSUPPORTED）、契约测试                                     |
| 文件名解析    | `@ctrl/video-filename-parser`（MIT）+ `media-parse.ts` 适配；无中文规则；无置信度                                                                                                                                       |
| 匹配          | `autoMatchSource`：名称完全相同即关联，找不到则自动创建 DRAFT 作品（无人工审核环节、无置信度）                                                                                                                          |
| 播放          | Video.js 10 + hls.js；`POST /api/playback` 签发 HMAC 令牌 → `/api/stream/<token>` 302 到提供方；断点续播、进度上报、下一集、过期自动重新申请均已实现；错误码只有 `not_available` 等                                     |
| 后台          | 概览、作品 CRUD / 季集、发布下架、文件索引与映射、媒体来源、同步任务、用户、操作日志（shadcn/ui）                                                                                                                       |
| TMDB          | **未实现**。仅 `/credits` 有一句免责声明；`docs/tasks.md` 标记为受商业授权限制                                                                                                                                          |
| 夸克          | `QuarkProvider` 仅扩展点，全部方法返回 UNSUPPORTED                                                                                                                                                                      |
| 测试          | Vitest 54 个单元 / 契约测试；Playwright 16 个端到端测试                                                                                                                                                                 |
| Git           | 工作区干净；远程 `origin` = github.com/fishyu-yu/Whale-Film                                                                                                                                                             |
| 许可证        | 仓库 `LICENSE` 与 `package.json` 为 **GPL-3.0-only**，而任务说明称项目为“商业闭源”。两者冲突，需要运营方决定（见第 8 节）。本次只使用 MIT / Apache-2.0 / BSD 等宽松许可证组件（两种模式下都兼容），**未新增任何依赖**。 |

## 2. 外部授权调研

- **TMDB**（2026-10-17 读取 <https://www.themoviedb.org/api-terms-of-use>）：商业使用需与 TMDB 另签书面协议（可能收费）；必须展示 TMDB 标识（不得比本站标识更醒目）与“未获 TMDB 认可或认证”声明；缓存不得超过 6 个月；许可终止时须删除全部 TMDB 内容；不得把 TMDB 当作图片托管。→ 新增 `TMDB_COMMERCIAL_LICENSE_CONFIRMED`（默认 false）。生产环境未确认时 TMDB 调用一律拒绝并显示 `BLOCKED_BY_EXTERNAL_AUTHORIZATION`。
- **夸克网盘**：检索到夸克官方发布的 Agent Skill 声称通过“夸克开放平台 API”和 OAuth 式授权操作**用户本人**的网盘，但未找到公开的开发者文档（应用注册、授权端点、令牌有效期）或允许“服务器读取管理员网盘并向公众提供在线播放、商业分发”的条款。OpenList 等项目使用 Cookie 访问私有网页接口，不属于授权集成。→ `QuarkProvider` 保持不可用，状态改为更准确的 `AUTHORIZATION_REQUIRED`，保留 OAuth 扩展点，不调用任何未公开接口。
- **影视作品版权**：与 TMDB 数据许可、网盘接入许可相互独立。新增作品级“播放权利”字段（`rightsStatus`、`rightsExpiresAt`），播放前检查。

## 3. 设计

### 3.1 元数据层 `src/server/metadata/`

```
MetadataProvider（接口）
 ├─ tmdb          TMDB API v3，服务端 fetch 封装（无官方 SDK；第三方 SDK 不处理语言回退与限流重试，不值得新增依赖）
 └─ open-movies   Blender 开放电影的自有资料（CC 许可，取自原 prisma/demo-catalog.ts），用于在没有 TMDB 授权时跑通完整链路与测试
```

- `tmdb-client.ts`：Bearer 认证、Zod 校验、401/404/429/5xx 映射、429 按 `Retry-After` 重试、5xx 指数退避；`fetch` 可注入（测试用契约 Mock）。
- `tmdb.ts`：搜索（movie / tv / 按 ID）、详情（`append_to_response=credits,external_ids,translations`，一次请求拿到多语言）、季详情（主语言 + 回退语言各一次）、Configuration API（图片地址与尺寸，内存缓存 24 小时）。
- 语言：`TMDB_LANGUAGE`（默认 zh-CN），`TMDB_FALLBACK_LANGUAGES`（默认 `en-US,original`）。空字段与 TMDB 自动生成的“第 N 集 / Episode N”占位名视为缺失；不生成任何“翻译”。国家 / 语言名称用 `Intl.DisplayNames` 由 ISO 代码转换为中文（标准区域数据，不是 TMDB 翻译）。
- 图片：保存完整 URL（海报 w500、背景 w1280、剧照 w300、头像 w185），前台按场景用 `tmdbImage(url, variant)` 改写尺寸（列表 w342、详情 w500、首页背景 w1280）。导入时“使用 TMDB 图片”默认**不勾选**，需管理员确认图片授权。图片失败回退到 `/api/poster/[slug]` 生成的封面。

### 3.2 字段级覆盖策略

| 层         | 存储                                                          |
| ---------- | ------------------------------------------------------------- |
| 来源字段   | `Title.metadataSnapshot`（最近一次从提供方取得的规范化值）    |
| 管理员覆盖 | `Title/Season/Episode.metadataOverrides`（被锁定的字段名）    |
| 最终展示   | 原有列（`name`、`overview`、`posterUrl` …），前台读取方式不变 |

同步规则（`merge.ts`，纯函数）：字段在覆盖列表中 → 不动；来源值为空 → 不动（不用空值覆盖有效数据）；否则写入来源值。管理员在后台修改已关联作品的字段时，自动把改动的字段加入覆盖列表；可逐项“恢复同步”。

### 3.3 唯一性与去重

- `Title`：`@@unique([type, tmdbId])`（类型 + TMDB ID，电影与剧集 ID 空间不同）；`@@unique([metadataProvider, metadataRef])`（通用提供方引用，如 `tmdb` + `movie:157336`）。
- 导入前检查：同类型同 TMDB ID → 直接提示“已导入”；`externalId` 相同或名称 + 年份相近 → 提示“可能重复”，提供“关联现有作品”。
- `Season (titleId, number)`、`Episode (seasonId, number)` 原有唯一键保证重复同步不产生重复季集。

### 3.4 媒体层

- `MediaProvider.listFiles` 改为分页：`{ cursor, pageSize } → { files, nextCursor }`，S3 直接使用 ContinuationToken。
- `ProviderFile` 增加 `folderId`、`modifiedAt`；对外的统一文件结构 `MediaFileInfo`（providerType、connectionId、remoteFileId、name、size、mimeType、path、folderId、available、lastSyncedAt）。
- 同步（`sync-core.ts`）：逐页 upsert，每页后写入 `SyncJob.cursor` 与心跳；单页失败重试 3 次（退避）；失败后保留游标可“继续”；完整扫描结束后才把未出现的文件标记为不可用（`missing = true`，界面显示 UNAVAILABLE），**从不删除作品或映射**；同步日志写入 `SyncJob.log`。
- 定时同步：`MediaSource.syncIntervalMin` + `POST /api/cron/sync`（`Authorization: Bearer $CRON_SECRET`），由系统 cron / 容器调度器调用，不新增常驻服务。
- 失效检测：完整扫描对比 + 文件“播放检测”（Range、CORS、Content-Type、HLS 清单与首个分片）。

### 3.5 匹配流程

```
MediaFile ──解析──> ParsedMedia（名称、年份、季、集、清晰度、格式、置信度）
   │
   ├─ 与现有作品打分（名称 / 原名 / 年份 / 类型）≥ 0.9 且唯一 → AUTO_MATCHED（仍可人工修改，作品仍需人工发布）
   └─ 其余 → NEEDS_REVIEW；审核页按“名称 + 年份 + 类型”分组：
        现有作品候选（分数）｜元数据候选（TMDB / 开放电影，分数）
        操作：关联现有作品 / 从元数据导入并关联（自动建季集）/ 新建空白草稿并关联 / 忽略
```

不再在同步中自动创建作品。`MediaFile.matchStatus`：UNMATCHED / AUTO_MATCHED / NEEDS_REVIEW / CONFIRMED / IGNORED。

### 3.6 播放

`POST /api/playback` → `PlaybackSession`（用户、作品、剧集、文件、来源、状态、错误码、过期时间）。依次检查：登录 → 作品已发布 → 播放权利（`rightsStatus` / `rightsExpiresAt`）→ 关联文件 → 来源启用且 Provider 支持播放 → 浏览器可播放格式（mp4/m4v/webm/m3u8 优先，mkv/mov 次之，avi/ts 等返回 `PLAYBACK_UNSUPPORTED`）。令牌携带会话 ID；`/api/stream` 校验会话，302 到提供方 URL（视频字节不经过 Next.js）。错误码：`MEDIA_NOT_FOUND`、`PROVIDER_UNAVAILABLE`、`AUTHORIZATION_REQUIRED`、`PLAYBACK_UNSUPPORTED`、`PLAYBACK_URL_EXPIRED`、`CONTENT_RIGHTS_RESTRICTED`，播放器显示对应中文提示。

## 4. 数据库变更（迁移 `metadata_media_integration`，只增不删）

| 表 / 类型              | 变更                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Title`                | `tmdbId`、`metadataProvider`、`metadataLanguage`、`metadataSyncedAt`、`metadataSyncError`、`metadataOverrides`、`metadataSnapshot`、`voteCount`、`externalIds`、`cast`、`rightsStatus`、`rightsExpiresAt` |
| `Season`               | `tmdbId`、`airDate`、`posterUrl`、`metadataOverrides`                                                                                                                                                     |
| `Episode`              | `tmdbId`、`airDate`、`stillUrl`、`metadataOverrides`                                                                                                                                                      |
| `MediaSource`          | `syncIntervalMin`                                                                                                                                                                                         |
| `MediaFile`            | `folderId`、`modifiedAt`、`matchStatus`、`matchScore`、`matchCandidates`、`probe`、`probedAt`                                                                                                             |
| `SyncJob`              | `trigger`、`cursor`、`scanStartedAt`、`heartbeatAt`、`attempts`、`log`                                                                                                                                    |
| 新表 `MetadataSyncJob` | 批量更新元数据任务                                                                                                                                                                                        |
| 新表 `PlaybackSession` | 播放会话                                                                                                                                                                                                  |
| 新枚举                 | `MatchStatus`、`RightsStatus`、`PlaybackStatus`                                                                                                                                                           |

现有数据：迁移把已关联文件的 `matchStatus` 设为 CONFIRMED，其余为 UNMATCHED；不回填 `tmdbId`（`externalId` 只作为重复提示），避免误把编辑整理的资料交给 TMDB 覆盖。生产执行前先 `pg_dump` 备份，回滚步骤见 `docs/deployment.md`。

需求中的名称与实现对应：MetadataSource → `Title.metadataProvider` / `metadataSource`；MediaProviderConfig / ProviderConnection → `MediaSource`；EpisodeMedia → `MediaFile.titleId / episodeId`（一集多文件、一个文件知道其来源）。

## 5. 修改文件

- 新增：`src/server/metadata/*`、`src/server/matching.ts`、`src/server/playback-core.ts`、`src/server/playback-probe.ts`、`src/app/api/cron/sync/route.ts`、后台 `metadata/`、`providers/`、`matching/` 页面、`src/components/whale/fallback-img.tsx`、对应测试。
- 修改：`prisma/schema.prisma`、`providers/{types,demo,s3,quark}.ts`、`media-parse.ts`、`sync-core.ts`、`playback.ts`、`api/playback`、`api/stream`、`player.tsx`、`admin/actions.ts`、后台作品 / 文件 / 来源 / 同步页面、`admin-nav.tsx`、`status-badge.tsx`、`catalog-filters.ts`、`movie-card.tsx`、`detail.tsx`、`spotlight.tsx`、`/credits`、`/about`、`.env.example`、文档。
- 移动：`prisma/demo-catalog.ts` → `src/server/metadata/open-movies-catalog.ts`（种子改为引用新路径）。

## 6. 集成顺序

1. 审计与本计划（docs）
2. Schema + 迁移
3. 元数据层：TMDB 客户端、开放电影提供方、合并策略、导入 / 关联 / 同步
4. 媒体层：分页契约、Quark 状态、断点续跑同步、定时同步入口
5. 文件名解析增强（中文、清晰度、格式、置信度）+ 匹配打分与审核
6. 后台界面：元数据搜索与预览、批量更新、Provider 总览、匹配审核、播放检测
7. 播放会话与错误码、播放器提示
8. 测试、文档、提交

## 7. 测试策略

- 单元 / 契约（Vitest，无网络）：TMDB 响应解析、语言回退、图片路径、401/429/5xx、合并策略与覆盖保护、文件名解析、匹配打分、Provider 分页 / 未授权、播放选择与错误码、播放检测。
- 集成（Vitest，需 `INTEGRATION_DATABASE_URL`）：重复导入、电视剧季集导入、同步分页 / 去重 / 失效 / 断点续跑、元数据更新不删除文件关联。
- 端到端（Playwright）：管理员通过开放电影提供方搜索 → 导入 → 审核匹配 → 发布 → 用户播放 → 进度保存。
- 真实 TMDB 调用：没有令牌与商业授权，**未做**真实端到端验证；全部为契约 Mock。

## 8. 待运营方决定

1. 项目许可证：仓库为 GPL-3.0-only，任务说明为商业闭源。若要闭源分发，需要权利人重新授权并核查已合并的 GPL 代码（映集前端等）。
2. TMDB 商业协议签署后再设置 `TMDB_COMMERCIAL_LICENSE_CONFIRMED=true`，并按协议条款核对缓存期限、图片使用与署名方式。
3. 夸克：取得官方开放平台书面授权与正式文档后再实现 `QuarkProvider`。
4. 影视作品播放版权：逐部确认后设置作品“播放权利”。

## 9. 交付状态（2026-10-17）

| 阶段             | 状态                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| 1 审计与接口设计 | 完成                                                                                                |
| 2 TMDB           | 代码完成，契约 Mock 测试通过；**真实调用 BLOCKED_BY_EXTERNAL_AUTHORIZATION**（无令牌、无商业协议）  |
| 3 后台媒体管理   | 完成（元数据、匹配审核、媒体提供方、文件播放检测、定时 / 断点续跑同步）                             |
| 4 夸克           | **BLOCKED_BY_EXTERNAL_AUTHORIZATION**：AUTHORIZATION_REQUIRED 状态与 OAuth 扩展点，无任何非官方调用 |
| 5 自动匹配       | 完成；高置信度自动关联，其余人工审核                                                                |
| 6 播放联调       | 完成；Demo 来源（Wikimedia WebM、Mux HLS）在浏览器中实际播放，播放检测对两者实测通过                |
| 7 质量检查       | 单元 / 契约 109、集成 20（本地 PGlite）、端到端 23（dev 服务器）通过；生产构建见提交前检查          |

未验证：真实 TMDB 调用；真实 S3 存储桶；真实 PostgreSQL（只用了本地 Prisma PGlite）；Docker Compose 部署；多实例部署下的同步并发。
