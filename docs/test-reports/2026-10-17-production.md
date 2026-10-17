# 生产构建与运行测试报告（2026-10-17）

结论：生产页面滚轮失效已复现并修复，最终本地生产构建、54 项单元测试及 standalone 完整 19 项端到端测试全部通过。另发现 9 项问题，详见下表。

**修复轮次更新（同日）：** QA-02 至 QA-09 已在 `fix/production-scrolling` 分支逐项修复并提交；QA-01 已在 `claude/whale-film-tmdb-quark-7ac38f` 分支修复，本分支不重复实现。修复后默认 `npm run lint` 通过，71 项单元测试通过，重新构建的 standalone 完整 20 项端到端测试全部通过。各项状态、提交与验证方式见“修复状态”一节；未验证的部分在同节列出。

## 环境与边界

- Windows，Node.js 24.20，Next.js 16.4.2，Chrome 154.0.8037.98。
- 使用已有的 Prisma 开发数据库：PGlite（PostgreSQL 17.5 wasm），不是独立运行的真实 PostgreSQL 服务。应用连接池临时设为 1，以适应该数据库的连接限制。
- 分别检查 `npm start` 与 `.next/standalone/server.js` 的生产运行结果。数据库操作仅针对本地测试数据；删除剧集的专项复现通过事务回滚，未连接线上环境。
- 未验证 Docker Compose 实际启动、真实 PostgreSQL、真实私有 S3、线上域名和反向代理、负载与性能。以下“生产”均指本地生产构建模式，不能代替线上验收。

## 已执行的验证

| 检查                                    | 结果与说明                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 初始生产构建、TypeScript、格式检查      | 均通过                                                                                                                                        |
| 单元测试                                | 54 项通过                                                                                                                                     |
| 许可证检查                              | 474 项依赖通过                                                                                                                                |
| 运行时依赖安全审计                      | `npm audit --omit=dev --audit-level=high` 返回 0 项漏洞                                                                                       |
| 默认 `npm run lint`                     | 失败，8,010 个问题；扫描包含 `.claude` 下的工作树产物，不能记为通过                                                                           |
| 排除 `.claude/**`、`tmp/**` 的源码 lint | 通过；默认检查入口仍需修正                                                                                                                    |
| 滚动修复前的 `npm start` 端到端测试     | 原有 18 项通过，未覆盖真实滚轮行为                                                                                                            |
| 滚动修复前的 standalone 端到端测试      | 原有 18 项通过                                                                                                                                |
| 浏览器补充检查                          | 健康检查 200；匿名播放、进度接口 401；篡改播放令牌 403；未知路由 404；安全响应头存在；390 / 768 / 1440 像素片库无横向溢出；未记录页面脚本异常 |
| standalone 补充检查                     | 首页、片库、健康检查、目录接口与所需静态资源返回 200；连续错误登录得到 401、401、401、429                                                     |
| 滚动修复后的构建、类型检查              | 已执行通过                                                                                                                                    |
| 滚动修复后的真实滚轮专项                | 1 项通过：页面、横向筛选、弹窗内部、背景锁定及关闭后的滚动恢复                                                                                |
| 最终 standalone 完整回归                | **19 项全部通过，1.4 分钟，无跳过**；包含新增滚轮回归                                                                                         |

基础记录：[构建日志](../../tmp/production-qa-20261017/build-elevated.log)、[首次端到端日志](../../tmp/production-qa-20261017/e2e.log)、[standalone 端到端日志](../../tmp/production-qa-20261017/standalone-e2e.log)、[浏览器结果](../../tmp/production-qa-20261017/browser-smoke.json)、[standalone 结果](../../tmp/production-qa-20261017/standalone-smoke.json)。

## 本次已修复：生产页面滚轮失效

生产 HTML 先加载包含 `app.css` 的 CSS 块，再加载包含 `spotlight.css` 的 CSS 块。后者的 `body { height:100vh; overflow:hidden }` 覆盖了前者的自动高度和滚动设置。首页、片库和登录页的构建产物存在相同顺序；应用没有注册拦截滚轮的事件处理器。

在 [bridge.css](../../src/styles/site/bridge.css) 添加优先级更高的 `html body` 高度与滚动规则，同时使用 `html:has(dialog:modal)` 在原生模态弹窗打开期间锁定根页面。原有受保护样式文件保持不变。[viewer.spec.ts](../../tests/e2e/viewer.spec.ts) 增加真实 `mouse.wheel` 回归，覆盖页面纵向滚动、筛选横向滚动、弹窗滚动与关闭恢复。

证据：[修复前 CSS 顺序](../../tmp/production-qa-20261017/scroll-css-baseline.json)、[修复后浏览器样式](../../tmp/production-qa-20261017/wheel-cascade-fixed.log)、[最终滚轮专项日志](../../tmp/production-qa-20261017/wheel-final.log)、[最终完整回归日志](../../tmp/production-qa-20261017/final-e2e.log)。专项与完整回归均通过。早期弹窗滚动断言失败经检查属于 Chromium 在连续独立滚动动作之间保留手势目标；测试在这些动作之间等待 500 ms 后通过。

## 修复状态（2026-10-17 修复轮次）

| 编号  | 状态                                                | 提交      | 修复内容与验证                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | --------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 滚轮  | 已提交                                              | `d281c20` | 上文的 `bridge.css` 修复与真实滚轮回归测试，内容未改。                                                                                                                                                                                                                                                                                                                                                                  |
| QA-01 | 已在 `claude/whale-film-tmdb-quark-7ac38f` 分支修复 | —         | 该分支的 `listFiles` 按游标完整分页，并且只在完整列举后才标记缺失。本分支不改动该逻辑，`s3.ts` 只改布尔解析一行，以便两个分支干净合并（已用 `git merge-tree` 确认无冲突）。本轮未在该分支上复验。                                                                                                                                                                                                                       |
| QA-02 | 已修复                                              | `b1fad6e` | Compose 改为分项传入 `DATABASE_HOST/PORT/USER/PASSWORD/NAME`，由新增的 `src/server/database-url.ts` 逐项 URL 编码后供应用、种子脚本和 Prisma CLI 使用；设置了 `DATABASE_URL` 时仍以它为准。单元测试覆盖含 `/`、`@`、`:`、`%`、`?`、`#`、空格和中文的密码往返解析。对比验证：拼接的 URL 使 `prisma migrate status` 报 P1013（URL 无效），编码后进入连接阶段（P1001，端口不存在）。                                       |
| QA-03 | 已修复                                              | `51b8f14` | `safeNext` 拒绝 C0/C1 控制字符和反斜杠，再按占位源解析并要求同源，返回规范化路径。新增单元用例（`\n`、`\r\n`、`\t`、`\0`、DEL、U+0085、反斜杠）与端到端用例；端到端用例不发登录请求，不占用限流额度。                                                                                                                                                                                                                   |
| QA-04 | 已修复                                              | `949032a` | `listTitles` 先取所有匹配作品的排序字段，按原有 zh-CN 规则排序后取前 500 个 id，再按该顺序取卡片数据。新增单元测试用内存查询模拟 501 条（第 501 条年份最新）；用旧实现运行该测试失败，新实现通过。                                                                                                                                                                                                                      |
| QA-05 | 已修复                                              | `670ce1a` | 删除集或季时，在同一事务内将相关文件的 `titleId`、`episodeId` 均置空，审计记录解除映射的文件数。单元测试（模拟数据库）确认事务内容；[验证脚本](../../tmp/production-qa-20261017/episode-unmap-verify.ts)在本地 PGlite 中执行相同 Prisma 操作后回滚：文件解除映射、详情不再计为可播放、可被自动匹配，残留夹具 0 条（[输出](../../tmp/production-qa-20261017/episode-unmap-verify.log)）。本地库中原有此类孤立映射 0 条。 |
| QA-06 | 已修复                                              | `1724de9` | `forcePathStyle` 只接受布尔值和字符串 `"true"`/`"false"`，其他值报错。新增配置契约测试；用旧 schema 运行该测试，3 项中 2 项失败。                                                                                                                                                                                                                                                                                       |
| QA-07 | 已修复透传；覆盖风险仍需运维处理                    | `7c62a05` | Compose 将 `SEED_WHALE_CATALOG` 传给 `migrate`（默认仍为 `true`），部署文档和 `.env.example` 说明首次导入后应设为 `false`。种子脚本仍会无条件更新已有作品，本轮未改。                                                                                                                                                                                                                                                   |
| QA-08 | 已修复                                              | `df90dfa` | `CustomYear` 在 URL 中的年份变化时同步显示值。片库端到端用例增加：自填 2021 后选预设 2010，输入框为 2010；重置筛选后为空。                                                                                                                                                                                                                                                                                              |
| QA-09 | 已修复                                              | `c86177b` | ESLint 全局忽略与 `.prettierignore` 增加 `.claude`、`tmp`。默认 `npm run lint` 0 个问题。                                                                                                                                                                                                                                                                                                                               |

每个提交前均执行 `npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check` 并通过。全部修复完成后重新执行生产构建（通过），在 `.next/standalone/server.js` 上运行完整端到端测试：**20 项全部通过，1.6 分钟，无跳过**（[日志](../../tmp/production-qa-20261017/fixes-e2e.log)、[构建日志](../../tmp/production-qa-20261017/build-fixes.log)）。

本轮未验证：

- 未运行 `docker compose`（开发机无 Docker）。Compose 文件只用 js-yaml 解析并核对了 `migrate`、`app` 合并后的环境变量；真实 PostgreSQL 容器中的连接未验证。
- 新增的端到端用例（QA-03、QA-08）只在修复后的构建上运行，未在修复前的构建上确认会失败；QA-03 的旧行为由单元测试逻辑覆盖。
- QA-06：此前在后台填写 `false` 而保存为 `true` 的已有来源不会自动纠正，需在后台重新保存。本地库未检查此类来源。
- QA-05 与 `claude/whale-film-tmdb-quark-7ac38f` 合并后，删除集或季时还应把 `matchStatus` 置为 `NEEDS_REVIEW`（该字段只在那个分支上存在，做法同其 `deleteTitle`）。本分支未处理。
- 条件性风险 1（私有 S3 的 HLS 分片授权）未处理。风险 2（重启后的同步恢复）由 `claude/whale-film-tmdb-quark-7ac38f` 分支处理，本轮未验证。
- 端到端测试新建了 3 个测试账户，未清理：本地库现为 81 个用户、61 部作品（测试前 78 / 61）。

## 已确认的问题（原始记录）

| 编号  | 优先级 | 问题、复现与影响                                                                                                                                                                                                                  | 代码依据与建议                                                                                                                                                                                                                                                                    |
| ----- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QA-01 | P1     | **S3 枚举达到 10,000 个视频后静默截断。** 使用真实提供方与同步函数、内存 S3 / DB 模拟 11,000 个现存对象，仅请求 10 / 11 页，随后将仍存在的 1,000 个对象标记缺失，导致作品不可播放。                                               | [s3.ts](../../src/server/providers/s3.ts) 的 `MAX_LIST` / 分页循环；[sync-core.ts](../../src/server/sync-core.ts) 的缺失判定。应完整分页，或在列表不完整时禁止缺失判定。                                                                                                          |
| QA-02 | P1     | **数据库密码直接拼接 URL，合法密码可使部署失败。** 安装依赖中的 PostgreSQL URL 解析器对合成密码 `abc/def` 抛出 `Invalid URL`，对 `abc%def` 抛出 `URI malformed`。文档推荐的 base64 密码可能包含 `/`。                             | [docker-compose.yml](../../docker-compose.yml) 的两个 `DATABASE_URL`；[deployment.md](../deployment.md)。应编码 URL 密码，或分别传递连接参数；编码后往返解析已验证。                                                                                                              |
| QA-03 | P2     | **登录跳转允许控制字符绕过站内地址限制。** 浏览器使用 `next` 值 `"/\n/redirect-proof.invalid"`，登录后实际跳转到外部源。该地址通过本地浏览器拦截返回测试页面，未访问外部服务器。可被用于登录后的钓鱼跳转。                        | [auth-messages.ts](../../src/lib/auth-messages.ts) 的 `safeNext` 仅检查字面前缀；[auth-form.tsx](../../src/components/whale/auth-form.tsx) 将结果交给路由。应拒绝控制字符，并对规范化后的 URL 验证同源。                                                                          |
| QA-04 | P2     | **片库先截取 500 条，再排序，作品被隐藏且排序不准确。** 真实查询函数配合确定性 Prisma 模拟，501 条已发布作品中最新年份为 2100 的第 501 条被丢弃，页面“最新”首项仍为 2020。                                                        | [catalog.ts](../../src/server/catalog.ts) 的 `listTitles` 使用 `take:500`，没有数据库 `orderBy`，随后内存排序。应在数据库排序并提供分页。                                                                                                                                         |
| QA-05 | P2     | **删除集或季后留下无法自动修复的媒体映射。** 本地数据库事务复现：删除前后 `titleId` 都存在，`episodeId` 变为 null；详情仍统计 1 个可播放文件，但可播放集数为 0，自动匹配也不会选中该文件。                                        | [schema.prisma](../../prisma/schema.prisma) 的媒体文件集关联使用 `SetNull`；[admin/actions.ts](<../../src/app/(console)/admin/actions.ts>) 的删除操作未清理 `titleId`；[sync-core.ts](../../src/server/sync-core.ts) 只匹配两个关联均为空的文件。应在删除事务中同步解除对应映射。 |
| QA-06 | P2     | **S3 的字符串 `"false"` 被转换为 `true`。** 直接调用实际 schema，`forcePathStyle:"false"` 的结果为 true。后台表单传递字符串，因此显式填写 false 会启用相反的寻址方式，部分存储服务可能连接失败。                                  | [s3.ts](../../src/server/providers/s3.ts) 使用 `z.coerce.boolean()`；[admin/actions.ts](<../../src/app/(console)/admin/actions.ts>) 的 `readSourceForm`。应显式解析布尔字符串。                                                                                                   |
| QA-07 | P2     | **Docker 忽略关闭映集目录种子的配置，升级可能覆盖后台编辑。** `.env.example` 提供 `SEED_WHALE_CATALOG=false`，Compose 未传入；镜像排除了 `.env`。迁移任务运行种子时默认导入，并无条件更新已有作品的简介、图片、推荐及排序等字段。 | [docker-compose.yml](../../docker-compose.yml)、[Dockerfile](../../Dockerfile)、[seed.ts](../../prisma/seed.ts)。代码路径已确认，未实际运行 Docker。应透传开关，并避免常规升级覆盖人工编辑的数据。                                                                                |
| QA-08 | P3     | **自定年份显示与实际筛选条件不一致。** 浏览器先填 2021，再选择 2010，输入框仍为 2021；清空筛选回到 `/library` 后仍显示 2021。用户可能误判当前筛选。                                                                               | [filter-panel.tsx](../../src/components/whale/filter-panel.tsx) 的 `CustomYear` 只在首次渲染时从属性初始化 state。应在 URL / 当前筛选条件变化时同步显示值。                                                                                                                       |
| QA-09 | P2     | **默认 lint 扫描本地工具产物，项目规定的检查命令失败。** `.claude` 工作树造成 8,010 个 lint 问题；显式排除 `.claude/**` 与 `tmp/**` 后通过。Git 忽略不等于 ESLint 忽略。                                                          | [eslint.config.mjs](../../eslint.config.mjs) 的 `globalIgnores` 未包含这些目录。应在默认入口中忽略工具和临时产物。                                                                                                                                                                |

复现资料：

- QA-01、QA-02、QA-06：[脚本](../../tmp/production-qa-20261017/production-repros.mjs)、[输出](../../tmp/production-qa-20261017/production-repros.log)。全为合成数据，无数据库或网络访问。
- QA-03、QA-08：[浏览器脚本](../../tmp/production-qa-20261017/browser-smoke.mjs)、[结果](../../tmp/production-qa-20261017/browser-smoke.json)、[年份截图](../../tmp/production-qa-20261017/custom-year-preset.png)。
- QA-04：[脚本](../../tmp/production-qa-20261017/catalog-limit-repro.cjs)、[输出](../../tmp/production-qa-20261017/catalog-limit-repro.log)。使用真实源码函数和内存查询模拟。
- QA-05：[脚本](../../tmp/production-qa-20261017/episode-orphan-repro.cjs)、[输出](../../tmp/production-qa-20261017/episode-orphan-repro.log)。本地事务已 `ROLLBACK`，残留夹具 0 条。

## 条件性风险与未完成验证

1. **私有 S3 的 HLS 分片未授权。** [s3.ts](../../src/server/providers/s3.ts) 仅签名播放列表对象；流接口直接重定向。使用实际 AWS SDK 在本地生成签名后，解析相对分片地址不包含 `X-Amz-Signature`。对于私有桶中的普通相对分片、子列表或密钥，预计出现 403；CORS 无法代替对象授权。未连接真实 S3，需使用授权的私有 HLS 测试素材验收，并设计分片授权方案。
2. **同步任务缺乏进程重启后的恢复。** [admin/actions.ts](<../../src/app/(console)/admin/actions.ts>) 发现 `QUEUED/RUNNING` 任务即拒绝新任务，但实际工作只存在于当前进程的 `after()` 回调。同步期间进程退出可能留下永久阻塞的任务。此为静态代码风险，未实际中断同步进程；需增加超时、租约或启动恢复机制并专项测试。

`tmp/production-qa-20261017` 为 Git 忽略的本地证据目录，不会随本报告自动进入版本控制；报告供审阅时需另行保留所需证据。最终回归后已清理本轮新增测试账户，3 个测试文件映射已还原，用户和作品数量恢复为测试前的 78 / 61，见 [cleanup.json](../../tmp/production-qa-20261017/cleanup.json)。演示来源同步记录和管理操作审计记录保留。未修改 `.env`、依赖或受保护的原始样式。最终本地 standalone 服务仍在 `http://localhost:3000`，可刷新复验滚轮行为。
