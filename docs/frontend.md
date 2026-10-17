# 映集前端（Whale-Film）与 CineFlow 的整合

前台界面来自 [fishyu-yu/Whale-Film](https://github.com/fishyu-yu/Whale-Film)（基于 Abyss 主题的静态站），已合并到本仓库（保留其 Git 历史），并改写为 Next.js 页面。原静态原型保存在 `frontend/prototype/` 供对照，原 README 见 `frontend/README.md`。

## 目录与职责

| 位置                                                   | 内容                                              | 规则                                            |
| ------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| `src/styles/abyss/`                                    | Abyss 主题 CSS（MIT）、图标字体、LICENSE          | **按原样保留**（已排除在 Prettier 之外）        |
| `src/styles/site/app.css`、`catalog.css`、`cinema.css` | 映集样式                                          | **按原样保留**；更新时直接替换文件              |
| `src/styles/site/bridge.css`                           | Next.js 适配与新增页面样式                        | CineFlow 自行维护                               |
| `src/components/whale/`                                | 前台 React 组件（与原 `app.js` 函数一一对应）     | 沿用原 HTML 结构、class 与 id                   |
| `src/app/(site)/`                                      | 前台路由（根布局只加载映集样式）                  |                                                 |
| `src/app/(console)/`                                   | 管理后台 `/admin`（根布局加载 Tailwind / shadcn） | 两套根布局互不影响；跨越时 Next.js 自动整页加载 |
| `public/media/`                                        | 海报、背景图、片名 Logo                           | 由站点所有者提供并声明已获授权                  |
| `prisma/whale-catalog.json`                            | 原 `catalog.json`，种子脚本导入数据库             | 以数据库为准；后台可编辑                        |

原静态页依赖 `<body>` 上的 `cinema-home` / `subpage` 类切换布局。改写后首页渲染一个 `<span class="page-home" hidden>` 标记，`bridge.css` 用 `body:has(.page-home)` 复现这些规则，因此原 CSS 无需修改。

## 原功能与新实现对照

| 原 `app.js`                                | 现在                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `?view=discover` 首页、`renderHero()` 轮播 | `/`，`components/whale/spotlight.tsx`（8 秒轮播、暂停、减少动态时默认暂停）                       |
| 横排 `renderShelves()`、`drag-scroll.js`   | `shelf.tsx`、`scroll-row.tsx`、`drag-scroll.tsx`；新增“电影”横排                                  |
| `?view=categories` 片库与筛选              | `/library?channel=&region=&genre=&year=&language=&sort=&q=`（参数名不变，服务端筛选）             |
| 实时搜索、`/` 快捷键、Esc                  | `search-box.tsx`（输入即筛选，防抖 250ms）                                                        |
| `#movie=` 详情弹窗 `renderDetail()`        | `/title/[slug]`：站内点击时以 `<dialog>` 弹出（拦截路由 `@modal/(.)title`），直接访问时为独立卡片 |
| “播放功能即将上线”提示                     | 有片源时进入 `/watch/[slug]`（Video.js 播放器）；没有片源时按钮禁用并提示                         |
| localStorage 观影历史、标记看过            | 账户内的播放进度（自动记录、跨设备）：`/history`，支持单条移除与清空                              |
| “登录功能暂未开放”                         | `/login`、`/register`（Better Auth），右上角账户菜单                                              |
| —                                          | 收藏 `/favorites`、选集列表、继续播放、资料来源与版权说明                                         |

## 给前端继续开发的接口

| 接口                     | 说明                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/catalog`    | 已发布作品，格式与原 `catalog.json` 相同（`{version, curated, items[]}`），每项额外包含 `slug`、`url`（详情地址）、`playable`（是否有片源） |
| `GET /api/poster/[slug]` | 没有海报的作品自动生成 2:3 SVG 封面；`items[].poster` 已经指向它                                                                            |
| `POST /api/playback`     | 登录用户申请播放授权，返回短时播放地址（播放器使用）                                                                                        |
| `POST /api/progress`     | 上报播放进度                                                                                                                                |
| `/api/auth/*`            | Better Auth（会话：`GET /api/auth/get-session`）                                                                                            |

## 修改前端的建议流程

1. 视觉调整优先改 `bridge.css`；需要替换原样式时，整体替换 `src/styles/site/*.css` 并保持类名。
2. 新增区块在 `src/components/whale/` 建组件，沿用原 class / id，避免引入 Tailwind（前台根布局不加载 Tailwind）。
3. 读取会话或数据库的组件必须放在 `<Suspense>` 内（Cache Components）；`usePathname()` / `useSearchParams()` 同理。
4. 新的作品字段：先加 Prisma 字段与迁移，再在 `cardSelect`（`src/server/catalog.ts`）、`toCatalogItem`（`catalog-filters.ts`）与后台表单中补充。
5. 改动后运行 `npm run test:e2e`（`tests/e2e/viewer.spec.ts` 覆盖首页、片库、详情弹窗、播放、收藏与历史）。

## 尚未实现 / 可改进

- 详情弹窗中“下一部精选”的键盘切换、海报加载动画等原静态页细节，未逐一核对。
- 首页轮播的顺序取“精选排序”，与原 `heroTitles` 列表的顺序不同（后台可调整排序与“首页轮播”开关）。
- 手机端筛选面板沿用原设计（默认展开、点击空白处收起），会覆盖第一行海报。
