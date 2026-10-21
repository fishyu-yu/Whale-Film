# 映集 · 电影资料站

静态前端与 Node.js 24 后端，主数据库已完整改为 PostgreSQL。影片只存资料与图片，不托管视频文件。

## 本次完成

- 影片、账号、货架、轮播、观影记录全部使用 PostgreSQL；生产依赖中已移除 SQLite。
- 异步连接池、参数化查询、事务回滚、外键清理、跨实例权限校验与登录注册限流。
- 游标分页与组合筛选；中文单字、双字、长词及拼音使用字符数组 GIN 索引。
- 前台改为虚拟滚动，底部自动加载，移除前台翻页和首页货架分组按钮。接口仍分批返回数据。
- 前端按筛选和排序复用最近 12 组查询，切回时恢复已加载批次和滚动位置；查询创建 60 秒后再次进入会重新读取。所有查询合计最多缓存 200 批（每批 60 部）/32 MiB 序列化数据，优先保护视口和焦点所需批次。
- 虚拟列表复用未变化的卡片 DOM，列数变化时保持可见影片位置；隐藏片库会取消请求，加载失败可重试，恢复联网后自动继续。观影历史单独失效，内容未变化的同步不会重置列表。
- 服务端公开缓存最多 512 项、64 MiB 序列化数据，列表/详情 60 秒、首页 5 分钟；版本与变更日志每 250 ms 合并校验一次，同实例提交立即校验。按影片、筛选条件、字典、货架和轮播细分失效；反向代理缓存最多延迟 15 秒。
- “美国＋科幻”的精选/最新排序增加两个部分索引，避免对全部匹配资料排序；其他组合沿用通用候选集路径。实现与同库百万条对照见 [缓存与组合筛选优化](docs/缓存与组合筛选优化.md)。
- 服务端候选集与计数按筛选条件跨排序、页大小及分页模式复用；游标继续绑定排序。搜索框和筛选箭头均可反复点击展开、收回筛选，保留已选条件。
- 新密码至少 12 位，浏览器使用 HttpOnly 会话 Cookie；改密、重置、退出会使旧会话失效。已有密码可继续登录。
- 管理后台新增“夸克网盘”：多来源扫码登录、换号、连接验证、解除绑定、指定根目录和目录分页浏览。凭证在服务端加密保存，使用时刷新令牌；接入方式与部署配置见 [夸克后台接入](docs/夸克后台接入.md)。
- 上传图片真实解码、限制像素与体积、转换 WebP；支持 S3 兼容对象存储及 CDN。生产要求配置对象存储。
- 生产环境要求显式会话密钥、HTTPS 来源、数据库连接；没有固定默认管理员密码。

## 本机运行

当前工作区已经迁入 PostgreSQL，本地预览地址为 http://127.0.0.1:4321/ 。

后续启动：

~~~powershell
node scripts/dev-postgres.mjs
.\启动预览.ps1
~~~

本机开发 PostgreSQL 仅监听 127.0.0.1:55432。数据持久化在项目 .local-postgres/cluster-data，连接信息在忽略提交的 .local-postgres/app.env；Windows 通过英文临时目录联接访问数据，以兼容系统编码。临时联接丢失时启动脚本会重建，实际数据仍在项目目录。云端应使用独立持久化 PostgreSQL。

新开发环境先在 dist 执行 npm ci（包含开发依赖），设置 DATABASE_URL，再执行 npm run db:migrate。全新空库首次启动必须提供 BOOTSTRAP_ADMIN_PASSWORD（12–72 位），默认用户名 admin，首次登录需要改密。

## 迁移与云端部署

完整步骤、回滚、权限、TLS、对象存储、备份和容量边界见 [PostgreSQL 实施与部署说明](docs/postgres-migration.md)。

- dist/migrations/001-postgres.sql：表结构及索引。
- dist/migrations/002-cache-scopes.sql、003-hot-filters.sql：有界变更日志、细分失效触发器和常用筛选索引。004-quark.sql 增加夸克来源与扫码会话；迁移器按版本执行，当前版本 4。
- scripts/migrate-sqlite.mjs：停写后的 SQLite 一致性快照导入，逐表数量和 SHA-256 校验，失败整笔回滚。
- scripts/export-postgres-sqlite.mjs：停写后的回滚导出，保留删除状态和密码版本。
- scripts/upload-assets.mjs：将数据库引用的历史图片上传对象存储。
- deploy/：生产配置示例、systemd 服务、Nginx HTTPS 与公开缓存、数据库业务权限。

## 测试

测试会在 TEST_DATABASE_URL（或 DATABASE_URL）所在 PostgreSQL 实例自动创建、删除独立数据库，需要该测试账号有 CREATEDB 权限。禁止把生产业务账号授予该权限。

~~~powershell
node --env-file=.local-postgres/app.env --test test/*.test.mjs
~~~

筛选缓存和虚拟列表的 10 项回归测试也可独立运行：`node --test test/virtual-grid.test.mjs`，无需数据库。实现与浏览器验证见 [筛选缓存与虚拟滚动完善](docs/筛选缓存与虚拟滚动完善.md)。

筛选与服务端缓存新增 8 项回归测试：`node --env-file=.local-postgres/app.env --test test/catalog-filters.test.mjs`。覆盖多维组合、五种排序、完整翻页、空/2000/2001 条候选、并发复用、独立 TTL 及写入失效；全套共 62 项通过。详情见 [缓存与组合筛选优化](docs/缓存与组合筛选优化.md#跨排序复用与筛选覆盖补充)。

性能脚本：docs/benchmarks/postgres-catalog.mjs。结果是本机数据库查询基准，不代表一百万用户同时在线的承载能力。

## 上游

页面复用 [Abyss](https://github.com/AumGupta/abyss-jellyfin) 的开源样式，许可证保存在 dist/vendor/abyss/LICENSE。影片资料与图片来源链接保留在作品详情中。
