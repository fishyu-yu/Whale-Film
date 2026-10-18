# TVBox / 影视仓播放源兼容：架构与复用记录

> 内部文档。描述 Whale-Film 的 TVBox 兼容层是什么、复用了 FlyTV 的什么、安全边界在哪里、哪些已经测过、哪些**没有**做。文中“已验证”都指本仓库里真实运行过的自动化测试或手动端到端检查（见 §9）。

## 1. 结论（先看这里）

| 项目                                       | 状态                                                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 配置导入（JSON / XML / 粘贴 / 上传 / URL） | 已实现并有测试；多仓库索引（`urls`）只识别，不自动展开                                                   |
| Type 0（XML）、Type 1 / 4（JSON）站点      | 已实现，用**自建的受控模拟站点**测试通过；**未对任何真实第三方站点做过测试**                             |
| Type 3（Spider / JAR）                     | 只实现了到“隔离 Spider 宿主”的**网关与协议**（有模拟宿主测试）；**没有随仓库提供 Java 宿主**，默认不可用 |
| 自动发布（站点内容自动匹配并上架）         | 已实现，每个全局配置单独开启，默认关闭，单次数量上限；有集成测试；未对真实站点验证                       |
| 搜索 / 分类 / 详情 / 多线路选集            | 已实现（站点内、聚合搜索、增量、取消、去重、缓存、部分失败）                                             |
| 播放解析                                   | 直链 MP4、HLS、JSON 解析接口（`parses` type 1）；网页嗅探解析、网盘分享、磁力不支持，并明确提示          |
| TMDB 匹配、加入影视库                      | 已实现（人工确认，不自动关联）；真实 TMDB 调用依赖 TMDB 设置，本次未用真实 TMDB 令牌验证                 |
| 播放器 / 来源切换 / 观看进度               | 复用现有播放器；新增来源切换条与“换个来源”；库内作品沿用原进度记录                                       |
| 全局 / 私人配置                            | 已实现，所有权检查有集成测试                                                                             |

## 2. 现有架构里复用了什么

TVBox 不是另一个站点，而是接在现有链路上的又一种“来源”：

```
TVBox 配置 ─▶ TvboxSite ─▶ (搜索/详情) ─▶ TvboxResource ──匹配──▶ Title ──▶ TMDB 元数据
                                              │
                                              └─ 加入影视库 ─▶ MediaSource(provider="tvbox") + MediaFile
                                                                       │
                       selectPlayback（SourceResolver）◀───────────────┘
                       /api/playback ─▶ /api/stream/<token> ─▶ TVBoxProvider.getPlaybackSource ─▶ 受控中继
```

- **Provider 架构**：新增 `tvbox` Provider（`src/server/providers/tvbox.ts`），实现 `MediaProvider` 契约，`proxyPlayback: true`。一个 TVBox 站点对应一个 `MediaSource`，`MediaFile.fileKey = base64url([线路名, 播放ID, 位置])`，播放地址在**播放时**才解析，所以数据库里不会存放过期的直链。
- **SourceResolver**：沿用 `selectPlayback`。新增 `fileId`（用户指定来源）和 `sources[]`（该作品/剧集所有可用来源，当前来源排第一）。
- **TMDB**：沿用 `scoreCandidate` 与 `MetadataProvider`（`src/server/tvbox/match.ts`），候选包括影视库已有作品与元数据提供方（TMDB 优先，其后 TVmaze / Wikidata / OMDb）。只给出建议；管理员点击后才 `importTitle`（草稿）并关联。
- **播放器**：不改内核。`Player` 增加来源切换条、失败后的“换个来源”，以及 `tvbox` 模式（站点内直接播放、不写进度）。
- **夸克**：未改动。`QuarkProvider` 和它的中继行为保持原样；TVBox 返回的网盘分享链接一律拒绝（见 §6）。
- **中继（`/api/stream/[token]`）**：原先对 `proxyPlayback` 的 Provider 直接用 `fetch` 中继。现改为统一经过 SSRF 守卫（§5）并支持签名的上游请求头（Referer / User-Agent / Origin）。夸克的行为不变（仍不转发浏览器 Referer）。

## 3. FlyTV 分析

上游：<https://github.com/LanLanff/FlyTV>，分析的提交 `807a915880fb3f6131153743ae5081a65d1fd0a5`，MIT 许可证，Copyright (c) 2026 FlyTV。

FlyTV 是一个 Java 引擎 + Web 前端 + 一个 JAR 宿主进程（`host/Host.java`）。读过并参考的文件：

| FlyTV 文件（`engine/src/dev/flytv/engine/`）     | 学到的契约                                                                                                                                                                                   |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VodConfig.java`                                 | 配置字段：`sites[key,name,type,api,ext,jar,logo,searchable,quickSearch,hide]`、`parses`、`flags`、`doh`、`rules`、全局 `spider`；`depot` 嵌套（最多 3 层）；`ext` 为对象时序列化为字符串     |
| `SiteService.java`                               | HTTP 站点请求形态：首页 `?filter=true`；分类 `ac=videolist`（XML）/`detail`（JSON）+`t`+`pg`；搜索 `wd`、`quick=false`、`pg`；详情 `ac=…&ids=`；`ext` 作为 `extend` 参数；`$$$`/`#`/`$` 分隔 |
| `XmlResult.java`                                 | 苹果 CMS XML（`video`、`dl/dd[flag]`、`class/ty`）→ 统一的 JSON 风格                                                                                                                         |
| `Spiders.java`、`JarHost.java`、`host/Host.java` | Spider 以**独立 JVM 子进程**运行；`/load {siteKey,jar,api,ext}`、`/call {siteKey,method,...}`；方法 `homeContent/homeVideoContent/categoryContent/detailContent/searchContent/playerContent` |
| `SearchStream.java`                              | 每次搜索一个会话、后台并行、前端轮询增量                                                                                                                                                     |
| `PlayService.java`、`Api.java`、`web/index.html` | 播放流程与前后端接口形态（Whale-Film 使用自己的 API，没有照搬）                                                                                                                              |

### 实际复用情况（如实记录）

- **没有复制任何 FlyTV 源文件**，也没有把 FlyTV 的 Java 引擎嵌入主进程。
- 用 TypeScript **按其行为契约重新实现**了：配置字段解析、HTTP 站点请求形态、苹果 CMS XML 字段映射、`vod_play_from/vod_play_url` 拆分规则、Spider 宿主的 `/load` `/call` 调用契约。相关源码文件头部保留了对 FlyTV（MIT，提交 SHA）的出处注释。
- 与 FlyTV 的**有意差异**：XML 配置/站点响应拒绝 DOCTYPE/ENTITY；所有出站请求经 SSRF 守卫；`depot` 嵌套不跟随（未实现）；搜索使用有界并发而不是固定 16 线程池；网盘（`/proxy?do=pan`、夸克转存）相关逻辑**没有**移植。
- FlyTV 的 MIT 声明记录在 [docs/OPEN_SOURCE_ATTRIBUTION.md](../OPEN_SOURCE_ATTRIBUTION.md)。

## 4. 模块与职责

`src/server/tvbox/`（纯模块不引入 `server-only` 与 `@/lib/db`，可被测试与脚本使用）：

| 文件               | 职责                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `net-guard.ts`     | SSRF 守卫的出站 HTTP（§5）                                                                                 |
| `config.ts`        | 配置解析：JSON（含注释/尾逗号/`**base64` 包装）、XML；相对路径；未知字段保留；站点支持状态 `siteSupport()` |
| `play-parse.ts`    | `vod_play_from/url` → 线路与选集                                                                           |
| `site-client.ts`   | Type 0/1/4 适配器；按响应体（而不是 `type`）判断 XML/JSON；统一的 `SiteClient` 接口                        |
| `playback.ts`      | `TVBoxPlaybackResolver`：`analyzePlayUrl`、`resolvePlayback`、`probeMedia`、请求头清洗                     |
| `search.ts`        | 聚合搜索（有界并发、单站超时、取消、增量、去重）与 TTL 缓存                                                |
| `spider-client.ts` | Spider 宿主网关：并发上限、超时、断路器、重新加载                                                          |
| `match.ts`         | 与影视库 / TMDB 的匹配建议                                                                                 |
| `service-core.ts`  | 配置导入 / 刷新 / 回滚、权限、站点测试与健康日志、搜索服务、加入影视库（注入 Prisma 客户端）               |
| `service.ts`       | `server-only`：设置读写与当前用户                                                                          |

### 统一的内部类型

播放器、详情页、TMDB 模块**从不接触**原始 TVBox JSON/XML。对外只有 `VodItem`、`VodDetail`、`PlayLine`（`name`、`episodes[{index,name,url}]`）、`ResolvedPlayback`。线路/剧集是结构化数据，前端不解析 `$$$`/`#`/`$`。

`TvboxProvider` 的方法对应关系：`loadConfig → importConfig/refreshConfig`，`listSites → TvboxSite 查询`，`getHome/getCategories/getCategory/search/getDetail → SiteClient`，`getPlaySources → VodDetail.lines`，`resolvePlayback → resolvePlayback()`，`checkHealth → testSite()`。

## 5. 安全设计

对应最初的要求逐条说明（每条都有测试，见 §9）：

| 要求                     | 实现                                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URL 校验、内网地址、SSRF | 只允许 `http/https`，拒绝 URL 内的账号密码、`localhost`、`*.local`、`*.internal`、IP 字面量内网地址（含 IPv4 映射的 IPv6）                                                            |
| DNS 重绑定               | 自定义 `lookup`：解析出的**每个**地址都检查，并且**连接用的就是检查过的地址**（不是先检查再让系统重新解析）                                                                           |
| 重定向                   | 手动跟随，最多 3 次，每一跳重新校验                                                                                                                                                   |
| 超时、响应大小           | 默认 15 s、5 MB（配置 5 MB、站点响应 5 MB、解析接口 256 KB），超限抛错而不是截断                                                                                                      |
| XXE / 实体膨胀           | 含 `<!DOCTYPE` / `<!ENTITY` 的 XML 一律拒绝；解析器关闭实体处理                                                                                                                       |
| JSON 深度与大小          | 解析后迭代检查深度 ≤ 32；站点数 ≤ 2000                                                                                                                                                |
| 并发与限流               | 聚合搜索并发由设置控制（默认 4，最大 16）；`/api/tvbox/search` 每用户每分钟 20 次、`/api/tvbox/play` 60 次                                                                            |
| 任务取消                 | 客户端中止请求 → `AbortSignal` → 所有未完成的站点请求中止                                                                                                                             |
| 不成为开放代理           | 中继只会请求：①服务端自己从站点详情取出的播放 ID 解析出的地址；②由我们**签名**的 HLS 子资源地址（签名包含请求头）。浏览器不能提交任意 URL。所有中继请求同样经过 SSRF 守卫             |
| 请求头 / 凭证            | 解析接口或 Spider 返回的头只保留 `Referer`、`User-Agent`、`Origin`；`Cookie`、`Authorization` 等一律丢弃；不会把用户的 Referer/Cookie 转发到上游                                      |
| 敏感信息                 | 健康日志里的 URL 被替换为 `[url]`；Provider 没有任何密钥；Spider 宿主地址是管理员设置，不写入 `MediaSource`                                                                           |
| 跨用户隔离               | 私人配置：只有所有者可用、可管理；**管理员也看不到他人私人配置**；`requireUsableSite` / `requireManagedConfig` 对不存在和无权限返回同一种错误；流令牌里的站点在每次请求时重新校验权限 |
| 配置更新不丢数据         | 站点按 `(configId, key)` 保持 id，管理员的启停开关、资源映射、MediaFile、观看记录、收藏都不变；配置里消失的站点只是被禁用                                                             |
| 失败回滚                 | 先解析再写库；失败只记录一个 `ok=false` 的版本，当前版本不变；任一成功版本可回滚（回滚会生成新版本）                                                                                  |

`TVBOX_ALLOW_FAKE_IP=1`（默认关闭）只放行 `198.18.0.0/15`，用于本机/服务器处于 Clash 等 TUN 代理 fake-IP 模式、所有域名都解析到该网段的情况；此时守卫无法看到真实目的地，因此仅在确有此环境时开启。

`TVBOX_ALLOW_PRIVATE=1` 只在**开发**环境放开内网地址（用于本机模拟站点），`NODE_ENV=production` 时被忽略。

## 6. 播放解析

`analyzePlayUrl()`（不联网）把播放 ID 分为：

| 类别           | 例子                                            | 处理                                                                                                                 |
| -------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `direct`       | `.mp4/.m4v/.webm`（`.mkv/.mov` 标记为“可能”）   | 直接中继                                                                                                             |
| `hls`          | `.m3u8`（含查询串里的）                         | 中继并重写播放列表，分片经签名地址                                                                                   |
| `needs-parser` | 视频网站网页地址                                | 依次尝试配置里**与线路标识匹配**的 JSON 解析接口（`parses` type 1，最多 5 个）；解析结果必须是 mp4/HLS，否则换下一个 |
| `needs-auth`   | 夸克、阿里云盘、百度网盘、115、123 等分享链接   | 拒绝（夸克由专门的 `QuarkProvider` 负责）                                                                            |
| `unsupported`  | 磁力、迅雷、ed2k、`.flv/.avi/.rmvb`、非 http(s) | 拒绝，并给出原因                                                                                                     |

播放前 `probeMedia()` 做一次轻量检查（直链：Range 请求且不是网页/JSON；HLS：必须以 `#EXTM3U` 开头），失效的地址在这里就报错，用户可立即切换来源。需要浏览器嗅探的解析接口（type 0）**不支持**，会明确提示。

## 7. Spider / JAR（Phase 8）：方案与现状

**原则**：未知的远程 JAR 是任意代码，**绝不加载进 Whale-Film 进程**。

已实现（`spider-client.ts`）：

- 到外部 Spider 宿主的网关，使用 FlyTV 宿主的 `/load`、`/call` 契约；
- 每个宿主一个并发上限（默认 4）、`/load` 60 s 与 `/call` 30 s 超时；
- 断路器：连续 5 次宿主级失败（超时/连接失败/宿主 5xx）后 30 s 内快速失败，之后放行一次探测；**只有成功的 `/call` 才会重置计数**（`/load` 成功不算——测试中发现并修复了这一点）；
- 宿主重启后（调用失败会清除“已加载”标记）自动重新加载；
- jar 地址必须是 http(s) 且不能是内网地址，先于宿主校验；
- Spider 站点只有在管理员设置了“Spider 宿主地址”后才可启用，否则一律显示“需要隔离宿主”，不影响其他站点。

**没有做、必须由运维完成的部分**（因此默认关闭）：

- 宿主本身。FlyTV 的 `host/Host.java` 会下载 JAR、用 dex2jar 转换并用 `URLClassLoader` 在**同一个 JVM** 里加载，且带有网盘代理等不应被启用的功能；我没有构建或运行过它，也没有把它放进仓库。若要启用，应当：
  - 作为**单独的容器**运行，不共享主应用环境变量、不挂载数据库凭证与 `/opt/whale-film`；
  - `--cpus`、`--memory`、`--pids-limit`、只读根文件系统，仅可写的临时目录；
  - 出站网络只允许公网（禁止访问内网与云元数据地址），入站只允许 Whale-Film 访问；
  - 仅加载管理员导入的配置里声明的 JAR（“扩展来源信任策略”：来源即该配置的管理员），并考虑按 SHA-256 固定；
  - 进程退出由容器的重启策略负责，网关会在恢复后自动重新加载。
- 因此 **CPU/内存限制、文件系统与网络隔离、崩溃重启** 这几项没有被自动化测试覆盖——网关只能证明“宿主出问题时 Whale-Film 不受影响”。

### 7.1 本机无隔离运行（站点所有者的决定，2026-10-18）

所有者明确要求“在本机直接运行宿主和该源的 JAR，不做容器隔离”，并知晓风险：第三方 JAR 以当前用户权限运行，能访问本机文件和网络。实际做法：

- 从 FlyTV 官方发行包（`FlyTV-1.0.46-win.zip`，MIT，MD5 与其 `update.json` 一致）解压到仓库的 `.claude/spider-host/`（已被 git 忽略），**只运行其中的 `jar-host.jar`**，使用包内自带的 JRE 17，不在系统里安装 Java；
- 宿主只监听 `127.0.0.1:9790`，用最小环境变量启动（不带应用的数据库/密钥）；它在 stdin 关闭时会自行退出，所以启动脚本必须保持 stdin 管道打开；
- 在后台“影视源管理 → 系统设置”把 Spider 宿主地址设为 `http://127.0.0.1:9790`。

这**不是**第 7 节要求的隔离。要上服务器必须改用独立容器并按上面的限制运行。

### 7.2 对真实源 `qist.ugigc.dpdns.org/xiaosa/api.json` 的实测（本机，2026-10-18）

- 配置解析：106 个站点全部是 type 3、9 个解析器（8 个需浏览器嗅探）、27 个 flags，无警告。
- 宿主下载并转换 `spider.jar` 后，抽测 5 个 APP 型站点：**搜索**在番茄影视（20 条）、咕噜（29 条）、热播影视（12 条）、布布（15 条）返回真实结果；**分类**与**详情**正常；一起影视的 Java 爬虫自己抛出 `JSONException`（站点自身的问题）。
- **播放**：番茄、热播能解析成 HLS；咕噜、布布的部分线路解析成需要网页嗅探的页面（不支持）；咕噜的剩余线路里，约四条中只有一条能播（其余是上游 404 / 403 / 连接被重置，这是站点数据本身的状态，不是本系统的问题）。
- 自动发布：用该源发布了 8 部剧集，每部第 1 集在本机浏览器里**真实播放成功**（自动跳过失效来源后落在可用的 HLS 来源上）。
- 发现并修复的问题：`homeVideoContent` 返回非 JSON 或空 JSON 时丢掉首页；Spider 站点被当作“全部可播放”而发布了播不了的作品（现在发布前用 `playerContent` 逐线路探测第一集，只保留解析出 MP4/HLS 的线路，连续 5 部没有可播线路则放弃该站点）；播放器在来源失败后需手动切换（现在自动切换）；入库时无法知道 Spider 来源是 HLS 还是 MP4，播放器改为先试普通播放器，失败后探测中继返回的是否为播放列表再切换 HLS 播放器。

- Spider 站点的“直接播放”依赖宿主 `playerContent`，只接受返回的 mp4/HLS 地址；`parse=1`（需嗅探）会被拒绝。

## 8. 数据库（迁移 `20261018120000_tvbox_sources`）

| 表                   | 说明                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TvboxConfig`        | 配置：名称、`scope`（GLOBAL / PRIVATE）、`ownerId`、`sourceUrl`、`enabled`、`currentVersion`、`spider`、`meta`（parses/flags/lives/rules/doh/未知字段/警告）、刷新间隔、最近同步与错误 |
| `TvboxConfigVersion` | 每次导入尝试一条：原始文本、SHA-256、站点数、`ok`、错误；成功的版本即回滚快照                                                                                                          |
| `TvboxSite`          | 站点（`@@unique[configId,key]`）：类型、API、ext、jar、`enabled`（管理员开关）、`support`、延迟、最近错误、`mediaSourceId`                                                             |
| `TvboxHealthLog`     | 站点检测日志（每站点保留最近 100 条）                                                                                                                                                  |
| `TvboxResource`      | 站点影片 ↔ Whale-Film `Title` 的映射（即 TvboxSourceMapping）：`titleId`、`matchStatus`、`offline`                                                                                     |
| `TvboxLine`          | 线路：名称、顺序、`enabled`                                                                                                                                                            |
| `TvboxEpisode`       | 选集：`playId`、`episodeId`（映射到 Whale-Film 的剧集）、`mediaFileId`                                                                                                                 |

与最初建议的差异（如实说明）：没有单独的 `TvboxSyncJob` 表——配置刷新的成功/失败由 `TvboxConfigVersion` 与 `TvboxConfig.lastError` 记录；`TvboxSourceMapping` 由 `TvboxResource.titleId` + `TvboxEpisode.episodeId` 承担。删除配置不会删除 `Title`、收藏、观看进度；其站点的 `MediaFile` 被标记为缺失、`MediaSource` 被停用。

## 9. 测试证据

| 范围                                                                                                                     | 位置                                                                          | 运行方式                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| SSRF 守卫、配置解析、播放线路解析、站点适配器、解析接口、播放探测、聚合搜索、Spider 网关、Provider                       | `src/server/tvbox/__tests__/`、`src/server/providers/__tests__/tvbox.test.ts` | `npm test`（无需数据库；使用本地**模拟 TVBox 站点** `mock-site.ts` 与模拟 Spider 宿主） |
| 配置版本/回滚/失败保留、权限（全局/私人/管理员/他人）、聚合搜索与健康日志、加入影视库、来源切换、下架、Spider 站点端到端 | `tests/integration/tvbox.test.ts`                                             | 需要 PostgreSQL：`INTEGRATION_DATABASE_URL=… npm test`                                  |
| 真实浏览器端到端                                                                                                         | 手动，见下                                                                    | `next dev` + 本地 Prisma Postgres + 模拟站点                                            |

手动端到端（2026-10-18，开发模式，本机）：导入配置 → 站点列表显示 JSON/XML/Spider 状态 → 站点“播放”检测 → 聚合搜索（含一个故意失败的站点，其余照常）→ 站点影片页给出影视库候选（匹配度 100%）→ 关联并加入影视库 → 前台 `/watch/…` 先播放一个无效 MP4（失败，出现“换个来源”）→ 切换到 HLS 来源，**真实 1280×720 视频开始播放**（通过 SSRF 守卫的中继）→ 前台 `/sources` 增量搜索 → `/sources/watch` 直接播放。

**没有验证的内容**：任何真实的第三方 TVBox 配置/站点；Spider/JAR 的真实 Java 宿主；Playwright 端到端用例（`npm run test:e2e` 未运行）；生产部署（`docker compose up` 未在真实服务器上运行）；真实 TMDB 调用；生产环境下的 DNS 重绑定（单元测试覆盖连接地址检查，未对真实 DNS 做重绑定攻击测试）。

## 9.1 自动发布（站点所有者的决定，默认关闭）

站点所有者可以在 `/admin/tvbox/<配置>` 为**全局配置**打开“自动发布”。开启后（也可点“立即抓取并发布”，并随 `POST /api/cron/sync` 运行）：

1. 对配置里启用且可用的站点：取首页和各分类（最多 8 个）前 2 页的影片，去重；
2. 跳过已经映射过的影片；取详情，没有可播放线路的跳过；
3. 匹配：影视库已有作品（名称+年份，≥85%）→ 其次元数据提供方（TMDB 优先；自动导入）→ 都不够把握就用站点自己的资料（名称、年份、简介、类型、地区、https 海报）新建作品；
4. 加入影视库（与手动关联同一条路径），**只有本次新建的作品才会被设为已发布**；已存在的作品（包括草稿、已下架）只追加来源，不改发布状态；
5. 受 `autoPublishLimit`（默认 60，最多 500）和 4 分钟时间预算限制，达到后下次继续；一个站点或一部影片失败不影响其他；任务状态和统计保存在 `TvboxConfig.autoPublishStats`，15 分钟内不允许并发运行。

注意：这会把第三方站点的内容直接上架，授权判断由站点所有者承担；作品的版权状态保持“未声明”（`UNSPECIFIED`），播放仍受作品的播放权利设置约束。要撤下内容：下架资源（`资源下架`）、停用线路/站点/配置，或在“影视作品”里归档。私人配置不能自动发布。

## 10. 已知限制与后续

- 不支持：网页嗅探型解析（parses type 0）、`clan://`、`assets://`、`proxy://` 等本地协议、`lives` 直播、`depot` 嵌套与多仓库自动展开、需要站点登录/Cookie 的来源、网盘分享链接。
- 同名作品去重是按“名称归一化 + 年份”，不识别不同季的重名（季号被去掉）。
- 站点内置分类 → Whale-Film 统一分类的映射尚未做（保留了站点原始分类，浏览时直接使用）。
- 私人来源的内容不能加入共享影视库（会泄露给其他用户）；它们只能在 `/sources` 搜索和直接播放。
- 搜索缓存与限流在进程内存中，多实例部署时各实例独立。
