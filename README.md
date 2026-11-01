# 映集 · Whale-Film

影视、漫画、小说三类内容的资料站：前后端分离的静态前端（`frontend/`）+ Node.js 24 API 服务（`backend/`）+ PostgreSQL。
**只存资料与图片，不托管视频与漫画页**，播放与阅读都指向来源方。

本机预览：http://127.0.0.1:4321/ （前端开发端口；API 在 4322，正式环境由 `deploy/nginx.conf` 反代）

## 功能

| 模块 | 内容                                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- |
| 前台 | 首页轮播与货架、片库筛选（频道/地区/类型/年份/语言/排序）、实时搜索、详情浮窗、播放历史、账号体系                                 |
| 片库 | 游标分页、组合筛选、中文单字与拼音检索、虚拟滚动无限加载、最近 12 组查询的批次与滚动位置恢复                                      |
| 阅读 | 漫画与小说的统一作品资料、来源管理、章节阅读、换源与进度同步；默认接入 MangaDex、Pepper&Carrot、维基文库、SF 轻小说的公开免费章节 |
| 后台 | 影片维护、货架与轮播配置、账号管理、图片上传与本地化、来源与映射管理                                                             |
| 运维 | 结构化日志、公开缓存分层失效、变更日志、限流、权限分离                                                                            |

## 技术栈

- 前端：原生 HTML/CSS/ES Module，无框架、无构建步骤，`frontend/` 即产物；虚拟滚动与查询缓存自行实现，API 地址由 `frontend/config.js` 统一配置。
- 服务端：Node.js 24（`>=24`），原生 `http`，不依赖 Web 框架；`pg` 连接池、`sharp` 图片处理、`cheerio` 解析、`pinyin-pro` 拼音索引。`backend/` 只提供 `/api`、`/health` 与 `/catalog.json`，不提供静态文件。
- 数据库：PostgreSQL 16+，迁移脚本按版本顺序执行，当前版本 17。
- 存储：本地磁盘或 S3 兼容对象存储 + CDN；上传图片真实解码后转 WebP。

## 目录结构

```
frontend/             静态前端，可直接由 nginx 或任意静态托管
  index.html          前台
  admin.html          管理后台
  users.html          账号管理入口
  app.js / admin.js   前台与后台逻辑
  config.js           API 基地址与 apiFetch 封装
  serve.mjs           本地静态服务与 /api 代理
  static.mjs          静态文件、页面深链与安全头
  assets/             海报与封面素材（内容哈希命名）
backend/              Node.js API 服务
  server.js           HTTP 服务入口（只提供 API）
  lib/                路由、数据库、缓存、鉴权、图片、阅读来源
  migrations/         001–017 数据库迁移
  package.json        后端依赖
scripts/              开发库启动、数据导入、SQLite 迁移、基准脚本
test/                 node:test 用例（数据库、目录、缓存、虚拟列表、阅读来源）
deploy/               生产配置示例、systemd、Nginx、数据库业务权限
docs/                 设计与验证文档
frontend/prototype/   历史静态原型（只读对照）
src/ prisma/          Next.js 产品线（另一条产品线，冻结维护）
```

## 快速开始

前置：Node.js 24、PostgreSQL 16+（本机可用脚本自带的嵌入式实例）。

```powershell
# 1. 安装后端依赖（依赖在 backend 内，含开发依赖）
cd backend
npm ci

# 2. 启动本机开发数据库，生成 .local-postgres/app.env
cd ..
node scripts/dev-postgres.mjs

# 3. 建表与索引
cd backend
npm run db:migrate

# 4. 启动前后端（也可直接 .\启动预览.ps1 一次拉起）
cd ..
node --env-file=.local-postgres/app.env backend/server.js   # API :4322
# 另开终端：
$env:API_TARGET='http://127.0.0.1:4322'; node frontend/serve.mjs   # 前端 :4321
```

macOS / Linux 等价步骤：把第 2 步换成 `node scripts/dev-postgres.mjs`，第 4 步用
`node --env-file=.local-postgres/app.env backend/server.js` 与
`API_TARGET=http://127.0.0.1:4322 node frontend/serve.mjs`。

说明：

- 前端默认同源访问 `/api`，由 `frontend/serve.mjs` 开发代理或 nginx 生产反代转到后端；跨域部署时在页面设置 `<meta name="yingji-api-base">`，并在后端配置 `CORS_ORIGINS`。
- 本机开发 PostgreSQL 只监听 `127.0.0.1:55432`，数据在 `.local-postgres/cluster-data`，连接串在已忽略提交的 `app.env`。Windows 通过英文临时目录联接数据以兼容系统编码，联接丢失时启动脚本会重建。
- 全新空库首次启动必须提供 `BOOTSTRAP_ADMIN_PASSWORD`（12–72 位），默认用户名 `admin`，首次登录强制改密。
- 漫画、小说按需加载来源内容；Any Reader 解析器无需下载 Chromium，安装配置已关闭自动下载。

## 配置

生产配置示例见 [`deploy/app.env.example`](deploy/app.env.example)，关键项：

| 变量                                           | 说明                                         |
| ---------------------------------------------- | -------------------------------------------- |
| `PORT` / `HOST`                                | API 监听端口与地址，默认 `4322` / `0.0.0.0`  |
| `DATABASE_URL`                                 | PostgreSQL 连接串，生产必填                  |
| `SESSION_SECRET`                               | 会话签名密钥，至少 32 位随机字符，生产必填   |
| `PUBLIC_ORIGIN`                                | 对外站点来源，生产必须为 HTTPS，用于同源校验 |
| `CORS_ORIGINS`                                 | 跨域部署时的前端来源列表，逗号分隔；同源留空 |
| `COOKIE_SAMESITE`                              | 跨站 HTTPS 部署设为 `none`，默认 `Lax`       |
| `BOOTSTRAP_ADMIN_PASSWORD`                     | 仅空库初始化使用，不设默认密码               |
| `ASSET_STORAGE` / `S3_*` / `PUBLIC_ASSET_BASE` | 对象存储与 CDN 配置，生产要求启用对象存储    |
| `PG_TLS` / `PG_CA_FILE` / `PG_POOL_MAX`        | 数据库 TLS 与连接池                          |
| `YINGJI_DATA_DIR` / `YINGJI_ASSETS_DIR`        | 本地数据与素材目录；本地存储默认写入前端素材目录 |
| `TRUST_PROXY`                                  | 反向代理信任范围，默认仅回环                 |

## 数据库与迁移

| 迁移                                          | 内容                                                          |
| --------------------------------------------- | ------------------------------------------------------------- |
| `001-postgres.sql`                            | 表结构与索引                                                  |
| `002-cache-scopes.sql`、`003-hot-filters.sql` | 有界变更日志、细分失效触发器、常用筛选索引                    |
| `004-quark.sql`                               | 保留为空迁移（网盘接入已下线）                                |
| `005-reading.sql`、`006-split-media.sql`      | 阅读来源、作品映射、收藏进度；影视/漫画/小说三类作品分表     |
| `008-drop-quark.sql`                          | 移除已下线的网盘凭证表                                        |
| `009`–`017`                                   | 阅读历史、旧媒体表清理、漫画/小说货架与搜索缓存、章节总数与作品快照、目录/正文缓存 |

配套脚本：

- `scripts/migrate-sqlite.mjs`：停写后的 SQLite 一致性快照导入，逐表数量与 SHA-256 校验，失败整笔回滚。
- `scripts/export-postgres-sqlite.mjs`：停写后的回滚导出，保留删除状态与密码版本。
- `scripts/upload-assets.mjs`：把数据库引用的历史图片上传对象存储。
- `scripts/import-*.mjs`：影片、漫画小说与元数据导入。

完整步骤、回滚、权限、TLS、备份与容量边界见 [PostgreSQL 实施与部署说明](docs/postgres-migration.md)。

## 缓存与性能

- 服务端公开缓存最多 512 项 / 64 MiB 序列化数据，列表与详情 60 秒、首页 5 分钟；版本与变更日志每 250 ms 合并校验，同实例提交立即失效。按影片、筛选条件、字典、货架与轮播细分失效，反向代理缓存最多延迟 15 秒。
- 候选集与计数按筛选条件跨排序、页大小及分页模式复用；游标继续绑定排序，保证翻页一致。
- 前端按筛选与排序复用最近 12 组查询，合计最多缓存 200 批（每批 60 部）/ 32 MiB；虚拟列表复用未变化的卡片 DOM，列数变化时保持可见影片位置。
- “美国＋科幻”的精选/最新排序走两个部分索引，其余组合沿用通用候选集路径。实测见 [缓存与组合筛选优化](docs/缓存与组合筛选优化.md)。

## 测试

```powershell
# 需要 TEST_DATABASE_URL 或 DATABASE_URL，测试账号需有 CREATEDB 权限
node --env-file=.local-postgres/app.env --test test/*.test.mjs

# 无数据库依赖的回归测试
node --test test/virtual-grid.test.mjs
node --test test/reading-pepper-source.test.mjs
```

测试会在目标 PostgreSQL 实例上自动创建并删除独立数据库，**不要给生产业务账号授予 CREATEDB**。用例覆盖目录查询与筛选、公开缓存失效、迁移与回滚、虚拟列表锚定、阅读来源解析与阅读服务。

性能基准：`docs/benchmarks/postgres-catalog.mjs`，结果为本机数据库查询基准，不代表百万级并发承载能力。

## 部署

`deploy/` 提供生产配置示例、systemd 单元、Nginx HTTPS 与公开缓存配置、数据库业务权限脚本（`permissions.sql`）。前后端分离后有两个进程：

- `yingji.service`：`backend/server.js`，API 监听 `127.0.0.1:4322`。
- `yingji-web.service`：`frontend/serve.mjs`，静态站点监听 `127.0.0.1:4321`。
- `deploy/nginx.conf`：静态与页面走 `4321`，`/api/`、`/health/`、`/catalog.json` 走 `4322`；公开 GET 接口保留边缘缓存。

上线顺序：迁移 → 权限收紧 → 启动 API → 启动前端 → 验证缓存与登录。漫画小说来源与换源说明见 [漫画小说接入](docs/漫画小说接入.md)。

## 协作规范

分支模型、提交信息、钩子、评审与发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。首次克隆后执行：

```bash
git config core.hooksPath .githooks
```

## 上游与许可

页面样式复用 [Abyss](https://github.com/AumGupta/abyss-jellyfin)，许可证保存在 `frontend/vendor/abyss/LICENSE`；影片资料与图片来源链接保留在作品详情中。仓库许可见 [LICENSE](LICENSE)。

Next.js 产品线（根层 `src/`、`prisma/` 与根 `package.json`）的说明保留在 [README.zh-CN.md](README.zh-CN.md) 与 `docs/internal/`，该线冻结维护，仅接受安全与构建修复。`frontend/prototype/` 是原静态站原型，只读对照。
