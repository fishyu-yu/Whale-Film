# 多账户云盘、全局 / 个人影视库与播放源

本文说明云盘账户（`MediaSource` 的 GLOBAL / PRIVATE 两种作用域）、二维码授权、同步目录、影视库合并、播放源选择与相关接口。开发过程记录见 [docs/internal/cloud-integration-plan.md](internal/cloud-integration-plan.md)。

## 概念

| 概念     | 说明                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 作品     | `Title` / `Season` / `Episode`。同一部电影只有一条记录，无论多少个网盘里有它                                                                                   |
| 播放源   | `MediaFile`：作品或剧集的一个文件，属于某个 `MediaSource`                                                                                                      |
| 私人作品 | `Title`（`status = PRIVATE`、`ownerUserId` 为所有者）。用户从自己的文件创建、只有本人可见，见下文“私人作品”                                                    |
| GLOBAL   | 管理员连接的账户。只有 `sharedPlayback = true` 时才向全站用户提供播放（需要运营方确认服务商允许共享与商业分发）。管理员自己的会员权益不会自动给其他用户        |
| PRIVATE  | 用户自己的账户，`ownerUserId` 来自服务端会话。只有本人能列出、同步、播放；管理员也不能，只能看到状态与任务结果。不能被提升为 GLOBAL，也不能共享                |
| 会员权益 | `CloudEntitlement`：套餐、容量、**官方允许**的最高清晰度。与文件的识别清晰度、浏览器能否解码是三个独立的信息。服务商没有官方接口时显示“无法验证”，不做任何推测 |

## 账户连接（二维码授权）

```
点击“添加云盘账户” → POST /api/v1/cloud/auth/start（创建授权会话，归属当前用户）
→ 弹窗显示二维码 → 轮询 GET /api/v1/cloud/auth/<id>/status
→ 用户在手机上扫码并在服务商官方界面确认 → 服务端换取并加密保存凭证、创建连接
→ 弹窗自动关闭，账户列表刷新 → 选择同步目录
```

`QrAuthDialog` 的状态：`IDLE`（选择云盘）、`GENERATING`、`WAITING`、`SCANNED`、`CONFIRMING`、`SUCCESS`、`EXPIRED`、`CANCELLED`、`FAILED`、`UNSUPPORTED`。除前端过渡状态外都来自服务端会话。

| 授权提供方 | 状态                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quark`    | **BLOCKED_BY_EXTERNAL_AUTHORIZATION**。没有适用于第三方的官方扫码 / OAuth 文档与商业条款：不生成二维码，不创建连接，界面如实显示不可用                         |
| `mock`     | 仅 `CLOUD_MOCK_AUTH=true` 且非生产环境。二维码内容与弹窗均标注“测试模拟”，弹窗提供“模拟手机扫码 / 模拟确认授权”按钮；连接到 `mock-cloud`（公开授权的样例影片） |

安全属性：会话只属于创建者（他人的 id 等同于不存在）；有效期 2 分钟，每次读取都检查；完成用带条件的原子更新，只会发生一次，重放或并发轮询不会产生第二个连接；同一用户同一提供方只保留一个有效二维码；连接的所有者取自会话而不是请求参数；GLOBAL 只允许管理员，且新建的 GLOBAL 连接默认 `sharedPlayback = false`。

没有任何接口接受 Cookie、令牌或密码。凭证只以 AES-256-GCM 加密保存在 `MediaSource.secrets`，不出现在 API 响应、日志（pino 脱敏）或管理员页面。断开连接时：撤销该来源所有 ACTIVE 的播放会话、（提供方支持时）撤销凭证、删除连接及其凭证、同步目录和文件索引；作品、收藏、观看进度保留。

## 同步目录与索引

- 文件夹选择器（`FolderPicker`）管理员与用户共用；每个请求先验证连接归属，再用该连接自己的凭证访问提供方。提供方需要实现可选的 `listFolders`（`capabilities.folders`）。
- 同步目录（`CloudSyncRoot`）：多个、递归开关、排除（目录名或路径前缀）、启用开关、根目录。目录路径拒绝 `..`、反斜杠与控制字符，保存前由提供方确认目录存在。
- 同步由 `POST /api/v1/cloud/connections/<id>/sync` 排队，在响应之后由 `after()` 执行，不在页面请求里扫描；同一连接同时只允许一个排队 / 运行中的任务。任务逐页提交，游标形如 `<目录序号>|<提供方游标>`，失败后可“从断点继续”；排队中的任务可取消。
- 幂等：文件以 `(sourceId, fileKey)` 唯一；重复扫描不产生重复记录；不同连接的相同远端 ID 是不同的行，互不覆盖。完整扫描后未出现的文件标为不可用，作品与关联保留。
- 每次同步都会重新列出所选目录（按文件元数据 upsert）；没有实现提供方的增量变更接口。
- 文件名识别沿用 `media-parse.ts`（`@ctrl/video-filename-parser` + 中文规则）；识别清晰度保存在 `MediaFile.resolutionHeight`，只表示文件名里的标注，不代表能否播放。

## 匹配与影视库

- 管理员：沿用 `/admin/matching`（TMDB / 开放电影元数据候选、导入、确认），现在只处理 GLOBAL 来源的文件。
- 用户：`/account/library` 与 `/api/v1/cloud/media*`。候选来自**已发布**的站内作品和**用户自己的私人作品**；关联到已发布作品时只能用**已存在**的剧集，用户操作不会创建、修改已发布的作品、季或集。自动匹配对 PRIVATE 来源使用已发布作品加该用户自己的私人作品，不创建作品；对已发布作品也不创建剧集。

## 私人作品（仅自己可见的作品）

站内没有的影片，用户可以匹配到元数据库（TMDB / 开放电影元数据）并创建**只有自己能看到**的作品。入口：`/account/library` 待审核文件的“站内没有这部作品？”。

```
POST   /api/v1/cloud/media/metadata-search  { fileId, query?, year?, provider? }   元数据候选，标注“站内已有”
POST   /api/v1/cloud/media/private-match    { fileIds, provider?, ref } | { fileIds, fromFileName: true }
GET    /api/v1/cloud/private-titles         自己的私人作品
DELETE /api/v1/cloud/private-titles/<id>    删除（文件回到待审核；收藏与观看进度随作品删除）
```

- **站内已有则不重复创建**：所选元数据若已对应一部已发布作品（同一提供方引用或 TMDB ID），文件直接关联到那部已发布作品。否则创建（或复用同一用户用同一记录创建过的）私人作品；电视剧同时建立季与集，之后按文件名里的季 / 集号映射。
- **数据模型**：`Title.status = PRIVATE`（新增枚举值）与 `ownerUserId` 必须同时成立（数据库 CHECK 约束）；`ownerRef`（如 `tmdb:movie:157336`）记录所选元数据，唯一键 `(ownerUserId, ownerRef)`。私人作品**不写** `metadataProvider` / `metadataRef` / `tmdbId` / `externalId`，所以不会与已发布作品的唯一键冲突，也不会被后台元数据同步处理；`slug` 带随机后缀，不会通过 `-2` 之类的后缀泄露站内 slug。`ownerUserId` 随用户删除级联删除。
- **不使用第三方海报**：只保存文字资料，不导入 TMDB 等提供方的图片（图片使用权是运营方的决定，见 `integration-plan.md`）；卡片使用站内生成的占位海报。
- **可见性（失败即关闭）**：私人作品的状态不是 PUBLISHED，所以任何只查 `PUBLISHED` 的查询天然看不到它。需要给登录用户展示自己作品的查询统一使用 `visibleTitleWhere(viewerId)`（`src/server/title-access.ts`）：已发布作品 + 该用户自己的、且仍有自己文件的私人作品。已接入：`listTitles`（含 `lib=all|mine`）、`getTitleBySlug`、`getFacets`、`listShelf`、`getRelated`、`countPublished`、历史、收藏、观看进度与收藏接口、播放源解析与播放授权、占位海报（`private, no-store`）。`getSpotlight`、`getCatalogJson`（`/api/v1/catalog`）、致谢页只返回已发布作品。没有文件的私人作品不在片库里出现，只在 `/account/library` 的“私人作品”里管理。
- **管理员看不到、动不了**：后台作品列表、元数据页面、文件映射选项、重复检查、批量元数据同步都带 `ownerUserId: null`；按编号操作作品 / 季 / 集的管理动作先过 `assertPublicTitle` / `assertPublicSeason` / `assertPublicEpisode`（私人作品视为不存在）；管理员匹配只用站内目录，GLOBAL 文件不会自动或手动关联到私人作品。个人账户诊断表不含作品信息。
- **别人的私人作品**：搜索、关联、播放、取消关联、删除都当作“不存在”。
- `CatalogResolver`：前台 `/library?lib=all|global|mine`。“全部影视”是去重后的作品卡片；“全局影视库”= 有共享 GLOBAL 文件的作品；“我的影视库”= 有当前用户 PRIVATE 文件的作品。详情页与播放页的“可播放”按当前用户计算。TMDB ID 相同不会合并任何文件权限。

## 播放源选择

`SourceResolver`（`src/server/cloud/source-resolver.ts`）：

1. 数据库查询只取：当前用户自己的 PRIVATE 来源 + `sharedPlayback = true` 的 GLOBAL 来源。别人的文件不会被取出。
2. 再判断是否可播放并给出原因：`FILE_MISSING`、`SOURCE_DISABLED`、`SOURCE_DISCONNECTED`、`AUTHORIZATION_REQUIRED`、`PROVIDER_UNSUPPORTED`、`FORMAT_UNSUPPORTED`。
3. 排序：可播放优先 → 健康检测未判定为“不可用”（DOWN）→ 用户上次手动选择 → 自己的来源优先于全局 → 浏览器兼容（mp4 / webm / HLS 在 mkv / mov 之前）→ 识别清晰度 → 来源优先级 → 文件优先级。

播放：`POST /api/v1/playback/sessions`（等同 `POST /api/playback`）可带 `fileId`（所选来源）与 `previousSessionId`（切换来源时被替换的会话）。`fileId` 不在该用户可用列表里（别人的、不存在的、未共享的）一律返回 `SOURCE_FORBIDDEN`；已选但当前不可用返回 `SOURCE_UNAVAILABLE`。通过后创建 `PlaybackSession`，令牌里带用户 ID；`/api/stream/<token>` 取地址前再次验证来源归属。切换来源会撤销旧会话、记录 `previousSessionId`，并把选择保存为 `PlaybackSourcePreference`（只作排序提示）。观看进度按 `用户 + 作品 + 剧集` 保存，不绑定文件。

错误码：`MEDIA_NOT_FOUND`、`CONTENT_RIGHTS_RESTRICTED`、`SOURCE_FORBIDDEN`、`SOURCE_UNAVAILABLE`、`PROVIDER_UNSUPPORTED`、`PLAYBACK_UNSUPPORTED`、`PROVIDER_UNAVAILABLE`，以及沿用的 `AUTHORIZATION_REQUIRED`（= AUTH_REQUIRED）、`PLAYBACK_URL_EXPIRED`（= PLAYBACK_EXPIRED）。

## 来源健康检测

定时探测每个来源，结果显示在播放页的来源菜单、`/account/cloud`、`/admin/cloud`（全局账户卡片与个人账户诊断表）和 `/admin/sources`。

| 状态       | 含义                                                                                |
| ---------- | ----------------------------------------------------------------------------------- |
| `UNKNOWN`  | 还没检测过，或提供方无法检测（不支持播放 / 等待官方授权，如夸克）                   |
| `HEALTHY`  | 连接验证通过，并且一个样本文件通过播放检测（无文件可采样时只看连接）                |
| `DEGRADED` | 连接验证失败 1 次，或样本文件检测未通过（状态码、Range、Content-Type、HLS CORS 等） |
| `DOWN`     | 连续 2 次连接验证失败，或提供方要求重新授权                                         |

- **检测内容**：`validateConnection()`（用来源自己的凭证）+ 对一个样本文件调用 `getPlaybackSource`，再用 `playback-probe.ts` 检测（最多下载 2 字节与 HLS 播放列表）。样本是最久没检测过的在库文件；结果同时写入该文件的 `probe` / `probedAt`，与后台“检测播放”一致。
- **存储**：`MediaSource.health / healthCheckedAt / healthFailures / healthMessage / healthDetail`。详情只含各项是否通过、耗时、问题描述，**不含播放地址或签名**。
- **调度**：复用 `POST /api/cron/sync`（Bearer `CRON_SECRET`）：同步任务之后在 `after()` 中检测“超过 `HEALTH_CHECK_INTERVAL_MIN`（默认 30）分钟没检测过”的来源，每次最多 `HEALTH_CHECK_BATCH`（默认 20）个，最久未检测的优先。已停用、已断开、不支持、等待授权的来源与不能播放的提供方被跳过。一个来源失败不影响同批其他来源。
- **手动检测**：`POST /api/v1/cloud/connections/<id>/health`（本人；GLOBAL 为管理员），30 秒内重复调用返回已存结果；账户卡片上的“立即检测”。
- **仅作提示**：探测从服务器 IP 发出，签名地址在浏览器里的表现可能不同，所以 `DOWN` 只会让来源在列表里排到后面并标注“最近检测不可用，可能无法播放”，**不会**让来源不可播放。播放页只显示级别和检测时间；错误详情只给本人（或管理员看 GLOBAL）。管理员看用户个人账户时只有级别和时间，没有消息（消息可能包含文件名）。

## 接口

全部在服务端用会话鉴权，请求体不含用户 ID；写操作校验 `Origin`；响应 `Cache-Control: no-store`。

| 方法与路径                                                                           | 说明                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `GET /api/v1/cloud/providers`                                                        | 可连接的云盘及其真实可用状态                                  |
| `GET /api/v1/cloud/connections?scope=private\|global`                                | 自己的连接；`global` 仅管理员                                 |
| `GET / PATCH / DELETE /api/v1/cloud/connections/<id>`                                | 查看、改名 / 启用 / 自动同步（GLOBAL 另有共享与优先级）、断开 |
| `GET /api/v1/cloud/connections/<id>/status`                                          | 已存状态 + 最近任务（不访问提供方）                           |
| `GET / POST /api/v1/cloud/connections/<id>/entitlements`                             | 读取 / 向提供方官方接口刷新会员权益                           |
| `GET /api/v1/cloud/connections/<id>/folders?parent=&q=`                              | 浏览目录                                                      |
| `GET / POST /api/v1/cloud/connections/<id>/sync-roots`                               | 同步目录                                                      |
| `PATCH / DELETE /api/v1/cloud/connections/<id>/sync-roots/<rootId>`                  | 修改 / 删除同步目录                                           |
| `POST /api/v1/cloud/connections/<id>/sync`                                           | 排队同步                                                      |
| `GET / POST /api/v1/cloud/sync-jobs/<id>`                                            | 任务状态；`{action: "resume" \| "cancel"}`                    |
| `POST /api/v1/cloud/auth/start`, `GET …/auth/<id>/status`, `POST …/auth/<id>/cancel` | 二维码授权                                                    |
| `POST /api/v1/cloud/auth/<id>/mock`                                                  | 仅开发环境：模拟手机扫码 / 确认；其他环境 404                 |
| `GET /api/v1/cloud/media`, `GET …/media/<id>`                                        | 自己的文件与匹配状态                                          |
| `POST /api/v1/cloud/media/match`, `…/confirm`, `…/unmatch`                           | 候选作品、确认关联、取消关联 / 忽略                           |
| `POST …/media/metadata-search`, `POST …/media/private-match`                         | 私人作品：元数据搜索、创建并关联（见上文）                    |
| `GET /api/v1/cloud/private-titles`, `DELETE …/private-titles/<id>`                   | 自己的私人作品                                                |
| `POST /api/v1/cloud/connections/<id>/health`                                         | 立即做一次来源健康检测                                        |
| `GET /api/v1/titles/<id>/sources`, `GET /api/v1/episodes/<id>/sources`               | 当前用户可用的播放源（不含来源 ID 与提供方 ID）               |
| `POST /api/v1/playback/sessions`                                                     | 创建播放会话（可带 `fileId`、`previousSessionId`）            |

没有创建连接的 `POST /api/v1/cloud/connections`：连接只能通过完成授权产生，不存在接受凭证的接口。

## 页面

- `/account/cloud`：我的云盘（添加账户、会员状态、选择目录、同步、自动同步、断开）。
- `/account/library`：我的影视库（待审核文件、候选作品、重新搜索、站内没有时创建私人作品、取消关联、私人作品管理）。
- `/admin/cloud`：全局云盘账户（同上，另有“允许共享播放”“来源优先级”），以及用户个人账户的诊断表（只有编号、提供方、状态、文件数、最近任务）。
- `/library?lib=…`：全部 / 全局 / 我的影视库。
- 播放页：播放源选择（来源名、清晰度、格式、不可用原因）。

这些页面使用控制台的 Tailwind + shadcn/ui 根布局（`app/(console)`），前台 `app/(site)` 保持无 Tailwind。

## 环境变量

| 变量                        | 说明                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `CLOUD_MOCK_AUTH`           | `true` 时在**非生产环境**启用“测试模拟云盘”授权。生产环境即使设置也不会启用。默认关闭 |
| `HEALTH_CHECK_INTERVAL_MIN` | 来源健康检测的最短间隔（分钟），默认 30；实际频率还取决于调用 `/api/cron/sync` 的频率 |
| `HEALTH_CHECK_BATCH`        | 每次定时调用最多检测的来源数，默认 20                                                 |

## 未验证 / 未实现

- 没有对真实夸克做过任何连通性测试（BLOCKED_BY_EXTERNAL_AUTHORIZATION）；所有扫码、同步、播放测试使用的是 Mock 与公开授权的样例影片。
- 私人作品不导入提供方海报；没有元数据自动刷新（`syncTitle` 只处理管理员的作品）；没有“提交给管理员收录”的流程。断开云盘后私人作品因没有文件而不再出现在片库，需要时在 `/account/library` 删除。
- 来源健康：只有最近一次结果，没有历史；探测从服务器 IP 发出，与浏览器里的实际表现可能不同；夸克等没有官方播放接口的提供方保持“未检测”。
- S3 `listFolders`（`Delimiter` 分页列举公共前缀）只用模拟客户端做过单元测试，没有对真实的 S3 / R2 / B2 做过连通性测试。“是否有子目录”只看每个目录的前 100 项，可能误报有子目录（不会漏报）。
- 提供方增量变更同步未实现。
- 页面（私人作品创建流程、健康标签）只通过类型检查、构建和接口 / 集成测试验证，没有在浏览器里手动走过，也没有端到端用例。
- 端到端（Playwright）用例没有覆盖扫码流程：生产构建里模拟授权被硬性禁用，该流程用开发服务器与集成测试验证。
