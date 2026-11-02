# 映集（yingji-cinema）旧站规格书

> 来源：`backend/server.js`、`backend/lib/**`、`frontend/*.js`、`frontend/*.css`、`frontend/index.html`、`frontend/admin.html`、`backend/migrations/*.sql`。
> 原则：**每一条都能在旧站上指着复现**。标注 `[实测]` 的条目已在本地运行中的旧站（`127.0.0.1:4321`，2026-11-03）用 curl / Playwright 验证过。
> 与旧站实际行为冲突时以旧站为准，冲突记录见第 9 节。

---

## 0. 站点总览

| 项 | 值 |
|---|---|
| 站点名 | 映集 YINGJI |
| 默认主题 | 深色（`<html data-theme="dark">`），页面底色 `#101010` |
| 语言 | 简体中文（UI 文案、代码注释、commit 均为英文/中文混合，UI 一律简体中文） |
| 部署 | nginx 静态分流：`/` → 前端 4321，`/api/` `/health/` → 后端 4322 |
| 前端形态 | 无构建步骤的静态 SPA（原生 ES module），单入口 `index.html`，后台独立入口 `admin.html` |
| 后端形态 | Node 原生 `http` + 自研路由（`backend/lib/api.mjs` 等），PostgreSQL |
| 数据红线表 | `users`、`watched`、`watched_imports`、`reading_states`、`reading_sources`、`reading_entries`、`reading_virtual_works`、`reading_cache`、`comic_*`、`novel_shelf_cache`、`movies`、`shelves`、`hero`、`catalog_*`、`rate_limits`、`schema_migrations` |

### 0.1 三个媒体频道

| 频道 | key | 数据来源 | 详情形态 |
|---|---|---|---|
| 影视 | `movie`（含 `tv` / `anime` 子频道） | `movies` 表（168 行） | `<dialog>` 弹窗详情 |
| 漫画 | `comic` | 源驱动（Venera 脚本），进程内 + 快照表 | 弹窗内嵌阅读（封面头部 + 章节正文铺开） |
| 小说 | `novel` | 源驱动（Legado 书源） | 弹窗内嵌阅读（纯文本） |

影视频道内部按 `channel` 列区分 `movie` / `tv` / `anime` 三种，`anime` 不是独立数据，而是 `channels=movie,tv,anime&genre=动画` 的组合查询。

---

## 1. 路由清单

### 1.1 页面路径（`frontend/page-router.js`）

页面路径正则：

```
PATH_RE = /^\/(movie|comic|novel)(?:\/(categories|history|favorites|search)|\/detail\/([^/]+))?\/?$/
```

`isPagePath()`：`/`、`/index.html`，或匹配上述正则且 detail id 不含 `.`、`..`、反斜杠、控制字符。所有页面路径都回落到 `index.html`（SPA 外壳）。

| 路径 | 含义 | 说明 |
|---|---|---|
| `/` | 影视发现页 | 规范化为 `/movie`（`replaceState`） |
| `/movie` | 影视发现页（轮播 + 货架） | 默认 |
| `/movie/categories` | 影视片库网格 | 可带筛选 query |
| `/movie/history` | 影视历史记录 | 需登录或访客本地记录 |
| `/movie/favorites` | 影视收藏 | 影视无收藏，等同空态 |
| `/movie/search` | 搜索结果（`?view=` 指定实际视图） | 路径段只决定「显示搜索」 |
| `/movie/detail/:id` | 详情（`<dialog>` 打开） | id 为 `imdb:tt...` 等 |
| `/comic` | 漫画首页（随机推荐 + 个人书架 + 题材货架） | |
| `/comic/categories` | 漫画全部作品 / 题材结果 | 浏览网格 |
| `/comic/history` | 漫画历史 | |
| `/comic/favorites` | 漫画收藏 | |
| `/comic/search` | 漫画搜索 | |
| `/comic/detail/:id` | 漫画详情（内嵌阅读） | id 形如 `vw-xxxxxxxx` |
| `/novel` | 小说首页 | |
| `/novel/categories` | 小说全部 / 题材结果 | |
| `/novel/history` / `/novel/favorites` / `/novel/search` | 同上 | |
| `/novel/detail/:id` | 小说详情 | |
| `/admin` | 后台 | **旧站实际是 404**，真实入口 `/admin.html`；新站必须让 `/admin` 返回后台（见第 9 节冲突 C1） |
| `/admin.html` | 后台（静态页） | |
| `/users.html` | 跳转 `/admin.html` | meta refresh |

`[实测]` `/comic/123`、`/movie/xyz`、`/comic/123/detail` 均 404 —— 旧站只接受 `/detail/` 段。

### 1.2 Query 参数（`PAGE_KEYS`）

| 参数 | 取值 | 默认 | 边界 |
|---|---|---|---|
| `media` | `movie` / `comic` / `novel` | `movie` | 旧式 `?media=` 兼容 |
| `view` | `discover` / `categories` / `history` / `favorites` | 由路径段推导，否则 `discover` | `search` 路径 + `?view=` 可覆盖 |
| `q` | 搜索词 | `''` | 截断 100 字符；前端 `NFKC` + 小写 + 合并空白 |
| `channel` | `movie` / `tv` / `anime` / `comic` / `novel` | `''` | 非法值清空 |
| `genre` | 类型名 | `''` | 截断 200 字符（前端）/ 30（后端） |
| `region` | 国家/地区 | `''` | 截断 30 |
| `year` | 年份（「N 年之前」） | `''` | 1889–2100 |
| `language` | 语言 | `''` | 截断 50 |
| `sort` | `curated` / `newest` / `oldest` / `rating` / `title` | `curated` | 非法回落 `curated` |
| `source` | 阅读源 id | `''` | 仅 comic/novel 生效 |

`pageURL()` 规则：
- 有 detail id → `/media/detail/<encodeURIComponent(id)>`
- 有搜索词 → `/media/search`，否则 `view==='discover'` → `/media`，否则 `/media/<view>`
- `sort` 为 `curated` 时不写入；`source` 在 `media==='movie'` 时不写入
- 旧式 `#?movie=` hash 仅用于读取，不写出

### 1.3 页面标题（`document.title`）

| 场景 | 标题 |
|---|---|
| 影视发现 | `映集 · 电影，值得相遇` |
| 影视搜索 | `搜索 {q} · 映集` |
| 影视历史 | `历史记录 · 映集` |
| 漫画 | `漫画 · 映集`；搜索 `搜索 {q} · 漫画 · 映集` |
| 小说 | `小说 · 映集`；题材 `{genre}小说 · 映集`；搜索 `搜索 {q} · 小说 · 映集` |
| 详情打开 | `{title} · 映集` |
| 后台 | `管理后台 · 映集` |

---

## 2. API 清单

统一前缀 `/api`，JSON 响应，`Cache-Control: no-store`（除下列显式标注的公开缓存）。错误体恒为 `{error: string}`。

### 2.1 全局行为（`backend/server.js`）

- `GET /health/live` → `200 {ok:true}`；`GET /health/ready` → 探测 `SELECT 1`，成功 `200 {ok:true}`，失败 `503 {ok:false}`
- `OPTIONS`：跨域白名单（`CORS_ORIGINS`）返回 204，否则 403 `{error:'请求来源无效'}`
- 非 GET/HEAD：`YINGJI_READ_ONLY=1` → 503 `{error:'数据迁移维护中，请稍后重试'}`；跨源写请求 403
- URL 长度 > 8192 → 414 `{error:'请求地址过长'}`
- 已知数据库错误（`PGBUSY`/`57014`/`53300`/`57P01`/`08006`/`ECONNREFUSED`/连接超时）→ 503 + `Retry-After: 1`
- 请求体过大 → 413 `{error:'请求体过大'}`；JSON 非法 → 400 `{error:'请求格式错误'}`
- 安全头：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; ...`）、生产 `Strict-Transport-Security`
- 会话：HttpOnly Cookie `yingji_session`（HMAC-SHA256 签名，payload `{id,ver,exp}`，TTL 7 天），也接受 `Authorization: Bearer <token>`
- 退出/改密使 `tokenVer+1`，旧 token 立即失效
- 限流：登录 20 次/5 分钟/IP，注册 10 次/小时/IP（`rate_limits` 表）
- 播放接口显式下线：`/api/playback`、`/api/progress`、`/api/playback/*` → 404 `{error:'本站只提供资料展示，不提供播放'}`

### 2.2 认证

| 方法 | 路径 | 入参 | 响应 | 错误 |
|---|---|---|---|---|
| POST | `/api/auth/register` | `{username,password}` | `200 {user,token}` + Set-Cookie | 400 用户名/密码格式；409 已注册；429 频繁 |
| POST | `/api/auth/login` | `{username,password}` | `200 {user,token}` + Set-Cookie | 401 用户名或密码错误；429 频繁 |
| POST | `/api/auth/logout` | — | `200 {ok:true}` + 清 Cookie | — |
| GET | `/api/auth/me` | — | `200 {user}` | 401 `{error:'未登录'}` |
| POST | `/api/auth/change-password` | `{oldPassword,newPassword}` | `200 {ok:true,token}` | 400 旧密码错/新密码长度；409 并发更新 |

`publicUser(u)` = `{id, username, role, builtin, mustChangePassword, createdAt}`。
`USERNAME_RE = /^[a-zA-Z0-9_一-龥]{2,24}$/`；密码 12–72 位。

### 2.3 影视目录（公开）

| 方法 | 路径 | 关键参数 | 响应 | 缓存 |
|---|---|---|---|---|
| GET | `/api/movies` | `pageSize`(1–60,默认24)、`sort`、`pagination=cursor`、`page`、`cursor`、`channel`、`channels`、`genre`、`region`、`language`、`year`、`yearBefore`、`q`、`includeTotal` | `{items,hasMore,nextCursor,pageSize, total?,page?,pages?}` | 进程内 60s + `public, max-age=0, s-maxage=15, stale-while-revalidate=30` |
| GET | `/api/search` | `q` 必填 | `{results: Card[]}`（cursor 模式，pageSize 40） | 无 |
| GET | `/api/movies/:id` | — | `{movie: Movie}` | 60s + 同上 |
| GET | `/api/movies/:id/related` | — | `{items: Card[]}`（最多 4 条，排除自身） | 60s |
| GET | `/api/filters` | — | `{genres,regions,languages,total}` | 60s + public |
| GET | `/api/home` | — | `{hero: Movie[], shelves: [{id,name,channel?,channels?,genre?,items: Card[]}], hasMore:false, nextOffset:0}` | 300s + public |
| GET | `/api/shelves` | — | `{shelves: Shelf[]}`（仅 enabled） | 无 |
| GET | `/api/hero` | — | `{ids: string[]}` | 无 |

**Card 结构**（`catalog.mjs` 的 `card()`）：
```
{id, order, title, originalTitle, year, channel, type, genres, countries,
 language, director, poster, rating}
```
`poster` 经 `imageURL()` 加 `PUBLIC_ASSET_BASE` 前缀。`rating` = `rating_sort`（0–10）。

**Movie 结构**（`rowToMovie()`）：Card 字段 + `runtime, summary, source, sourceUrl, backdrop, logo, py, pyAb` + `extra` 展开（`rating`, `imdbRating`, `doubanId`, `doubanRating`, `doubanVotes` 等）。`order` 来自 `ord`。

**排序键**（`SORTS`）：
| sort | 排序 |
|---|---|
| `curated` | `ord ASC, id ASC` |
| `newest` | `year_sort DESC, ord, id` |
| `oldest` | `year_sort ASC, ord, id` |
| `rating` | `rating_sort DESC, ord, id` |
| `title` | `title_sort ASC, id` |

**搜索**：`q` NFKC + 小写；按空白切词（≤8 个）；每词用 1–3 字 n-gram 命中 `search_grams`（GIN），≥3 字额外 `search_text LIKE '%word%'`。

**筛选**：`genre`/`region` 为数组包含（`@>`），`channel`/`language` 精确；`year` 精确，`yearBefore` 为 `0 < year < N`。

**默认可见性**：非管理端查询强制 `poster <> ''`。

**游标**：base64url JSON `{f: 指纹, k: [排序键值]}`，指纹不匹配或值非法 → 400 `分页游标与筛选条件不匹配`。

### 2.4 观影历史（需登录）

| 方法 | 路径 | 入参 | 响应 |
|---|---|---|---|
| GET | `/api/watched` | — | `{items:[{id,at}]}`（最多 500，`at DESC, movie_id`） |
| PUT | `/api/watched/:id` | — | `{ok:true, items}`；影片不存在 404 |
| DELETE | `/api/watched/:id` | — | `{ok:true, items}` |
| DELETE | `/api/watched` | — | 清空 |
| POST | `/api/watched/import` | `{items:[{id,at}], importId}` | 幂等（`watched_imports`），`{ok:true, items}` |

上限 500 条，超出按 `at DESC` 裁剪。`importId` 需匹配 `/^[A-Za-z0-9_-]{8,100}$/`。

### 2.5 阅读：漫画（源驱动）

| 方法 | 路径 | 参数 | 响应 | 缓存 |
|---|---|---|---|---|
| GET | `/api/comic/sources` | — | `{items:[{id,name,key,version,enabled}]}`（仅 enabled） | `private, max-age=60` |
| GET | `/api/comic/categories` | — | `{items,errors}`（源分类并集） | `private, max-age=120` |
| GET | `/api/comic/shelves` | `source?` | 无 genre：`{batch,refreshedAt,stale,shelves:[{genre,name,count}]}`；有 genre：`{genre,name,count,refreshedAt,source,items:Work[]}`，无货架 404 | 批次 `max-age=300`，无批次 30；单架 300 |
| GET | `/api/comic/random` | `source?` | `{items:Work[]}`，快照为空 404 | `private, max-age=30` |
| GET | `/api/comic/search` | `q`(必填)、`source?`、`genre?`、`progressive=1` | `{items,errors,warnings,pending,completed,total,nextCursor,pollCursor?,cached?}` | 无 |
| GET | `/api/comic/browse` | `source?`、`genre?`、`all=1`、`cursor?`、`pageSize`(默认24)、`progressive=1`、`fresh=1` | `{items,errors,hasMore,nextCursor,pending?,pollCursor?,completed?,total?,mode:'explore'|'genre'|'all'}` | 无 |

**Work 结构（漫画/小说统一）**：
```
{id, title, originalTitle, channel, type, year, poster, backdrop, director, author,
 genres, countries, language, runtime, summary, source, sourceId, sourceName,
 sourceUrl, order, posterFallback, recovery?: {sourceId, comicId}, sourceCount?, readingState?}
```

**漫画搜索语义**：
- 内存结果保留 15 分钟；同词（词+源+题材）24 小时内直接读库 `comic_search_cache`，命中返回 `cached:true`
- 每源超时 5 秒；曾超时的源 10 分钟内改用 2 秒短超时快速失败
- `progressive=1` 时首包先返回已完成源的结果，`pending:true` + `pollCursor`，前端轮询直到 `pending:false`
- 单源最多返回 20 条

**漫画浏览语义**：
- 会话 30 分钟，游标为 HMAC 签名 token（`session.page.signature`）
- 会话过期/源配置变更 → 410 `推荐分页已过期或来源配置已变更，请从首页重新读取`
- 每源单次 5 秒超时，失败后该源在本会话内不再重试，冷却 3 分钟
- 源轮换（round-robin）产出，跨源去重
- `all=1` 时尝试解析该源「全部」分类名（`全部/所有/all` 等正则），失败退回推荐

**漫画虚拟作品 ID**：
- 作品 `vw-` + `sha256(sourceId + '\n' + comicId).slice(0,20)`
- 条目 `ve-` + 同上
- 章节 id `c-` + base64url(`entryId + '\n' + rawChapterId`)（自解释，重启可用）
- 作品 TTL 6 小时，最多 800 条；条目同

### 2.6 阅读：小说

| 方法 | 路径 | 参数 | 响应 |
|---|---|---|---|
| GET | `/api/novel/sources` | — | `{items:[{id,name,engine}]}`（仅 enabled） |
| GET | `/api/novel/search` | `q`(必填)、`source?` | `{items,errors,hasMore:false,warnings}` |
| GET | `/api/novel/shelves` | `source?`、`genre?` | 无 genre：`{shelves:[{genre,name,count:0,ord}],refreshedAt,errors}`；有 genre：`{items,genre,errors}` |
| GET | `/api/novel/browse` | `source?`、`pageSize`(1–30，默认24) | `{items,errors}` |

**小说题材固定 12 个**：玄幻、仙侠、武侠、都市、历史、军事、悬疑、科幻、游戏、灵异、言情、穿越（`NOVEL_SHELF_GENRES`）。
- 货架按「题材关键词」向所有启用源检索，按 `源 × 题材` 归档
- 内存 30 分钟，DB 快照 24 小时（`novel_shelf_cache`）
- 单架 12 条；检索并发 4
- 作品 id = `novel-` + `sha256(title.lower + '|' + author.lower)`，跨源合并
- 随机推荐：优先复用已加载货架，不足再补 1–2 个题材，最后打乱

### 2.7 阅读：统一作品/条目/进度

| 方法 | 路径 | 入参 | 响应 | 错误 |
|---|---|---|---|---|
| GET | `/api/reading/catalog` | `kind`(comic/novel)、`q`、`sort`、`pageSize`、`cursor` | `{items:[],hasMore:false,nextCursor:null,pageSize,sourceCount,warnings}`（迁移 010 后恒为空） | 400 类型无效 |
| GET | `/api/reading/library` | `kind`、`favorite=true` | `{items: Work[]}`（带 `readingState`，最多 500） | 401 |
| DELETE | `/api/reading/history` | `kind` | `{ok:true}` | 401/400 |
| GET | `/api/reading/works/:id` | — | `{work, state}` | 404 |
| POST | `/api/reading/works/:id/restore` | `{sourceId,comicId}` | `{work, state}` | 404 |
| PUT | `/api/reading/works/:id/history` | — | `{state,ok}` | 401/404 |
| DELETE | `/api/reading/works/:id/history` | — | 同上 | 401/404 |
| PUT | `/api/reading/works/:id/state` | `{expectedRevision, favorite?, entryId?, chapterId?, chapterTitle?, chapterIndex?, chapterTotal?, position?, page?}` | `{state}` | 428 缺版本号；409 冲突（带当前 state）；400 非法 |
| GET | `/api/reading/works/:id/sources` | — | `{items: Entry[]}`（仅 enabled） | — |
| POST | `/api/reading/works/:id/sources/search` | `{q?}` | `{items,errors}` | — |
| GET | `/api/reading/entries/:entryId/chapters` | — | `{items:[{id,title,number}], resume:{entryId,chapterId,requiresChoice}, cached?}` | 404 来源停用；502 读取失败 |
| GET | `/api/reading/entries/:entryId/chapters/:chapterKey` | — | `{id, content:{type:'images'|'text', pages|paragraphs, attribution?, accessNote?, sourceUrl?, licenseUrl?}, source:{name,engine}, cached?}` | 404 章节过期；502 |
| GET | `/api/reading/images/:token` | 48 hex | 图片二进制（`ETag`、`private, max-age=31536000, immutable`） | 404/502 |

**ReadingState 结构**：
```
{favorite, entryId, chapterId, chapterTitle, chapterIndex, chapterTotal,
 position (0..1), page (>=0), revision, updatedAt, historyAt}
```

**乐观并发**：客户端必须带 `expectedRevision`；服务端 `UPDATE ... WHERE revision = expectedRevision`，不匹配 409。缺省 428。

**章节对齐**（`alignChapter` / `alignReadingChapter`）：
1. 若保存的 `entryId` 与当前条目一致，按 `chapterId` 精确匹配
2. 否则按章节标题规范化（NFKC + 小写 + 去空白/标点/符号）匹配，且必须**唯一**命中
3. 都不命中 → `{chapterId:null, requiresChoice:true}`（前端提示「请在这个来源确认对应章节」）

**图片代理**：
- 票据 token = `sha256(sourceId + '\n' + 去签名URL + '\n' + JSON(headers)).slice(0,48)`
- 去签名参数集合：`key,sign,signature,sig,token,expires,expire,exp,ts,t,auth,auth_key,authkey,nonce,timestamp`
- 同源并发 4，队列上限 60；连续失败 3 次熔断该源 5 分钟；单图失败冷却 10 分钟
- 内存缓存 200 张 / 8 MB

### 2.8 管理端（需 admin，且 `mustChangePassword=false`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/users` | `page`、`pageSize`(1–60,默认50)、`q`（前缀匹配） → `{users,me,total,page,pageSize,pages}` |
| POST | `/api/admin/users` | `{username,password,role}` → `{user}` |
| POST | `/api/admin/users/delete` | `{id}`；内置/自己不可删 |
| POST | `/api/admin/users/reset-password` | `{id,newPassword}`；重置后 `tokenVer+1`，非本人置 `mustChangePassword=1` |
| POST | `/api/admin/users/set-role` | `{id,role}`；内置不可改、不能降级自己 |
| GET | `/api/admin/shelves` | 全部货架 |
| POST | `/api/admin/shelves/save` | `{shelves:[...]}`，≤30 个 |
| POST | `/api/admin/hero/save` | `{ids:[...]}`，≤12 个，必须存在且不重复 |
| GET | `/api/admin/movies` | 同 `/api/movies`，`includeHidden:true`，默认 pageSize 50 |
| POST | `/api/admin/movies/save` | `{movie}`；类型变更换表；`order` 保留原值 |
| POST | `/api/admin/movies/delete` | `{id}` |
| POST | `/api/admin/movies/set-image` | `{id,field:'poster'|'backdrop'|'logo',path}` |
| POST | `/api/admin/movies/move` | `{id,direction:'up'|'down'}` 交换相邻 `ord` |
| POST | `/api/admin/upload` | 原始二进制 body，`X-Filename`；→ `{path:'assets/<sha256>.webp'}` |
| GET | `/api/admin/meta/search` | `q`、`type=movie|series` → `{results:[{imdbId,name,year,poster,genres,rating}]}`（Cinemeta，最多 8） |
| POST | `/api/admin/meta/apply` | `{imdbId,type}` → `{movie}`（含下载海报） |
| GET | `/api/admin/comic/sources` | 全部漫画源 |
| POST | `/api/admin/comic/sources` | `{source:{name,script,scriptUrl,enabled,trusted:true}}` |
| POST | `/api/admin/comic/repo` | `{url,trusted:true}` → `{sources,errors,skipped}`（最多 60 条，5 并发） |
| POST | `/api/admin/comic/sources/enabled` | `{ids,enabled}` → `{items,changed}` |
| POST | `/api/admin/comic/sources/:id/enabled` | `{enabled}` |
| POST | `/api/admin/comic/sources/:id/test` | `{ok,...}` / 502 |
| DELETE | `/api/admin/comic/sources/:id` | `{ok:true}` |
| POST | `/api/admin/comic/sources/check` | 启动全量检测 → 报告 |
| GET | `/api/admin/comic/sources/check/:id` | 轮询报告 `{id,pending,total,completed,results,unavailable,duplicates,applied}` |
| POST | `/api/admin/comic/sources/check/:id/apply` | `{action:'disable-unavailable'|'remove-duplicates'|'enable-available'|'enable-selected'|'disable-selected',ids?}` |
| GET | `/api/admin/comic/shelves` | 货架批次状态 |
| POST | `/api/admin/comic/shelves/build` | 202 `{started:true,status}` |
| POST | `/api/admin/comic/shelves/publish` | `{ok}` / 409 |
| GET | `/api/admin/reading/sources` | 全部阅读源（含 comic/novel） |
| POST | `/api/admin/reading/sources` | `{source}` 或 `{legado}` 或 `{legadoUrl}` → 批量导入结果 |
| DELETE | `/api/admin/reading/sources/:id` | 删源 + 其条目 |
| POST | `/api/admin/reading/sources/:id/enabled` | `{enabled}`；规则不兼容时启用 409 |
| POST | `/api/admin/reading/sources/:id/test` | 探活 `{ok,searchCount,elapsedMs,sampleTitles,validationOnly?}` |

**影片校验**（`sanitizeMovie`）：
- `title` ≤100 且非空；`originalTitle` ≤150；`director` ≤100；`language` ≤50；`summary` ≤2000；`source` ≤100；`sourceUrl` ≤300 且必须 `https://`
- `year` 1889–2100 必填；`runtime` 0–6000（0 表示未收录）
- `channel` ∈ `movie|tv|anime`，`type` 随之推导
- `genres`/`countries`：数组或 `,，、空白` 分隔，最多 12 个
- `poster` 必填；图片字段只接受 `assets/<安全文件名>`
- id 新建时默认 `admin:<uuid>`，自定义需匹配 `/^[A-Za-z0-9:_-]{1,60}$/`

**上传**：JPG/PNG/WebP，≤12 MB，≤4000 万像素，转 WebP q85 最长边 1920，按内容 sha256 命名。

---

## 3. 页面状态清单

### 3.1 影视发现页 `/movie`

| 状态 | 表现 |
|---|---|
| 初始/加载 | 首屏骨架：轮播区显示默认背景图 `assets/hero-interstellar.jpg`；`#home-shelves` 隐藏；`#library` 隐藏 |
| 正常 | 轮播（最多 7 部）+ 历史货架 + 电影/电视剧/动漫三货架（每架 18 部，横向拖拽） |
| 空态 | 货架为空时显示 `还没有浏览记录。` / `这里还空着` 占位卡 |
| 错误 | `#home-sentinel` 显示「重试加载」按钮；页面不白屏 |
| 未登录 | 头部按钮显示「登录」，点击弹登录/注册弹窗；历史走访客 localStorage |
| 移动端 | 头部 88px 高；轮播文字压暗；货架横向滑动；卡片 2–3 列 |

**轮播行为**：8 秒自动切换；`prefers-reduced-motion` 时默认暂停；`document.hidden` 或详情弹窗打开时暂停；暂停按钮切换；圆点可点；`→` 按钮下一张；背景图加载失败退到同片海报，再退到 `hero-interstellar.jpg`。

**轮播数据**：后台配置优先（`hero` 表，最多 7）；未配置时按北京时间当天 `md5(id||日期)` 排序取 `rating_sort>=6.5` 且有 `backdrop` 的 7 部，同日稳定、跨天换批；再退回无评分门槛。

### 3.2 片库 `/movie/categories`

| 状态 | 表现 |
|---|---|
| 初始/加载 | `library-status` 显示 7 个骨架卡片 + 「正在加载作品…」 |
| 正常 | 虚拟网格（`VirtualGrid`），每页 60；`results-count` = `已加载 N 部 · 片库 M 部` |
| 空态 | `<h3>暂时没有找到匹配的作品</h3>` + 「重置搜索」 |
| 错误 | `<h3>暂时无法加载</h3>` + 错误文案 + 「重试」；已有数据时底部「加载暂时中断 / 重试加载」 |
| 已到底 | 底部「已经到底了」 |
| 筛选面板 | 桌面默认展开（发现页除外）；移动端收在搜索框右侧按钮 |
| 未登录 | 历史为空态提示「当前访客记录仅保存在此浏览器」 |

### 3.3 历史页 `/movie/history`

- 顶部 `history-media-tabs`：影视 / 漫画 / 小说，方向键切换
- 卡片带「浏览过」徽标与 `M月D日 HH:MM · 浏览过`，并有「移除记录 ×」
- 空态：`还没有历史记录 / 打开作品详情后会自动记录。`
- 「清空记录」→ 二次确认弹窗（`#confirm-dialog`）

### 3.4 漫画首页 `/comic`

| 状态 | 表现 |
|---|---|
| 加载 | 随机推荐骨架 24 卡；题材货架骨架 6 卡 |
| 正常 | 随机推荐（10 张，可暂停/换一批，自动横向流动）+ 历史记录 + 我的收藏 + 各题材货架（每架 12） |
| 货架懒加载 | 首屏抓前 3 架，其余 `IntersectionObserver`（rootMargin 900px） |
| 空态 | `题材货架正在准备中，稍后会自动更新。` |
| 错误 | 每架独立「重试」，不影响其他架 |
| 无源 | `还没有导入漫画源。管理员可在后台「漫画源」导入 Venera 兼容脚本。` |
| 选源后 | 只显示该源内容，隐藏个人书架 |
| 移动端 | 卡片 2 列；筛选面板浮层 |

**随机推荐跑马灯**：连续横向流动（0.028 px/ms）；hover / 聚焦 / 触摸 / 手动暂停 / 页面隐藏 / 减少动态效果时暂停；`换一批` 重新洗牌；拖拽可调位置；拖拽后抑制点击。

### 3.5 漫画全部/题材 `/comic/categories`

- 标题：`{genre} · 漫画` / `{源名} · 全部作品` / `{源名} · 源推荐` / `全部漫画`
- 窗口虚拟渲染（只渲染视口附近行，上下 spacer 占位）
- 预取：距底部 2400px 或 2 页高度即加载下一页
- 状态栏：`已加载 N 部 · 其余来源加载中 x/y · k 个源暂不可用`
- 空态/错误区分：`当前来源下没有可用的“{genre}”漫画…` / `这个源没有提供推荐页…`
- 恢复：切回时还原滚动位置（本地快照 24 小时、最多 8 个）

### 3.6 小说首页 `/novel`

- 随机推荐（可暂停/换一批）+ 继续阅读 + 我的收藏 + 12 个题材货架（每架 12）
- 首屏 3 架并发，其余滚动懒加载
- 空态：`题材货架还没有内容，稍后会自动更新。`
- 无源：`还没有导入小说源。管理员可在后台「小说源」导入 Legado JSON。`

### 3.7 详情弹窗（影视）

| 状态 | 表现 |
|---|---|
| 加载 | `正在加载影片详情…` + 转轮 |
| 正常 | 背景图（移动端用海报）+ 海报 + 标题/原名 + 标签 + 评分 + 简介 + 演职人员 + 「你可能也会喜欢」（4 条） |
| 错误 | `影片详情加载失败` + 错误 + 「重试」 |
| 关闭 | 点击遮罩外部 / × / Esc → 返回；若由 pushState 打开则 `history.back()` |

打开详情自动写入观影历史（`quiet`）。

### 3.8 阅读详情弹窗（漫画/小说）

**结构**（`reading.js` 的 `renderDetailShell` + 内嵌模式）：
1. 封面头部：封面（左上）、标题、原名、作者、标签、简介、收藏按钮；宽屏封面做虚化背景
2. 章节内容区：整章铺开（漫画图片 / 小说段落）
3. 来源区、章节目录区：默认收起（底部工具栏操作）
4. 内嵌返回按钮在封面内，随内容滚动

**状态**：
| 状态 | 表现 |
|---|---|
| 加载来源 | `正在读取来源…` |
| 无来源 | `还没有匹配到阅读来源` + 「查找来源」引导 |
| 加载目录 | `正在读取章节目录…` |
| 目录失败 | 内容区就地显示错误 + 「重试加载这一话」/「换个来源」 |
| 加载正文 | `正在加载「{章节名}」…` |
| 正文失败 | 「重试加载」/「换个来源」 |
| 来源过期（漫画） | 自动尝试 `/restore` 恢复原来源；失败提示「原来的来源无法恢复…」 |
| 续读 | 读到第 2 话以后，打开详情直接落到正文，不显示封面头部 |
| 未登录 | 进度保存在本浏览器；提示「当前为访客，收藏与进度保存在此浏览器。」 |

### 3.9 阅读器弹窗（`#reader-dialog`）

- 顶部：返回、作品名、章节名、上一章/下一章、目录、换源、设置
- 底部工具栏（默认收起，点内容展开）：上一话 / 进度滑块 / 下一话；目录 / 换源 / 日间 / 设置
- 底部状态：来源名、保存状态（`进度已同步` / `已保存在此浏览器` / `另一处进度已更新…`）、页码或百分比
- 书架按钮（收藏）
- 目录抽屉：搜索、跳章、固定（pin）
- 设置：字号 16–30（默认 20）、背景 `dark` / `paper` / `sepia`
- 快捷键：`←` / `→` 切章；`Esc` 依次关目录 → 设置 → 阅读器

---

## 4. 交互清单（重点）

### 4.1 横向拖拽滚动（`drag-scroll.js`）

- 选择器：`.filter-options, [data-drag-scroll]`
- 仅鼠标左键；`input/textarea/select/contenteditable` 内不触发
- 位移 > 6px 且横向占优才进入拖拽；纵向占优则放弃
- 拖拽时 `scrollLeft = start - dx`，加 `.is-dragging`
- 拖拽结束后**抑制本次 click**（`suppressClickOn`），避免误选 chip
- 键盘：行内 `←`/`→` 滚动 120px
- 溢出检测：`ResizeObserver` + `MutationObserver` 维护 `.is-scrollable`
- 禁用原生 `dragstart`

### 4.2 虚拟网格（`virtual-grid.js`）

- 每页 60，游标分页；缓存预算：12 个查询 / 200 页 / 32 MB / TTL 60s
- 行高 = `cardWidth * 1.5 + 76`（历史网格 +122）
- 渲染窗口：`first = floor(-rect.top/stride) - 3`，`last = ceil((innerHeight-rect.top)/stride) + 4`
- 断点变化（列数/行高）时**保持首个可见卡片位置**（`scrollBy` 补偿）
- 焦点保持：重绘后按 `[data-virtual-index]` + 子元素序号恢复焦点
- 预加载：当 `rect.top + height < innerHeight + stride*2` 时加载下一页
- 在线恢复：`online` 事件自动重试错误

### 4.3 海报入场动画与去重

- 卡片 `--delay: min(i,11) * 22ms`，超过 11 张后统一 22*11
- 同一 `movie.id` 在一个列表内只渲染一次（漫画浏览 `entry.ids` Set 去重；小说货架 `pool` Map 去重）
- 图片 `loading="lazy"`，固定 `width=400 height=600`
- 阅读卡片失败时隐藏破图，露出 `.reading-cover-fallback`（图标 + 书名）

### 4.4 轮播暂停与手动切换

见 3.1。补充：
- 详情弹窗打开 → 暂停；关闭 → 恢复
- `visibilitychange` → 重新调度
- 手动切到某张后重新计时 8 秒

### 4.5 筛选联动与 URL 同步

- 每次筛选变化 → `render()` → `syncURL()`（`pushState`）
- 首次渲染与路由恢复用 `replaceState`
- 搜索输入防抖 220ms；首次输入用 `replaceState`，后续 `pushState`
- 返回（`popstate`）→ 恢复完整页面状态，滚动位置由虚拟网格 anchor + 漫画本地快照恢复
- 「重置筛选 ↺」清空 `q/channel/genre/region/year/language`，`sort` 回 `curated`
- 搜索框点击（发现页）→ 切到 `categories` 视图但不展开筛选
- 漫画/小说换源后：若当前题材不在该源题材列表（归一键比较），清空题材

### 4.6 详情弹窗返回栈

- 打开：`history.pushState({yingjiDetail:true}, '', pageURL(state,{detailId}))`
- 关闭按钮 → `returnFromDetail()`：若 `history.state.yingjiDetail` → `history.back()`，否则 `closeDetail()` + `replaceState`
- `popstate` → `handleHash()` 对比当前 detailId，打开或关闭
- `Esc`（`dialog` 的 `cancel` 事件）→ 同上
- 点击遮罩外部 → 同上
- 关闭后焦点回到触发元素（`lastFocus`）

### 4.7 阅读器翻页/手势/快捷键/进度记忆

**连续阅读**（详情内嵌与阅读器一致）：
- 当前章节滚动到底前 1400px（详情）/ 800px（阅读器）自动追加下一章
- 只回收「当前章之前」的旧章节，保留上一章；回收时按 `offsetTop` 变化补偿 `scrollTop`
- 章节分隔线 `.inline-chapter-divider` / `.reader-chapter-divider`

**进度记忆**：
- 滚动停止 900ms（详情）/ 1100ms（阅读器）后保存
- 页面隐藏 / `pagehide` 立即 flush
- 图片章节记 `page` + 章内 `position`；文本章节记章内滚动比例
- 续读还原：图片按页锚定（落点前后 2 页 eager 加载，落点 `fetchPriority=high`）；文本按比例
- 保存冲突（409）：标记冲突，提示「另一处进度已更新，请重新打开作品详情」

**手势**：
- 单击内容切换工具栏显隐（位移 ≤12px、时长 ≤800ms、未选中文字、非交互元素）
- 滚动时自动收起工具栏（需真实手势滚动，程序化滚动不计；偏移 > 36px 且展开 > 160ms）

**快捷键**：
- 阅读器 `←`/`→` 上一章/下一章（输入框内不触发）
- 详情 `Esc` 关目录 → 关设置 → 收起工具栏
- 全局 `Esc` 关筛选面板；`/` 聚焦搜索框

### 4.8 后台拖拽排序

旧站**没有拖拽排序**，用 `↑↓` 按钮调用 `/api/admin/movies/move` 交换 `ord`。`[实测]` 后台表格操作列只有「上移 / 下移 / 编辑 / 删除」。

### 4.9 图片上传

- 影片表单内 `<input type="file">` → `POST /api/admin/upload`（原始 body）→ 回填 `assets/xxx.webp` 路径
- 独立「编辑图片」弹窗（`#image-dialog`）：点海报/背景图卡片选文件，上传后立即生效（`set-image`）
- 上传后显示预览与「✓ 已更新」

### 4.10 换源

- 详情「换源」/ 阅读器「换源」→ `#source-picker` 浮窗
- 立即列出已有来源，同时 `POST /works/:id/sources/search` 按书名向所有源搜索
- 阅读器换源：按章节标题匹配 → 同序号 → 第一章；toast 告知定位结果
- 漫画源被停用/删除后，历史记录仍可见（快照兜底），标记「来源信息已失效」

### 4.11 头部媒体选择器（`media-wheel.js`）

- 长按 280ms 展开「液态玻璃」转轮，按钮向下延伸出其余频道
- 拖动选择，松手提交；未展开时单击 → 回当前频道首页
- 键盘/触摸同样支持；点击外部关闭
- 用户菜单（`user-wheel.js`）同款交互，`clickAction='expand'`

### 4.12 搜索

- 输入防抖 220ms；`NFKC` + 小写 + 合并空白
- 影视：走 `/api/movies`（cursor）
- 漫画：`/api/comic/search`（progressive 轮询，400/800/1200ms 退避）
- 小说：`/api/novel/search`（一次性）
- 空结果文案区分「没有搜到」与「来源不可用」
- `清空搜索` 按钮聚焦回输入框

### 4.13 无障碍与键盘

- `skip-link` 跳至 `#library` / `#home-shelves` / `#media-home`
- `:focus-visible` 2px 白色描边、offset 5px
- 所有 chip 有 `aria-pressed`；tabs 有 `role=tab` + `aria-selected`
- 历史频道按钮 `←`/`→` 移动焦点
- 状态区 `role=status` / `aria-live=polite`
- 图片 `alt` 为「{title}海报」/「{title}封面」

### 4.14 移动端

- 安全区：`env(safe-area-inset-*)` 用于底部工具栏与阅读器（`reading.css`）
- 触摸目标 ≥ 44px（`touch-action: manipulation`）
- 弹窗全屏；阅读器工具栏适配安全区
- `-webkit-tap-highlight-color: transparent`

---

## 5. 数据表结构与关系

（迁移 001–017 的最终形态）

### 5.1 `movies`（影视，唯一作品表）
```
id text PK, ord bigint, title, originalTitle, year int, channel, type,
genres text[], countries text[], language, director, runtime int, summary,
source, sourceUrl, poster, backdrop, logo, py, pyAb,
extra jsonb, search_text text, search_grams text[], title_sort text COLLATE "C",
year_sort int, rating_sort double precision
```
索引：`(ord,id)`、`(channel,ord,id)`、`(language,ord,id)`、`(year_sort DESC,ord,id)`、`(year_sort,ord,id)`、`(rating_sort DESC,ord,id)`、`(title_sort,id)`、`title`、GIN`genres`、GIN`countries`、GIN`search_grams`、热路径部分索引 `(poster<>'' AND 科幻 AND 美国)`。

触发器：`update_catalog_counts()`（维护 `catalog_counts`）、`record_movie_changes()`（写 `catalog_changes`）、`record_catalog_config()`（shelves/hero 变更）。

### 5.2 `users`
```
id text PK, username, role CHECK(user|admin), builtin int(0|1),
mustChangePassword int(0|1), createdAt bigint, salt, hash, tokenVer int
```
唯一索引 `lower(username)`、`builtin WHERE builtin=1`。

### 5.3 配置
- `shelves(id, idx, name, channel, region, genre, year, sort, lim, enabled)`
- `hero(idx PK, movie_id → movies ON DELETE CASCADE)`
- `catalog_meta(key, value)` — 当前仅 `revision`
- `catalog_counts(kind, value, amount)` — `genre`/`region`/`language`/`visible`
- `catalog_changes(revision PK, change jsonb)` — 最近 512 条

### 5.4 观影
- `watched(user_id → users, movie_id → movies, at bigint, PK(user_id,movie_id))`
- `watched_imports(user_id, import_id, PK(user_id,import_id))`
- `rate_limits(key PK, started_at, amount)`

### 5.5 阅读
- `reading_sources(id, name, kind CHECK(comic|novel), engine, enabled, config jsonb, created_at, updated_at)`
- `reading_entries(id, work_id, source_id, external_id, title, author, summary, cover, external_url, created_at, updated_at, UNIQUE(source_id,external_id))`（`work_id` 外键已在迁移 006 移除）
- `reading_states(user_id, work_id, favorite, entry_id, chapter_id, chapter_title, chapter_index, chapter_total, position 0..1, page>=0, revision, updated_at, last_visited_at, work_title, work_author, work_poster, work_source, work_channel, work_source_id, PK(user_id,work_id))`
- `reading_virtual_works(work_id PK, snapshot jsonb)`
- `reading_cache(cache_key PK, kind, payload jsonb, refreshed_at)`

### 5.6 漫画货架
- `comic_shelf_batches(id bigserial, reason, status, started_at, finished_at, published_at, shelf_count, item_count, message)`
- `comic_shelves(batch_id, source_id, genre, name, ord, item_count, refreshed_at, PK(batch_id,source_id,genre))`
- `comic_shelf_items(batch_id, source_id, genre, ord, work_id, snapshot jsonb, PK(batch_id,source_id,genre,work_id))`
- `comic_shelf_state(id=1, active_batch, updated_at)`
- `comic_search_cache(key PK, query, source, genre, payload jsonb, item_count, hits, created_at, expires_at)`
- `comic_search_works(work_id PK, snapshot jsonb, expires_at)`
- `comic_home_shelves`（现存表，302 行；非迁移 001–017 创建，需原样迁移）
- `novel_shelf_cache(source_key, genre, items jsonb, errors jsonb, refreshed_at, PK(source_key,genre))`

### 5.7 当前数据规模（本地库，2026-11-03）
| 表 | 行数 |
|---|---|
| movies | 168（movie 118 / tv 50） |
| users | 1（admin，内置） |
| watched | 3 |
| reading_sources | 22（1 启用：就爱文学） |
| reading_entries | 775 |
| reading_states | 53 |
| reading_virtual_works | 1755 |
| reading_cache | 77 |
| comic_shelf_items | 2562 |
| comic_shelves | 219 |
| comic_search_works | 807 |
| comic_search_cache | 19 |
| comic_home_shelves | 302 |
| novel_shelf_cache | 12 |
| shelves / hero | 0 / 0 |

---

## 6. 外部源适配规则

### 6.1 漫画：Venera 兼容脚本（`venera-runtime.mjs`）

- 源配置存 `backend/data/comic-sources.json`（**不写数据库**）
- 脚本在隔离运行时执行，仅启用 `search / loadInfo / loadChapters / loadImages / categories / explore`
- 作品/条目为进程内缓存（TTL 6h，上限 800），同时落 `reading_virtual_works` 快照供重启恢复
- 源 key 黑名单（成人内容）：`nhentai,ehentai,wnacg,jm,hitomi,picacg,mh18,hcomic,hot_manga,mycomic`
- 默认停用：`manga_dex,lanraragi,komga,kavita`（需自建服务）
- 单源超时：搜索 5s（曾超时 2s）、分类 5s、浏览 5s、货架抓取 20s
- 源失败冷却 3 分钟；搜索超时冷却 10 分钟
- 章节顺序归一：若数字章节多数递减则整体反转（统一为第 1 话在前）
- 图片直连源站；源站防盗链由前端 `referrerpolicy="no-referrer"` + `data-fallback` 兜底

### 6.2 小说：Legado / 阅读 3.0 书源（`legado-*.mjs`）

- 配置存 `reading_sources.config`（jsonb），`engine='legado'`
- **仅支持声明式规则**：`ruleSearch / ruleBookInfo / ruleToc / ruleContent` 的有限字段
- 明确拒绝：`@js:`、`javascript:`、登录、WebView、加密、非 `{{key}}/{{page}}` 模板
- 请求编码仅 UTF-8 / GBK / GB2312 / GB18030；仅 GET/POST
- 导入时逐项校验；不兼容的书源以 `enabled=false` 保存，`config.importError` 记录原因，需修正后重导
- 目录缓存 6 小时、正文缓存 24 小时（`reading_cache`）
- 书源名称/地址去重：同一 `bookSourceUrl` 重复导入更新原记录

### 6.3 影视资料：Cinemeta（`v3-cinemeta.strem.io`）

- 搜索 `GET /catalog/{movie|series}/top/search={q}.json`
- 详情 `GET /meta/{movie|series}/{ttId}.json`
- 海报下载白名单：`images.metahub.space, live.metahub.space, image.tmdb.org, m.media-amazon.com, images.weserv.nl, img1-3/9.doubanio.com`
- 豆瓣海报需 `Referer: https://m.douban.com/` + iPhone UA
- 超时 12 秒；失败 502 `资料源连接失败，请稍后重试`

---

## 7. 性能基线（旧站，本地，4x CPU 降速，3 次中位数）

| 页面 | LCP | CLS | FCP | 请求数 | 传输总量 | JS | CSS |
|---|---|---|---|---|---|---|---|
| `/movie` | 412 ms | **0.6448** | 412 ms | 66 | 10.0 MB | 88 KB | 51 KB |
| `/movie/categories` | 420 ms | 0.3639 | 420 ms | 62 | 8.9 MB | 88 KB | 51 KB |
| `/comic` | 408 ms | 0.6185 | 408 ms | 75 | 746 KB | 88 KB | 51 KB |
| `/novel` | 424 ms | 0.4233 | 424 ms | 250 | 744 KB | 88 KB | 51 KB |

- 静态 CSS 合计 gzip ≈ 49.8 KB（9 个文件），JS 合计 ≈ 88 KB（未 gzip 统计为传输量）
- 首屏图片：`/movie` 传输 9.9 MB（海报未按视口裁剪，`loading=lazy` 但 `fullPage` 截图会触发）
- **CLS 严重超标**（目标 ≤0.02），主要来自骨架 → 内容的布局替换

基线截图：`refactor/baseline/screens/*.png`（1440×900 与 390×844，全页）。

---

## 8. 新站验收映射

| SPEC 章节 | 新站落点 | 验证方式 |
|---|---|---|
| 1 路由 | `packages/shared/src/routes.ts` + `apps/web` 路由 | 每条路径可访问 |
| 2 API | `apps/api/src/routes/*` + `packages/shared/src/api.ts` | 契约测试逐字段比对 |
| 3 页面状态 | `apps/web/src/pages/*` | 截图对比 + 状态枚举测试 |
| 4 交互 | `apps/web/src/features/*` | 手工 + Playwright 交互脚本 |
| 5 数据 | `apps/api/src/db/schema.ts`（Kysely） | 迁移脚本行数/校验和比对 |
| 6 外部源 | `apps/api/src/sources/*` | 契约测试 + 真实源抽样 |
| 7 性能 | — | `refactor/tools/perf.mjs` 前后对比 |

---

## 9. 冲突与偏差记录

| # | 冲突 | 旧站实际 | 处理 |
|---|---|---|---|
| C1 | 需求要求 `/admin` 有效 | 旧站 `/admin` 返回 404，只有 `/admin.html` | 新站让 `/admin` 与 `/admin.html` 都返回后台（需求优先，记录在案） |
| C2 | 需求要求 `/comic/:id`、`/novel/:id` 有效 | 旧站实际是 `/comic/detail/:id` | 新站同时支持 `/comic/:id` 与 `/comic/detail/:id`，`/comic/categories` 等保留字优先 |
| C3 | 需求要求 `/movie/categories` 有效 | 一致 | — |
| C4 | `/api/reading/catalog` 恒为空 | 迁移 010 删除 `comics/novels` 表后不再有本地目录 | 新站保留该接口以兼容，返回空 + `sourceCount` + `warnings` |
| C5 | 影视「收藏」入口存在但无收藏数据 | `/movie/favorites` 可访问，无数据 | 新站保留路由，显示空态 |
| C6 | 后台「拖拽排序」 | 旧站用 ↑↓ 按钮，无拖拽 | 新站保留 ↑↓，并补拖拽（需求 4.8 要求） |
| C7 | `movieDependency` 缓存键含 `order` | 新旧站字段顺序敏感 | 契约测试校验 JSON 字段顺序语义 |
| C8 | 小说「搜索」无翻页 | Legado 源只返回首批 | 新站保持一致，`hasMore:false` |

---

## 10. 覆盖检查表（每个 feature 完成时逐条打勾）

- [ ] 路由：`/movie`、`/movie/categories`、`/movie/history`、`/movie/detail/:id`、`/movie/search`
- [ ] 路由：`/comic`、`/comic/categories`、`/comic/history`、`/comic/favorites`、`/comic/search`、`/comic/:id`、`/comic/detail/:id`
- [ ] 路由：`/novel`、`/novel/categories`、`/novel/history`、`/novel/favorites`、`/novel/search`、`/novel/:id`、`/novel/detail/:id`
- [ ] 路由：`/admin`、`/admin.html`
- [ ] Query：`media/view/q/channel/genre/region/year/language/sort/source` 全部生效并同步 URL
- [ ] API：2.2–2.8 全部端点
- [ ] 状态：3.1–3.9 全部状态
- [ ] 交互：4.1–4.14 全部交互
- [ ] 数据：5.1–5.6 全部表与约束
- [ ] 外部源：6.1–6.3 全部适配规则
