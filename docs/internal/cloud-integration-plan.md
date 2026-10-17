# 多账户云盘媒体系统开发方案（内部）

日期：2026-10-18　分支：`claude/whale-film-cloud-media-9d5961`（任务要求的 `feat/cloud-media-platform` 作为同一提交的别名分支）

承接 `docs/internal/integration-plan.md`（TMDB 与夸克边界）。本文档记录本次“多账户云盘 + 全局/私人影视库 + 智能播放源”的方案与实现状态。

## 1. 审计结论（Phase 1）

| 项目               | 现状                                                                                                                                    | 本次做法                                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 技术栈             | Next.js 16.4.2（Cache Components）、React 19.3、Prisma 7.10 + PostgreSQL、Better Auth 1.7、Video.js 10、Vitest                          | 不变                                                                             |
| 认证 / 管理员      | Better Auth；`requireUser` / `requireAdmin`；管理员 = `role` 含 `admin`                                                                 | 复用；新增 API 的 `apiUser()` 辅助                                               |
| TMDB               | 已有 `MetadataProvider`（tmdb / open-movies）、候选评分、导入；商业授权开关 `TMDB_COMMERCIAL_LICENSE_CONFIRMED`                         | 复用，不重做                                                                     |
| 影视库             | `Title → Season → Episode`；`MediaFile` 以 `titleId` / `episodeId` 映射                                                                 | 复用：文件只是“播放来源”，作品与来源已经分离                                     |
| 媒体 Provider      | `MediaProvider` 契约、`MediaSource`（凭证 AES-256-GCM 加密）、`SyncJob`（分页、游标断点续跑、退避重试、幂等 upsert）                    | 复用并扩展，不另建一套                                                           |
| 播放               | `/api/playback` → `PlaybackSession` + HMAC 令牌 → `/api/stream/<token>` 302；Video.js；进度按 `userId + titleId + mediaKey`，不绑定文件 | 复用；选择逻辑改为按用户过滤                                                     |
| 文件名解析         | `@ctrl/video-filename-parser`（MIT）+ 中文规则 + 置信度                                                                                 | 复用                                                                             |
| 管理后台 / 用户 UI | `(console)` 布局（Tailwind + shadcn/ui）、`(site)` 布局（映集样式，无 Tailwind）。**没有**个人中心页面                                  | 云盘 UI 放在 `(console)`：后台 `/admin/cloud`，个人 `/account/cloud`             |
| 现有 `quark`       | 扩展点，所有方法 `AUTHORIZATION_REQUIRED`                                                                                               | 保持，扫码授权对应 `QuarkAuthProvider` 同样 UNSUPPORTED                          |
| Git                | 工作区干净                                                                                                                              | 在 `claude/whale-film-cloud-media-9d5961` 上开发，不推送                         |
| 许可证             | 仓库原为 **GPL-3.0-only**，与“商业闭源”的目标冲突；所有者已确认拥有版权并改为闭源专有（见 §9）                                          | 已改为专有许可；仅使用宽松许可证依赖；仅新增 `qrcode.react`（ISC）用于渲染二维码 |

## 2. 与任务书实体的对应关系

任务书建议新增 `CloudConnection`、`CloudMediaFile`、`MediaMatch`、`EpisodeMedia`、`PlaybackGrant`。仓库已有功能相同的模型，重建会造成两套同步 / 匹配 / 播放代码，因此**扩展而不是并行**：

| 任务书实体                    | 实现                                                                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CloudConnection`             | `MediaSource` + `scope`（GLOBAL / PRIVATE）、`ownerUserId`、`providerAccountId`、`credentialVersion`、`credentialExpiresAt`、`sharedPlayback`、`priority` |
| `CloudAuthSession`            | 新模型（二维码授权会话）                                                                                                                                  |
| `CloudSyncRoot`               | 新模型（同步目录，含递归与排除规则）                                                                                                                      |
| `CloudMediaFile`              | `MediaFile`（`@@unique([sourceId, fileKey])`；新增 `resolutionHeight`）                                                                                   |
| `CloudSyncJob`                | `SyncJob`（扩展为按同步目录遍历，游标仍可续跑）                                                                                                           |
| `CloudEntitlement`            | 新模型（会员 / 容量 / 官方允许的画质，状态 VERIFIED / UNVERIFIED / UNSUPPORTED）                                                                          |
| `MediaMatch` / `EpisodeMedia` | `MediaFile.titleId / episodeId / matchStatus / matchScore / matchCandidates`                                                                              |
| `PlaybackGrant`               | `PlaybackSession`（增加 `previousSessionId` 记录来源切换）                                                                                                |
| `PlaybackSourcePreference`    | 新模型，`(userId, titleId)` 唯一                                                                                                                          |

迁移默认值保证存量数据不变：已有 `MediaSource` 一律 `scope = GLOBAL`、`sharedPlayback = true`（与今天的行为一致）。

## 3. 隔离模型（安全核心）

1. **查询层过滤**：所有读取文件 / 来源的路径都带 `OR[ scope=GLOBAL, scope=PRIVATE ∧ ownerUserId=当前用户 ]`；过滤在数据库查询里完成，而不是取回后再删除。纯函数 `src/server/cloud/access.ts` 给出统一的 where 片段与判断。
2. **PRIVATE 只由 QR 授权流程创建**，`ownerUserId` 取自服务端会话，永不读取请求体；普通用户无法创建 GLOBAL，也无法把 PRIVATE 改成 GLOBAL（没有任何提升接口，管理员亦不能“接管”用户账户的凭证）。
3. **GLOBAL 播放需要 `sharedPlayback = true`**：管理员自己的网盘权益不等于对全站用户的分发权；通过扫码新建的 GLOBAL 连接默认 `sharedPlayback = false`，由管理员确认已获授权后才打开。存量来源保持原行为。
4. **后台默认只看 GLOBAL**：管理员的文件索引、匹配审核、来源列表只包含 GLOBAL；对 PRIVATE 来源只提供任务状态与诊断（名称、状态、文件数），不含文件名、路径、凭证。
5. **播放**：令牌里的用户必须是 PRIVATE 来源的所有者；断开连接 → 来源 DISCONNECTED、凭证清空、所有 ACTIVE 的 `PlaybackSession` 置 REVOKED；`/api/stream` 在换取地址前再次校验。
6. **凭证**：只存 `MediaSource.secrets`（AES-256-GCM）；API 响应使用显式白名单 DTO，不返回 `secrets` / `config`；日志只记录 id。
7. **二维码会话**：随机 256 位令牌，库里只存 SHA-256；会话归属创建者，状态查询 / 取消 / 完成都校验 `userId`；到期即失效；完成使用带状态条件的原子更新，一次性，不可重放。
8. **SSRF**：用户不能提交任何 URL 或 endpoint；PRIVATE 连接的 Provider 由服务端授权流程决定。

## 4. 授权与 Provider 状态

| 能力                | 状态                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `QuarkAuthProvider` | **UNSUPPORTED / BLOCKED_BY_EXTERNAL_AUTHORIZATION**：没有适用的官方二维码 / OAuth 文档与商业条款，不调用任何私有接口       |
| `MockAuthProvider`  | 仅在 `CLOUD_MOCK_AUTH=true` 且非生产环境可用；二维码内容是明确标注“测试模拟”的占位串；连接到内置开放授权样例（`demo`）来源 |
| 真实夸克连通性测试  | **未做**（没有授权）。Mock 测试不代表夸克可用                                                                              |
| 会员权益            | `EntitlementService`：Provider 未实现官方查询 → `UNSUPPORTED`，界面显示“无法验证”；不根据速度 / 文件大小推测               |

## 5. 模块

```
src/server/cloud/
  access.ts           作用域规则（纯函数）
  auth-provider.ts    CloudAuthProvider 接口、Mock / Quark 实现、注册表
  auth-session.ts     二维码授权状态机与会话服务（Prisma 注入）
  connections.ts      连接生命周期：创建 / 断开 / 列表 DTO
  entitlements.ts     EntitlementService
  folders.ts          文件夹浏览 + 同步目录
  source-resolver.ts  SourceResolver：用户可用来源 / 排序 / 原因
  catalog-resolver.ts 全部 / 全局 / 我的 影视库的 where 与去重
src/app/api/v1/cloud/...  REST 接口（所有接口服务端鉴权）
src/components/cloud/qr-auth-dialog.tsx  可复用二维码弹窗（10 个状态）
```

## 6. 同步

沿用 `sync-core.ts`（分页、游标、退避、幂等）。扩展：来源配置了 `CloudSyncRoot` 时，按目录依次列举（每个目录的 `recursive`、排除规则），游标编码为 `<目录序号>|<provider 游标>`；未配置目录时行为不变。执行位置不变（`after()` / Cron，不在页面请求里扫描）。同一来源已有排队 / 运行任务时拒绝新任务。

## 7. 范围外 / 后续

- ~~用户私有作品~~、~~S3 目录浏览~~、~~来源健康定时探测~~：已在第二轮实现，见 §11。
- 真实夸克授权（见 §4）。

## 8. 实现状态

随提交更新，见文末“实现记录”。

## 9. 待运营方决定

- **许可证（已解决，2026-10-18）**：所有者确认拥有全部版权、其余部件已获授权，决定完全闭源商业运营。已更换 `LICENSE`（专有，版权所有）、`package.json`（`UNLICENSED`）、AGENTS.md / CONTRIBUTING.md 的依赖规则与相关文档。此前以 GPL-3.0 发布并已被他人取得的版本不受影响。若曾有外部贡献者，需要自行确认其授权；本仓库提交记录里有 3 个作者标识（fishyu-yu 及其变体、Sites）。
- TMDB 商业授权、夸克开放平台授权：见 `integration-plan.md`。

## 10. 实现记录

按任务书阶段对照（✅ 已实现并验证；◐ 部分；⛔ 被外部授权阻塞；— 未做）。

| 阶段 | 内容                             | 状态                                                                                     | 验证                                                                                                                                                                                     |
| ---- | -------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 审计                             | ✅                                                                                       | 本文 §1                                                                                                                                                                                  |
| 2    | 连接模型与 GLOBAL / PRIVATE 隔离 | ✅                                                                                       | 迁移在本地 Postgres 执行；`cloud-isolation.test.ts`（26 个）                                                                                                                             |
| 3    | 二维码授权状态机与 UI            | ✅（Mock）；⛔（夸克）                                                                   | `cloud-auth-sync.test.ts`；开发服务器中手动走通 Mock 全流程，确认 WAITING、SCANNED、SUCCESS 与夸克的 UNSUPPORTED 状态（EXPIRED、CANCELLED、FAILED 仅由集成测试覆盖，未在界面中手动查看） |
| 4    | 个人与管理员账户页面             | ✅                                                                                       | 开发服务器手动验证；生产构建通过                                                                                                                                                         |
| 5    | 文件夹选择与同步                 | ✅（Demo / Mock 提供方）；◐（S3 目录浏览、提供方增量接口未做）                           | 集成测试：选择目录、排除、幂等、断点续跑、跨连接不覆盖                                                                                                                                   |
| 6    | 文件名解析与匹配                 | ◐ 复用既有解析与候选评分；用户侧只能关联到已发布作品；管理员侧 TMDB 流程沿用既有实现     | 既有测试 + 用户侧集成测试                                                                                                                                                                |
| 7    | 影视库去重                       | ✅                                                                                       | `/library?lib=…`，开发服务器中 7 个文件显示为 6 张卡片                                                                                                                                   |
| 8    | SourceResolver 与来源切换        | ✅                                                                                       | 集成测试 + 开发服务器中切换来源，库里确认旧会话 REVOKED、新会话带 `previousSessionId`、偏好已保存                                                                                        |
| 9    | 会员状态与来源健康               | ◐ 会员状态展示（均为“无法验证”，没有真实 Provider 提供官方接口）；来源健康定时探测见 §11 | 集成测试                                                                                                                                                                                 |
| 10   | 测试、审计、文档                 | ✅                                                                                       | 见下                                                                                                                                                                                     |

### 安全测试对照（任务书 §14）

1. 用户 A 访问用户 B 的连接 → `loadManageable` NOT_FOUND（含管理员）。
2. A 扫描 B 的网盘 → 目录、同步根、同步任务全部先校验连接归属。
3. 通过文件 ID 取 B 的文件 → `getOwnMedia`、`confirmOwnMatch`、`selectPlayback` 均不可取。
4. PRIVATE 升级为 GLOBAL → 没有接口；`updateConnection` 对 PRIVATE 拒绝共享与优先级；数据库 CHECK 约束拒绝 scope / owner 不一致。
5. 修改参数冒用管理员 → 所有者与角色取自会话；`strict` 的请求体校验拒绝多余字段。
6. 凭证进日志 → pino 脱敏路径测试。
7. 凭证进 API 响应 → 视图白名单；测试断言响应不含密文与明文。
8. 断开后播放授权失效 → ACTIVE 会话置 REVOKED，流接口再次校验。
9. 二维码绑定错误用户 → 他人读取、取消、完成都是 NOT_FOUND。
10. 播放源先过滤 → 过滤在数据库查询里完成。
11. 影视库合并泄露 → `libraryWhere` / `resolveSources` 测试。
12. 同步跨连接覆盖 → `(sourceId, fileKey)` 唯一，测试两连接相同远端 ID。
    IDOR / 越权 / 凭证泄露 / 会话重放（一次性、过期、并发）均有测试；SSRF：没有任何接受 URL 或 endpoint 的用户输入，测试在浏览与同步期间 `fetch` 从未被调用。

### 已知限制

- 没有对真实夸克做任何连通性测试；真实授权后需要实现 `QuarkAuthProvider`、官方 Provider 与契约测试。
- 管理员无法预览自己尚未开启共享的 GLOBAL 来源（`sharedPlayback = false` 时对所有人不可见）；要试播请先打开共享。
- 播放页面里的来源列表在页面加载后才请求（`/api/v1/.../sources`），首屏无来源时菜单不显示。
- 已存在的 Playwright 用例未重跑；新页面没有端到端用例（生产构建禁用模拟授权）。
- 旧的 GLOBAL 来源行为不变（`sharedPlayback` 默认 true）。

## 11. 第二轮：私人作品、来源健康、S3 目录浏览

迁移 `20261018140000_private_titles_source_health`（只增不改）。用法与行为见 [docs/cloud-media.md](../cloud-media.md)，这里记录设计取舍。

### 私人作品

| 决定                                                                                                                       | 原因                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 新增 `PublishStatus.PRIVATE` + `Title.ownerUserId`，用 CHECK 约束绑定（`status::text = 'PRIVATE'` ⇔ 有所有者）             | **失败即关闭**：现有所有 `status: "PUBLISHED"` 的查询自动排除私人作品，漏改一处不会泄露。只用 `ownerUserId` 字段则漏改一处就泄露。CHECK 用 `::text` 比较，因为 `ALTER TYPE ADD VALUE` 的新值不能在同一事务里使用 |
| 不写 `metadataProvider` / `metadataRef` / `tmdbId` / `externalId`；所选记录存 `ownerRef`，唯一键 `(ownerUserId, ownerRef)` | 不与已发布作品的唯一键冲突（不同用户、管理员之后导入同一部都不会 P2002）；NULL 在唯一索引里互不相等，已发布作品不受影响；不需要部分索引（Prisma 无法表达）                                                       |
| 站内已有时关联到已发布作品，而不是新建                                                                                     | 避免同一部片出现两份；用户看到的还是站内的资料                                                                                                                                                                   |
| `visibleTitleWhere(viewerId)` 同时要求仍有自己的文件                                                                       | 断开云盘后孤立的私人作品不会出现在片库、历史、收藏里；删除由用户在 `/account/library` 决定                                                                                                                       |
| 管理员侧统一 `ownerUserId: null` 与 `assertPublic*` 守卫                                                                   | 已发布作品的管理动作都按编号操作，仅靠“列表里看不到”不够                                                                                                                                                         |
| 不导入第三方图片                                                                                                           | `AGENTS.md` 原则 4：图片版权由站点所有者确认，用户不能替运营方做这个决定                                                                                                                                         |
| slug 带随机后缀                                                                                                            | 避免通过 `-2` 后缀探测站内或其他用户的 slug                                                                                                                                                                      |

已知取舍：没有元数据自动刷新；两个用户可以各自拥有同一部片的私人作品（互不可见）；私人作品的 `featured` / `sortOrder` 无意义。

### 来源健康

| 决定                                                  | 原因                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------- |
| `MediaSource` 上存最近一次结果（`health*` 字段）      | 需求是当前状态；历史会增加存储与隐私面，需要时可加                     |
| 复用 `playback-probe.ts` 与 `POST /api/cron/sync`     | 不新增常驻服务；调度方式与同步一致，间隔由 `HEALTH_CHECK_INTERVAL_MIN` |
| `DOWN` 需要连续 2 次连接失败；样本失败只到 `DEGRADED` | 单次网络抖动不应把来源标红；样本文件可能只是该文件失效                 |
| 健康只提示与排序，不阻止播放                          | 探测来自服务器 IP，签名地址可能绑定客户端 IP                           |
| 对其他用户 / 管理员只暴露级别与时间                   | 错误消息可能包含 PRIVATE 文件名或路径                                  |

### S3 `listFolders`

`ListObjectsV2` + `Delimiter="/"`，取 `CommonPrefixes` 并跟随 `ContinuationToken`（上限 1000 个目录）；`id` 为完整前缀，`path` 为相对来源根目录的路径，与 `listFiles({ path })` 一致，因此 `addSyncRoot` 的“在父目录下确认目录存在”无需改动。`hasChildren` 对每个目录再做一次 100 项以内的 Delimiter 查询（并发 8），最多误报、不漏报。
