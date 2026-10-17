# 多账户云盘、全局 / 个人影视库与播放源

本文说明云盘账户（`MediaSource` 的 GLOBAL / PRIVATE 两种作用域）、二维码授权、同步目录、影视库合并、播放源选择与相关接口。开发过程记录见 [docs/internal/cloud-integration-plan.md](internal/cloud-integration-plan.md)。

## 概念

| 概念     | 说明                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 作品     | `Title` / `Season` / `Episode`。同一部电影只有一条记录，无论多少个网盘里有它                                                                                   |
| 播放源   | `MediaFile`：作品或剧集的一个文件，属于某个 `MediaSource`                                                                                                      |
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
- 用户：`/account/library` 与 `/api/v1/cloud/media*`。候选只来自**已发布**的站内作品；确认只能关联到已发布作品和**已存在**的剧集，用户操作不会创建作品、季或集。自动匹配对 PRIVATE 来源同样只用已发布作品，且不创建剧集。
- `CatalogResolver`：前台 `/library?lib=all|global|mine`。“全部影视”是去重后的作品卡片；“全局影视库”= 有共享 GLOBAL 文件的作品；“我的影视库”= 有当前用户 PRIVATE 文件的作品。详情页与播放页的“可播放”按当前用户计算。TMDB ID 相同不会合并任何文件权限。

## 播放源选择

`SourceResolver`（`src/server/cloud/source-resolver.ts`）：

1. 数据库查询只取：当前用户自己的 PRIVATE 来源 + `sharedPlayback = true` 的 GLOBAL 来源。别人的文件不会被取出。
2. 再判断是否可播放并给出原因：`FILE_MISSING`、`SOURCE_DISABLED`、`SOURCE_DISCONNECTED`、`AUTHORIZATION_REQUIRED`、`PROVIDER_UNSUPPORTED`、`FORMAT_UNSUPPORTED`。
3. 排序：可播放优先 → 用户上次手动选择 → 自己的来源优先于全局 → 浏览器兼容（mp4 / webm / HLS 在 mkv / mov 之前）→ 识别清晰度 → 来源优先级 → 文件优先级。

播放：`POST /api/v1/playback/sessions`（等同 `POST /api/playback`）可带 `fileId`（所选来源）与 `previousSessionId`（切换来源时被替换的会话）。`fileId` 不在该用户可用列表里（别人的、不存在的、未共享的）一律返回 `SOURCE_FORBIDDEN`；已选但当前不可用返回 `SOURCE_UNAVAILABLE`。通过后创建 `PlaybackSession`，令牌里带用户 ID；`/api/stream/<token>` 取地址前再次验证来源归属。切换来源会撤销旧会话、记录 `previousSessionId`，并把选择保存为 `PlaybackSourcePreference`（只作排序提示）。观看进度按 `用户 + 作品 + 剧集` 保存，不绑定文件。

错误码：`MEDIA_NOT_FOUND`、`CONTENT_RIGHTS_RESTRICTED`、`SOURCE_FORBIDDEN`、`SOURCE_UNAVAILABLE`、`PROVIDER_UNSUPPORTED`、`PLAYBACK_UNSUPPORTED`、`PROVIDER_UNAVAILABLE`，以及沿用的 `AUTHORIZATION_REQUIRED`（= AUTH_REQUIRED）、`PLAYBACK_URL_EXPIRED`（= PLAYBACK_EXPIRED）。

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
| `GET /api/v1/titles/<id>/sources`, `GET /api/v1/episodes/<id>/sources`               | 当前用户可用的播放源（不含来源 ID 与提供方 ID）               |
| `POST /api/v1/playback/sessions`                                                     | 创建播放会话（可带 `fileId`、`previousSessionId`）            |

没有创建连接的 `POST /api/v1/cloud/connections`：连接只能通过完成授权产生，不存在接受凭证的接口。

## 页面

- `/account/cloud`：我的云盘（添加账户、会员状态、选择目录、同步、自动同步、断开）。
- `/account/library`：我的影视库（待审核文件、候选作品、重新搜索、取消关联）。
- `/admin/cloud`：全局云盘账户（同上，另有“允许共享播放”“来源优先级”），以及用户个人账户的诊断表（只有编号、提供方、状态、文件数、最近任务）。
- `/library?lib=…`：全部 / 全局 / 我的影视库。
- 播放页：播放源选择（来源名、清晰度、格式、不可用原因）。

这些页面使用控制台的 Tailwind + shadcn/ui 根布局（`app/(console)`），前台 `app/(site)` 保持无 Tailwind。

## 环境变量

| 变量              | 说明                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------- |
| `CLOUD_MOCK_AUTH` | `true` 时在**非生产环境**启用“测试模拟云盘”授权。生产环境即使设置也不会启用。默认关闭 |

## 未验证 / 未实现

- 没有对真实夸克做过任何连通性测试（BLOCKED_BY_EXTERNAL_AUTHORIZATION）；所有扫码、同步、播放测试使用的是 Mock 与公开授权的样例影片。
- 用户私有作品（仅自己可见的 `Title`）未实现：私人文件只能关联到已发布作品。
- S3 的目录浏览（`listFolders`）、来源健康的定时探测、提供方增量变更同步未实现。
- 端到端（Playwright）用例没有覆盖扫码流程：生产构建里模拟授权被硬性禁用，该流程用开发服务器与集成测试验证。
