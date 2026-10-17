# 许可证合规说明

## 1. 核查方法

1. 直接依赖：逐个读取 `node_modules/<pkg>/LICENSE*` 原文与 `package.json` 的 `license` 字段（不依赖 GitHub 页面标签；例如 GitHub API 对 Video.js 与 hls.js 显示 `NOASSERTION`，原文实为 Apache-2.0）。
2. 全部运行时依赖：`npm run license:check`（`scripts/license-check.mjs`）以 `package-lock.json` 为准，排除 `dev` / `devOptional` / `peer` 条目，按 SPDX 表达式检查许可证是否在允许列表中，未在列表中的必须是下文“已评审例外”，否则 CI 失败。
3. 声明文件：`node scripts/generate-notices.mjs` 生成 `THIRD_PARTY_NOTICES.md`（每个运行时包的版本、许可证、版权行、仓库）与 `docs/THIRD_PARTY_LICENSES.md`（每种许可证的原文）。

最近一次结果（2026-10-17）：474 个运行时条目（去重后 257 个包），MIT 178、Apache-2.0 57、ISC 5、BSD-3-Clause 1、0BSD 1，以及下列已评审例外。

## 2. 允许的许可证

MIT、ISC、Apache-2.0、BSD-2-Clause、BSD-3-Clause、0BSD、BlueOak-1.0.0、Unlicense、CC0-1.0、Python-2.0。这些许可证允许商业使用，义务主要是保留版权与许可声明；Apache-2.0 另需保留 NOTICE 文件（当前运行时依赖均未附带 NOTICE 文件）并标明修改（本项目未修改任何第三方包）。

## 3. 已评审例外

| 组件                                                              | 许可证                                              | 来源                                   | 评估                                                                                            | 义务与措施                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@img/sharp-libvips-*`、`@img/sharp-win32-*`、`@img/sharp-wasm32` | LGPL-3.0-or-later（libvips），sharp 本身 Apache-2.0 | Next.js 的可选依赖 `sharp`（图片优化） | 以未修改的独立动态库形式使用；CineFlow 不链接修改后的 libvips，也不使用 `next/image` 的优化功能 | 分发 Docker 镜像时保留包内 LICENSE（随 `node_modules` 一起复制）；在 THIRD_PARTY_NOTICES 中列出；libvips 源码可从 https://github.com/libvips/libvips 获取，用户可替换该动态库。若希望完全移除，可在构建时排除 `sharp`（`npm ci --omit=optional` 后需验证构建）。 |
| `caniuse-lite`                                                    | CC-BY-4.0                                           | Next.js 构建依赖（浏览器兼容数据）     | 数据库而非程序代码                                                                              | 在 THIRD_PARTY_NOTICES 中署名（© Alexis Deveria 及贡献者）                                                                                                                                                                                                       |

开发期工具中还存在 MPL-2.0（lightningcss，Tailwind 构建）与 EPL-2.0（elkjs，Prisma Studio）等，它们只在开发与构建时使用，不随生产镜像分发，按各自许可证使用即可，无额外分发义务。

## 4. Copyleft 与网络服务义务评估

| 许可证      | 是否在本项目中       | 评估                                                                                                                                                                                                                                                                                                                                                                              |
| ----------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AGPL-3.0    | **否**               | OpenList（AGPL-3.0）未被引入。即便以独立容器部署 AGPL 软件并经网络向用户提供服务，若修改了该软件，仍需向网络用户提供对应源码；我们不假定“独立容器即可免除义务”，因此直接不引入。                                                                                                                                                                                                  |
| GPL-3.0     | 是（**本项目自身**） | 项目以 GPL-3.0-only 发布（许可证随映集前端仓库引入，所有者确认用于整个项目）。所有运行时依赖均为与 GPLv3 兼容的许可证（MIT、ISC、BSD、Apache-2.0、0BSD 等）。GPL-3.0 不限制商业运营；以网站形式提供服务不构成“分发”，不触发源码提供义务（与 AGPL 不同）；分发软件或 Docker 镜像时需附带源码或书面要约并保留许可证。Jellyfin、MoviePilot、Stremio、Kyoo 未被引入，也未复制其代码。 |
| LGPL-3.0    | 是（libvips，见上）  | 未修改、动态加载，满足 LGPL 第 4 节条件。                                                                                                                                                                                                                                                                                                                                         |
| MPL-2.0     | 仅开发工具           | 未修改，不分发。                                                                                                                                                                                                                                                                                                                                                                  |
| CC BY-NC-SA | **否**               | LunaTV 未被引入。                                                                                                                                                                                                                                                                                                                                                                 |

## 5. 项目内复制的第三方代码

| 代码                                  | 许可证                  | 处理                                                                                                                     |
| ------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| shadcn/ui 组件（`src/components/ui`） | MIT © shadcn            | 由官方 CLI 生成；MIT 署名见 docs/OPEN_SOURCE_ATTRIBUTION.md、/open-source 页面与 THIRD_PARTY_NOTICES                     |
| Better Auth 生成的 Prisma 模型        | MIT                     | 在 `prisma/schema.prisma` 中注明来源                                                                                     |
| Abyss 主题 CSS（`src/styles/abyss/`） | MIT © 2026 Om Gupta     | 随映集前端引入（上游快照 2f80917，移除远程字体导入）；保留 LICENSE，页脚与 /open-source 署名，全文见 THIRD_PARTY_NOTICES |
| Material Icons Round 字体             | Apache-2.0 © Google     | 来自 npm material-icons@1.13.12；署名见 THIRD_PARTY_NOTICES                                                              |
| 映集前端（Whale-Film）                | GPL-3.0，站点所有者自有 | Git 合并保留历史；原型保存在 `frontend/prototype/`                                                                       |

## 6. 媒体与元数据

- 演示视频全部为知识共享许可的开放电影（CC BY 2.5 / 3.0 / 4.0、CC BY-SA 3.0），许可证读取自 Wikimedia Commons 文件元数据，署名展示在 /credits、详情页与播放页。CineFlow 不下载、不转码、不修改这些文件，因此不产生 CC BY-SA 的相同方式共享义务（未制作演绎作品）。
- Mux 托管的 HLS 测试流仅用于演示 HLS 播放，内容为 Big Buck Bunny（CC BY 3.0）。
- 演示作品的简介为 CineFlow 自行撰写，封面为自动生成。
- **映集片库（54 部）**：海报、背景图与片名 Logo（`public/media/`）及资料整理自 TMDB、Cinemeta、TVmaze、Wikipedia。站点所有者声明已获得这些图片的使用授权（2026-10-17 确认）；本文档仅记录该声明，未独立核实。资料来源链接保存在每部作品的 `sourceUrl` 并在详情页展示；/credits 页面注明“本站使用了 TMDB 的资料，但未获得 TMDB 的认可或认证”。TMDB API 条款规定商业使用需另行签约、缓存不超过 6 个月；Wikipedia 文本为 CC BY-SA。运营前请运营方按各来源条款确认。
- **TMDB API 集成**（`src/server/metadata/`，2026-10-17）：服务端用 `fetch` 调用 TMDB API v3，没有使用第三方 SDK，也没有复制 TMDB 的代码。依据 TMDB API 使用条款（2026-10-17 读取）：商业使用需另行签署书面协议并可能收费；必须展示 TMDB 标识（不得比本站标识更醒目）与“未获 TMDB 认可或认证”声明；缓存不超过 6 个月；不得把 TMDB 当作图片托管。对应实现：`TMDB_COMMERCIAL_LICENSE_CONFIRMED` 未设置时生产环境拒绝调用；/credits 展示声明与运营方提供的官方标识（`TMDB_ATTRIBUTION_LOGO`）；超过 6 个月未更新的资料在后台提示；导入时默认不使用 TMDB 图片，需要管理员确认图片授权后才启用。**截至本次提交，没有使用真实 TMDB 令牌做过任何调用**，全部为契约 Mock 测试。
- **TMDB 数据许可、夸克网盘接入许可、影视作品播放版权是三项独立的权利**，分别处理：元数据由提供方状态控制，网盘由 Provider 能力与 `AUTHORIZATION_REQUIRED` 状态控制，播放版权由作品的“播放权利”（`rightsStatus`、`rightsExpiresAt`）控制。
- **open-movies 元数据提供方**：内置的 Blender 开放电影资料，简介由 CineFlow 撰写，事实（导演、国家）来自公开信息，无第三方图片。

## 7. 本项目自身的许可证

根目录 `LICENSE` 为 GNU GPL v3（`package.json`：`GPL-3.0-only`），由所有者于 2026-10-17 选定。新增依赖必须与 GPLv3 兼容。

## 8. 发布前检查清单

- [ ] `npm run license:check` 通过
- [ ] 重新生成 `THIRD_PARTY_NOTICES.md` 与 `docs/THIRD_PARTY_LICENSES.md`
- [ ] 新增直接依赖已登记到 docs/DEPENDENCIES.md
- [ ] /open-source 与 /credits 页面信息与实际一致
- [ ] 新增媒体内容具备分发授权并填写了版权说明
