# 开源来源标注（Open Source Attribution）

CineFlow 不是第三方项目的 Fork；前台界面来自站点所有者自己的映集前端仓库（fishyu-yu/Whale-Film，所有者自有，早期以 GPL-3.0 发布），已合并并保留历史。下列开源项目以官方软件包、CLI 生成代码、适配器或随前端引入的样式文件方式被使用。所有版权归各自的权利人所有。完整依赖与许可证文本见 `THIRD_PARTY_NOTICES.md` 与 `docs/THIRD_PARTY_LICENSES.md`。

## 构成应用核心的项目

| 项目                                                                             | 版权声明（摘自 LICENSE）                                                                 | 许可证     | 在 CineFlow 中的作用                                 |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------- |
| [Next.js](https://github.com/vercel/next.js)                                     | Copyright (c) 2025 Vercel, Inc.                                                          | MIT        | 应用框架、路由、服务端渲染、Server Actions           |
| [React](https://github.com/facebook/react)                                       | Copyright (c) Meta Platforms, Inc. and affiliates.                                       | MIT        | UI                                                   |
| [Better Auth](https://github.com/better-auth/better-auth)                        | Copyright (c) 2024 - present, Bereket Engida                                             | MIT        | 注册登录、会话、密码哈希、角色与封禁、登录限流       |
| [Video.js 10](https://github.com/videojs/video.js)                               | Copyright 2025-present Video.js contributors                                             | Apache-2.0 | 播放器、播放控制界面                                 |
| [hls.js](https://github.com/video-dev/hls.js)                                    | Copyright (c) 2017 Dailymotion；Copyright (c) 2013-2015 Brightcove                       | Apache-2.0 | HLS 播放（经 Video.js 适配器）                       |
| [Prisma ORM](https://github.com/prisma/orm)                                      | Prisma（Apache-2.0 LICENSE 未包含版权行）                                                | Apache-2.0 | 数据访问、迁移                                       |
| [node-postgres](https://github.com/brianc/node-postgres)                         | Copyright (c) 2010 - 2021 Brian Carlson                                                  | MIT        | PostgreSQL 驱动                                      |
| [shadcn/ui](https://github.com/shadcn-ui/ui)                                     | Copyright (c) 2023 shadcn                                                                | MIT        | `src/components/ui` 中的组件（CLI 生成，未修改）     |
| [Radix UI](https://github.com/radix-ui/primitives)                               | Copyright (c) 2022 WorkOS                                                                | MIT        | 无障碍交互组件                                       |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)                      | Copyright (c) Tailwind Labs, Inc.                                                        | MIT        | 样式                                                 |
| [AWS SDK for JavaScript v3](https://github.com/aws/aws-sdk-js-v3)                | AWS SDK for JavaScript Team (Amazon)                                                     | Apache-2.0 | S3 兼容存储 Provider                                 |
| [@ctrl/video-filename-parser](https://github.com/scttcper/video-filename-parser) | Copyright (c) Scott Cooper                                                               | MIT        | 文件名识别                                           |
| [Zod](https://github.com/colinhacks/zod)                                         | Copyright (c) 2025 Colin McDonnell                                                       | MIT        | 校验                                                 |
| [pino](https://github.com/pinojs/pino)                                           | Copyright (c) 2016-present Matteo Collina, David Mark Clements and the Pino contributors | MIT        | 日志                                                 |
| [Abyss](https://github.com/AumGupta/abyss-jellyfin)                              | Copyright (c) 2026 Om Gupta                                                              | MIT        | 前台视觉主题与 Spotlight 结构（`src/styles/abyss/`） |
| [Material Icons](https://github.com/google/material-design-icons)                | Google（经 npm material-icons 1.13.12）                                                  | Apache-2.0 | 前台图标字体                                         |
| [Lucide](https://github.com/lucide-icons/lucide)                                 | Copyright (c) 2026 Lucide Icons and Contributors                                         | ISC        | 图标                                                 |

## 演示内容

| 作品                     | 权利人                                                             | 许可证                            |
| ------------------------ | ------------------------------------------------------------------ | --------------------------------- |
| Big Buck Bunny (2008)    | Blender Foundation                                                 | CC BY 3.0                         |
| Sintel (2010)            | Blender Foundation                                                 | CC BY 3.0                         |
| Tears of Steel (2012)    | Blender Foundation                                                 | CC BY 3.0                         |
| Elephants Dream (2006)   | Orange Open Movie Team / Blender Foundation                        | CC BY 2.5                         |
| Spring (2019)            | Andy Goralczyk / Blender Foundation                                | CC BY 4.0                         |
| Cosmos Laundromat (2015) | Blender Foundation                                                 | CC BY-SA 3.0                      |
| Caminandes 1–3           | Pablo Vazquez, Beorn Leonard, Francesco Siddi / Blender Foundation | E1、E3 CC BY 3.0；E2 CC BY-SA 3.0 |

文件托管于 Wikimedia Commons；HLS 测试流托管于 test-streams.mux.dev。每个文件的出处页面记录在 `src/server/providers/demo-files.ts`，并在站点 /credits 页面展示。

## 哪些是 CineFlow 自行开发的

见 README.md 的“代码来源”一节。

## 设计参考（未复制源码）

| 项目                                                                                                | 版权声明（摘自 LICENSE） | 许可证 | 使用方式                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------- | ------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [FlyTV](https://github.com/LanLanff/FlyTV)（分析的提交 `807a915880fb3f6131153743ae5081a65d1fd0a5`） | Copyright (c) 2026 FlyTV | MIT    | **没有复制源文件。** `src/server/tvbox/` 按 FlyTV 的 `VodConfig.java`、`SiteService.java`、`XmlResult.java`、`Spiders.java`、`SearchStream.java` 及 `host/Host.java` 的行为契约（配置字段、HTTP 站点请求形态、苹果 CMS XML 字段、`$$$`/`#`/`$` 分隔规则、Spider 宿主 `/load` `/call`）用 TypeScript 重新实现。相关文件头部注明出处。详见 [docs/internal/tvbox-architecture.md](internal/tvbox-architecture.md)。 |

FlyTV 的 MIT 许可证要求在复制或实质性使用其代码时保留版权与许可声明；本仓库未复制其代码，此处仍登记出处，若日后移植其源文件，必须在该文件中保留以下声明：

> MIT License — Copyright (c) 2026 FlyTV — Permission is hereby granted, free of charge, to any person obtaining a copy of this software … (full text: https://github.com/LanLanff/FlyTV/blob/807a915880fb3f6131153743ae5081a65d1fd0a5/LICENSE)
