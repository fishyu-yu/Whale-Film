# HTTP 接口

应用没有独立的 REST API 服务：接口是 Next.js Route Handlers（`src/app/api/`），后台写操作是 Server Actions（`src/app/(console)/admin/actions.ts`，不是公开接口）。以下内容来自源码；除 `/api/auth/*` 由 Better Auth 提供外，请求/响应格式以对应的 `route.ts` 为准。所有响应均不应被缓存（`Cache-Control: no-store` 或 `private, no-store`）。

| 方法 | 路径                   | 认证                                 | 说明                                                                                                                                                           |
| ---- | ---------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET  | `/api/health`          | 无                                   | 存活 + 数据库就绪。200 `{"status":"ok"}`；数据库不可达 503 `{"status":"degraded","database":"unreachable"}`                                                    |
| \*   | `/api/auth/*`          | —                                    | Better Auth（注册、登录、登出、会话、admin 插件）。接口见 [Better Auth 文档](https://www.better-auth.com/docs)                                                 |
| POST | `/api/playback`        | 会话（登录用户，未封禁）             | 请求体 `{ titleId, episodeId?, fileId? }`（`fileId` = 用户在播放器里选的来源）。成功返回播放授权（含 `sources[]`），失败返回 `{ error, message }`              |
| GET  | `/api/stream/{token}`  | 播放令牌（HMAC 签名）                | 校验令牌与播放会话后 302 到提供方的短时媒体地址；视频字节不经过本服务                                                                                          |
| GET  | `/api/tvbox/search?q=` | 会话（未封禁），每用户 20 次/分钟    | TVBox 聚合搜索，`application/x-ndjson` 流：每个站点返回一行 `{type:"site",site,items}`（`items` 为目前去重合并后的结果），最后 `{type:"done"}`；中止请求即取消 |
| POST | `/api/tvbox/play`      | 会话，每用户 60 次/分钟              | 请求体 `{ siteId, vodId, line, episode }`（只传索引，播放 ID 由服务端向站点取详情得到）。返回 `{ url, mimeType, expiresAt }`，`url` 为 `/api/stream/{token}`   |
| POST | `/api/progress`        | 会话                                 | 保存观看进度 `{ titleId, episodeId?, positionSec, durationSec? }`，成功 204                                                                                    |
| GET  | `/api/v1/catalog`      | 无                                   | 已发布片库，格式沿用原映集 `catalog.json`（`{ version, curated, items[] }`），另有 `slug`、`url`、`playable`                                                   |
| GET  | `/api/poster/{slug}`   | 无                                   | 为没有授权海报的已发布作品生成 2:3 SVG 封面                                                                                                                    |
| POST | `/api/cron/sync`       | `Authorization: Bearer $CRON_SECRET` | 触发到期来源的同步任务，并刷新到期的 TVBox 配置。`CRON_SECRET` 为空时 503，令牌错误 401，成功返回 `{ staleJobsFailed, tvboxConfigsDue, started[] }`            |

## POST /api/playback

成功（200）：

```json
{
  "url": "/api/stream/<token>",
  "mimeType": "video/mp4",
  "expiresAt": "<ISO 时间>",
  "fileId": "<id>",
  "sessionId": "<id>",
  "support": "native",
  "sources": [{ "fileId": "<id>", "label": "JSON站 · 线路A · HD", "provider": "tvbox", "support": "native" }]
}
```

`sources[]` 是该作品/剧集所有可播放来源（当前来源排第一）；播放器据此显示来源切换。

`support` ∈ `native` | `hls` | `maybe` | `unsupported`。失败响应 `{ "error": "<CODE>", "message": "<中文提示>" }`：

| 错误码                      | HTTP    | 含义                                       |
| --------------------------- | ------- | ------------------------------------------ |
| `MEDIA_NOT_FOUND`           | 404     | 作品没有可播放的已关联文件                 |
| `PROVIDER_UNAVAILABLE`      | 503     | 媒体来源不可用                             |
| `AUTHORIZATION_REQUIRED`    | 401/403 | 未登录、账号被停用，或来源需要授权         |
| `PLAYBACK_UNSUPPORTED`      | 415     | 文件格式浏览器无法播放                     |
| `PLAYBACK_URL_EXPIRED`      | 401     | 令牌或播放会话已过期，播放器会自动重新申请 |
| `CONTENT_RIGHTS_RESTRICTED` | 451     | 作品播放权利受限或已过期                   |
| `invalid_request`           | 400     | 请求体不合法                               |

## 约定

- 令牌 `/api/stream/{token}` 在有效期内等同于播放权限，不要写入日志或分享（默认有效期 `PLAYBACK_TOKEN_TTL_SEC`，4 小时）。
- 本仓库没有 OpenAPI 描述文件，也没有稳定性承诺；`/api/v1/catalog` 是对前端兼容的接口，变更需要在 CHANGELOG 中说明。
- 实现与测试：`src/server/playback.ts`、`playback-core.ts`、`crypto.ts`；`tests/e2e/`；契约：[provider-contract.md](provider-contract.md)。
