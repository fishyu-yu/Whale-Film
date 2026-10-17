# 任务清单

状态：✅ 完成并验证　🟡 已实现但未完全验证　⛔ 受外部授权限制　⬜ 未开始

## 已完成（v0.1.0）

- ✅ 开源方案调研与选型报告（docs/open-source-evaluation.md）
- ✅ Next.js 16 + TypeScript + Tailwind + shadcn/ui 工程，Prisma 7 + PostgreSQL 迁移
- ✅ Better Auth：注册、登录、退出、会话、管理员角色、封禁、生产环境登录限流
- ✅ 前台：首页（主推、继续观看、最新、电影、剧集、动漫横排）、电影 / 剧集 / 动漫列表、搜索与筛选（类型、年份、排序）、详情页、季集选择、收藏、观看历史、响应式布局
- ✅ 播放：Video.js 10，MP4/WebM 与 HLS（hls.js）、断点续播、进度上报、下一集、播放失败提示与重试、授权过期自动重新申请
- ✅ 播放授权：HMAC 短时令牌 + 302 到提供方，视频字节不经过服务器
- ✅ Provider 架构：统一契约、注册表、凭证加密、DemoProvider、S3Provider、QuarkProvider 扩展点
- ✅ 后台：概览、作品 CRUD 与季集管理、发布 / 下架、文件索引与映射、媒体来源配置 / 验证 / 断开、同步任务、用户管理、操作日志
- ✅ 同步与自动匹配（文件名解析，未知作品生成草稿）
- ✅ /about、/open-source、/credits 页面；许可证检查脚本、THIRD_PARTY_NOTICES 生成
- ✅ 测试：41 个单元 / 契约测试；12 个 Playwright 端到端测试（dev 服务器 + 本地 Prisma Postgres 通过；生产 standalone 构建 + 真实 PostgreSQL 17 连续两轮通过）
- ✅ GitHub Actions：格式、lint、类型检查、单元测试、许可证、依赖审计、构建 + E2E、Docker 构建
- 🟡 Docker Compose（Postgres + migrate + app + Caddy HTTPS）：已编写；开发机无 Docker，未在本机运行 `docker compose up`
- 🟡 S3Provider：契约测试通过（mock SDK）；未连接真实存储桶验证

## 已完成（v0.2.0，映集前端合并）

- ✅ 合并 fishyu-yu/Whale-Film（保留 Git 历史），项目许可证改为 GPL-3.0-only
- ✅ 映集界面改写为 Next.js 页面：Spotlight 首页与横排、片库筛选 / 排序 / 实时搜索、详情弹窗（拦截路由）、观影历史、收藏、登录注册、播放页、关于 / 开源组件 / 资料来源
- ✅ 前台与后台分为两个根布局，映集 CSS 原样保留，适配写在 bridge.css
- ✅ 数据模型新增国家、语言、导演、Logo、精选排序、首页轮播、资料来源、外部 ID；种子导入 54 部映集片库
- ✅ 后台作品表单支持新字段与站内图片路径
- ✅ `/api/v1/catalog`（原 catalog.json 格式）与 `/api/poster/[slug]` 自动生成封面
- ✅ 测试：50 个单元测试；16 个端到端测试在 dev 服务器与生产 standalone 构建（本地 Prisma Postgres，连续两轮）上通过
- ✅ 修复：`prisma dev` 空闲连接被关闭导致的 P1017（`DATABASE_IDLE_TIMEOUT_MS`）；E2E 清理现在会验证测试作品已删除

## 受外部授权限制

- ⛔ QuarkProvider：需要夸克官方的开放平台授权与正式 API 文档（服务器访问、在线播放、多用户共享、商业分发、公众访问五项均需书面确认）。在此之前保持 UNSUPPORTED。
- ⛔ TMDB 元数据：商业使用需与 TMDB 另行签约；接入时需展示其标识与免责声明、缓存不超过 6 个月。

## 待办

- ⬜ 为映集片库 54 部作品上传有授权的片源（目前只有资料与图片）
- ⬜ 运营前由运营方确认 TMDB / Cinemeta / TVmaze / Wikipedia 资料与图片的使用条款
- ⬜ 首页轮播顺序独立于精选排序（原前端为固定的 heroTitles 列表）
- ⬜ 用真实 S3 兼容存储（如 Cloudflare R2）做端到端验证，并补充 CORS 配置示例
- ⬜ 在目标服务器上执行 `docker compose up` 的首次部署验证
- ⬜ 邮箱验证与找回密码（Better Auth 支持，需要配置邮件发送服务）
- ⬜ 字幕（WebVTT）文件关联与播放
- ⬜ 后台批量操作（批量发布、批量映射）与分页
- ⬜ 同步任务改为可恢复的队列（当前在进程内执行，进程重启会中断正在运行的任务；重新触发即可）
- ⬜ 可选的合规元数据来源（例如 Wikidata，CC0）
- ⬜ 管理员上传海报（需要对象存储与授权确认）
- ⬜ 国际化（当前界面为简体中文）
