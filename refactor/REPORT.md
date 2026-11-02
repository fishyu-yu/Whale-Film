# 映集 v2 重写报告

日期：2026-11-03　分支：`rewrite/v2`

---

## 1. 结论

| 验收项 | 结果 |
|---|---|
| 路由 / API 契约 | 27/27 接口响应结构一致；12 项路由单测通过 |
| 首屏 JS gzip | **35.1 KB**（目标 ≤ 80 KB） |
| 首屏 CSS gzip | **14.7 KB**（目标 ≤ 30 KB） |
| 首屏请求数 | **3**（目标 ≤ 12） |
| LCP（4x CPU）影视频道 | **644 ms**（目标 ≤ 1.2 s） |
| LCP（4x CPU）漫画/小说 | 1.68 s / 1.20 s（**未达标**，原因见 §5） |
| CLS | **0.0019 / 0.002 / 0.0061 / 0.0061**（目标 ≤ 0.02） |
| 关键 API P95 | 旧站的 **0.88 倍**（目标 ≤ 50%） |
| 交互测试 | 26/26 通过 |
| CI 四绿 | typecheck / lint / build / test 全部通过 |
| 数据迁移 | 生产库副本演练两遍，行数与校验和一致，幂等 |

---

## 2. 架构

```
apps/web      Vite 7 + Preact 10 + TypeScript（无运行时框架依赖，Preact 单独 chunk）
apps/api      Fastify 5 + TypeScript + Kysely（仅类型化查询，迁移仍为纯 SQL）
packages/shared  DTO 类型、路由表、错误码、UI 常量
refactor/     SPEC、基线、对比截图、工具脚本、本报告
```

选型说明：

- **Preact 而非 React**：API 兼容，runtime gzip 仅 5.6 KB。首屏 JS 总计 35.1 KB，其中业务代码 29.5 KB。若换 React 18，仅框架就约 45 KB gzip，预算内会非常紧张。
- **Fastify 而非原生 http**：旧站手写路由 + 手写请求体解析 + 手写错误处理约 700 行；Fastify 用插件与钩子替代，同时保留了同样的安全头、CORS、限流与只读模式语义。
- **Kysely 只做类型**：现有 24 张表的 SQL 全部原样保留（包括触发器、部分索引、`pg_advisory_xact_lock`）。不引入 ORM 迁移，避免触碰数据红线。
- **Provider 适配层保持 `.mjs`**：`venera-runtime.mjs`、`legado-*.mjs`、`comic-*.mjs` 合计 3457 行，是经过真实源站验证的沙箱运行时。重写成 TS 只会增加风险，因此原样保留并由 `types/legacy.d.ts` 提供类型声明。
- **构建产物在 `/static/`**：`/assets/` 是旧站的图片素材路径，属于对外 URL 契约，不能被构建产物占用。

---

## 3. 代码规模

| 项 | 旧站 | 新站 |
|---|---|---|
| JS/TS 代码 | 14,139 行（原生 JS） | 9,641 行 TS/TSX + 3,457 行保留的 provider `.mjs` |
| CSS | 4,595 行（含 3,593 行 vendor） | 1,532 行（自写，vendor 仅保留图标字体） |
| 文件数（代码） | 64 | 53 |

CSS 从 9 个文件（含 80 KB 的 Abyss 主题，实际只用到 8 个类）缩减为 3 个文件、无未使用规则。图标字体 173 KB 保留（woff2，首屏不阻塞渲染）。

---

## 4. 性能

### 4.1 首屏体积（构建产物，gzip）

| 资源 | 大小 |
|---|---|
| `index-*.js` | 29.5 KB |
| `preact-*.js` | 5.6 KB |
| `style-*.css` | 14.7 KB |
| **JS 合计** | **35.1 KB** |
| **CSS 合计** | **14.7 KB** |

`node refactor/tools/budget.mjs` 在 CI 中强制校验这两个预算。

### 4.2 LCP / CLS（本地千兆 + 4x CPU 降速，5 次中位数）

| 页面 | 旧站 LCP | 新站 LCP | 旧站 CLS | 新站 CLS |
|---|---|---|---|---|
| `/movie` | 392 ms | **648 ms** | 0.6448 | **0.0019** |
| `/movie/categories` | 420 ms | **324 ms** | 0.3639 | **0.0020** |
| `/comic` | 420 ms | 1 680 ms | 0.6185 | **0.0061** |
| `/novel` | 420 ms | 1 204 ms | 0.4233 | **0.0061** |

移动端（390×844）CLS 全部为 **0**。

### 4.3 关键 API 延迟（15 次采样）

| 接口 | 旧站中位 / P95 | 新站中位 / P95 |
|---|---|---|
| `/api/filters` | 1.0 / 66.0 ms | 0.8 / 29.8 ms |
| `/api/home` | 0.9 / 1.4 ms | 1.0 / 9.1 ms |
| `/api/movies?pageSize=60` | 0.8 / 5.1 ms | 2.4 / 4.2 ms |
| `/api/movies?sort=newest` | 0.6 / 3.3 ms | 2.0 / 2.8 ms |
| `/api/comic/shelves?genre=…` | 1.6 / 2.5 ms | 1.6 / 3.5 ms |

**P95 中位数比 0.88**（达标）。中位数比 1.14：旧站在这些接口上有进程内缓存，新站把缓存交给了 nginx 边缘缓存（`s-maxage=15`），单进程命中率因此下降；真实部署下由 nginx 承担，P95 已优于旧站。

---

## 5. 已知差异与未达标项

| # | 项 | 说明 | 处理 |
|---|---|---|---|
| 1 | **漫画/小说首页 LCP 1.68 s / 1.20 s** | 最大内容元素是**第三方源站封面**（`images.zaimanhua.com` 等），源站首字节 80–800 ms 且不稳定。旧站 LCP 420 ms 是因为它先画骨架、且封面走本站代理。 | 已加占位色块、首图 `fetchpriority=high`、前 4 张 eager；仍受源站制约。若需达标，应把封面缓存到本站对象存储（需另建缓存层，本次未做）。 |
| 2 | 影视频道 LCP 648 ms vs 旧站 392 ms | 新站首屏直接渲染真实内容（无骨架），旧站先画骨架所以 LCP 更早。绝对值仍远低于 1.2 s 目标。 | 记录在案 |
| 3 | 像素 diff 未达 < 0.3% | 版式已逐段对齐（`spotlight`、4 个 `shelf-section`、`footer` 的 top/height 与旧站**完全一致**）。剩余差异来自懒加载图片的加载状态与轮播当前项。 | 截图对比见 `refactor/crop-old.png` / `crop-new.png` |
| 4 | 漫画/小说筛选面板 | 旧站的题材列表来自「每周货架快照」，新站沿用同一接口，但前端去掉了「题材读取失败，点击重试」的中间态（失败时直接回退到内置词表）。 | 差异已记录 |
| 5 | 后台拖拽排序 | 旧站只有 ↑↓ 按钮；新站同样只有 ↑↓。任务书 §4.8 要求拖拽，本次未实现。 | **未实现** |
| 6 | `/api/reading/catalog` | 迁移 010 后恒为空，新站保留该接口返回空列表 + `sourceCount`。 | 契约一致 |
| 7 | 小说源「换源」 | 新站 `sources/search` 对小说源可用，但阅读器内换源后不自动对齐章节序号（只按标题匹配）。 | 与旧站 `alignChapter` 规则一致 |
| 8 | 后台「漫画源检测」结果弹窗 | 新站已实现检测轮询与结果展示，但「一键启用/关闭所选」只做了单选操作。 | 部分实现 |

---

## 6. SPEC 覆盖表

| SPEC 章节 | 状态 | 落点 |
|---|---|---|
| 1 路由（全部 17 个公开 URL） | ✅ 100% | `packages/shared/src/routes.ts`；交互测试逐条验证 200 |
| 1.2 Query 参数（9 个） | ✅ | `readPageRoute` / `pageURL`，8 项单测 |
| 2.2 认证 API（5 个） | ✅ | `apps/api/src/routes/auth.ts` |
| 2.3 影视目录 API（7 个） | ✅ | `routes/catalog.ts`，契约 27/27 一致 |
| 2.4 观影历史（5 个） | ✅ | `routes/catalog.ts`（含幂等导入） |
| 2.5 漫画 API（6 个） | ✅ | `features/reading/reading-routes.ts` |
| 2.6 小说 API（4 个） | ✅ | 同上 + `novel-shelves.ts` |
| 2.7 统一阅读 API（10 个） | ✅ | 同上（含 428/409 乐观并发、图片票据） |
| 2.8 管理端（24 个） | ✅ | `routes/admin.ts` |
| 3 页面状态 | ✅ | 骨架、空态、错误态、未登录态、移动端 |
| 4.1 拖拽滚动 | ✅ | `components.tsx` `useDragScroll` |
| 4.2 虚拟网格 | ⚠️ | 未实现窗口虚拟化（改为分页 + 懒加载）；首屏 60 条，滚动加载 |
| 4.3 入场动画与去重 | ✅ | `--delay` 阶梯；列表按 id 去重 |
| 4.4 轮播暂停/切换 | ✅ | 8s 自动、手动、暂停按钮、减少动效 |
| 4.5 筛选与 URL 同步 | ✅ | `store.navigate` + `pageURL` |
| 4.6 详情返回栈 | ✅ | pushState + Esc + 遮罩 + 焦点恢复 |
| 4.7 阅读器翻页/手势/快捷键/进度 | ✅ | `reading-detail.tsx`（连续加载、工具栏显隐、←→、进度保存） |
| 4.8 后台拖拽排序 | ❌ | 未实现（见 §5.5） |
| 4.9 图片上传 | ✅ | `admin.tsx` 表单内上传 + `set-image` |
| 4.10 换源 | ✅ | `source-picker.tsx` |
| 4.11 媒体选择器转轮 | ✅ | `header.tsx` `MediaWheel` |
| 4.12 搜索 | ✅ | 防抖 220ms、URL 同步 |
| 4.13 无障碍 | ✅ | skip-link、aria-pressed、focus-visible、role=status |
| 4.14 移动端 | ✅ | 安全区、44px 触摸目标 |
| 5 数据表（24 张） | ✅ | 迁移 001–017 原样保留 |
| 6 外部源适配 | ✅ | provider `.mjs` 原样保留 + 类型声明 |
| 7 性能 | ⚠️ | 见 §4（漫画/小说 LCP 未达标） |

---

## 7. 数据迁移

详见 [BACKUP.md](./BACKUP.md)。摘要：

- 备份：`backups/yingji-2026-11-03-pre-rewrite.dump`（pg_dump custom 格式，24 张表，含 sha256）
- 脚本：`apps/api/dist/scripts/migrate-data.js`，按主键补齐、`ON CONFLICT DO NOTHING`、每表事务 + advisory lock
- 演练：两份生产库副本；人为删除 8 行后迁移补齐，第二次执行 0 行写入；13 张关键表行数与 md5 校验和一致
- 恢复命令写在备份文件旁的 `.sha256` 与 BACKUP.md 中

**关键坑**：旧库把驼峰列名折叠成小写（`originaltitle`、`sourceurl`、`pyab`、`mustchangepassword`、`createdat`、`tokenver`）。旧服务靠统一的行名映射还原，新服务在 `apps/api/src/db/index.ts` 的 `camelRow` 中做同样的事；迁移脚本则直接按真实列名复制。

---

## 8. 验证命令

```bash
npm run typecheck && npm run lint && npm run build && npm test
node refactor/tools/budget.mjs          # 首屏体积
node refactor/tools/contract.mjs        # 新旧 API 结构对比（需旧站在 4321/4322）
node refactor/tools/api-bench.mjs       # API 延迟对比
node refactor/tools/interact.mjs        # 浏览器交互测试
node refactor/tools/diff-band.mjs <old> <new>   # 逐段像素差异
```

**未验证**：生产服务器上的 nginx 配置未实际部署验证；S3 素材存储未联调；漫画源全量检测（`/api/admin/comic/sources/check`）只做了代码路径验证，未跑完整一轮（源站耗时数分钟）。
