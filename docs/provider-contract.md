# Provider 契约

CineFlow 有两类 Provider，彼此独立：

- **媒体 Provider**（`src/server/providers/`）：列出视频文件、签发浏览器可播放的地址。
- **元数据 Provider**（`src/server/metadata/`）：名称、简介、演职员、图片、季集。见文末。

更新元数据不会影响文件关联；文件不可用也不会删除作品资料。

## 媒体 Provider 接口

定义在 `src/server/providers/types.ts`，注册在 `src/server/providers/registry.ts`，契约测试在 `src/server/providers/__tests__/contract.test.ts`。

```ts
interface MediaProvider {
  getCapabilities(): ProviderCapabilities;
  validateConnection(): Promise<ConnectionResult>;
  listFiles(options?: { path?: string; recursive?: boolean; cursor?: string; pageSize?: number }): Promise<FilePage>;
  getFileInfo(key: string): Promise<ProviderFile | null>;
  getPlaybackSource(key: string, options: { ttlSec: number }): Promise<PlaybackSource>;
  disconnect(): Promise<void>;
}
type FilePage = { files: ProviderFile[]; nextCursor?: string | null };
type ProviderFile = { key; name; path; size?; mimeType?; modifiedAt?; folderId? };
```

| 方法                 | 约定                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getCapabilities`    | 同步返回能力：`supported`、`listFiles`、`playback`（只有浏览器能直接播放的地址才算，分享页、下载页不算）、`expiringUrls`、`requiresCredentials`、`authorization`（`none` / `credentials` / `oauth`）、`authorizationRequired`、`note`。`supported=false` 时后台禁用同步。 |
| `validateConnection` | 不抛异常；返回 `{ ok: true }` 或 `{ ok: false, message, unsupported?, authorizationRequired? }`。结果写入 `MediaSource.status`（CONNECTED / ERROR / UNSUPPORTED / AUTHORIZATION_REQUIRED）。                                                                              |
| `listFiles`          | **分页**：每次返回一页与不透明的 `nextCursor`，最后一页为空。只返回视频文件；`key` 在该来源内稳定唯一（Remote File ID）；`path` 为相对根目录、以 `/` 分隔的路径；`folderId` 为所在目录 ID 或前缀；必须遵守 `rootPath`。                                                   |
| `getFileInfo`        | 不存在或越界返回 `null`。                                                                                                                                                                                                                                                 |
| `getPlaybackSource`  | 返回浏览器可直接访问的 URL 与 MIME 类型；若 URL 会过期需给出 `expiresAt`，且有效期不超过 `ttlSec`；越界或不存在抛 `ProviderError("NOT_FOUND")`。                                                                                                                          |
| `disconnect`         | 释放连接或撤销令牌；可重复调用。                                                                                                                                                                                                                                          |

错误统一使用 `ProviderError(message, code)`，`code` ∈ `NOT_FOUND | UNSUPPORTED | AUTH | AUTHORIZATION_REQUIRED | UPSTREAM | CONFIG`。同步只对 `UPSTREAM`（以及非 ProviderError 的网络错误）重试。

前端与后台只使用统一的文件结构 `MediaFileInfo`（providerType、connectionId、remoteFileId、name、size、mimeType、path、folderId、available、lastSyncedAt），不直接接触各网盘的专有字段。

### Provider 定义

```ts
interface ProviderDefinition<C, S> {
  id: string; // 存入 MediaSource.provider
  displayName: string;
  description: string;
  capabilities: ProviderCapabilities;
  fields: ProviderField[]; // 后台表单字段；secret=true 的字段加密存储、只写不读
  configSchema: ZodType<C>; // 非敏感配置
  secretsSchema: ZodType<S>; // 凭证（AES-256-GCM 加密存储，从不返回浏览器）
  oauth?: ProviderOAuth<S>; // 仅用于有官方、已公开文档的 OAuth 授权流程
  create(ctx: { config: C; secrets: S; rootPath: string }): MediaProvider;
}
```

不得让管理员在普通表单中提交网盘账户密码或浏览器 Cookie。需要用户授权的网盘应实现 `oauth`（授权地址、授权码换令牌、撤销），令牌作为 secrets 加密保存。

## 同步

`src/server/sync-core.ts`：逐页 upsert（按 `sourceId + fileKey` 去重），每页提交后保存游标与心跳；单页失败按退避重试 3 次，仍失败则任务 FAILED 并保留游标，可在后台“从断点继续”；超过 10 分钟没有心跳的任务视为中断。只有完整扫描结束后，才把本轮未出现的文件标记为不可用（`missing`，界面显示 UNAVAILABLE）。不会删除作品、剧集或文件关联。定时同步见 `docs/deployment.md`。

## 已实现的媒体 Provider

| id      | 状态                                             | 说明                                                                                                                                                                                                              |
| ------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo`  | 可用                                             | 公开的开放电影与 HLS 测试流（含一个故意失效的文件用于测试错误处理）。无需凭证。                                                                                                                                   |
| `s3`    | 可用（契约测试通过；未对真实存储桶做端到端验证） | AWS SDK v3；`HeadBucket` 验证、`ListObjectsV2` 分页（ContinuationToken 即游标，无总数上限）、`HeadObject`、预签名 `GetObject`。适用于 AWS S3、Cloudflare R2、Backblaze B2 等。HLS 跨域播放需要在存储桶配置 CORS。 |
| `quark` | 非官方，可用（未用真实账号验证）                 | 扫码登录，见下。                                                                                                                                                                                                  |

## QuarkProvider（非官方，扫码登录）

仓库所有者决定启用夸克网盘的**非官方**接入，这与本项目原先的“只接入官方授权接口”规则（见 `AGENTS.md` 第 3 条）不一致；规则待所有者后续修订。实现要点：

- 协议：夸克 TV 端的私有接口（`src/server/providers/quark-client.ts`），使用该客户端内置的 client id 与签名密钥并模拟设备参数；代码为自行编写，未复制 OpenList（AGPL）源码。
- 登录：后台来源详情页“扫码登录”，用夸克 App 扫码确认；授权码经第三方中转服务换取令牌，默认 `http://api.extscreen.com/quarkdrive`（明文 HTTP，对方能看到授权码与刷新令牌），可用环境变量 `QUARK_TOKEN_API` 改为自建中转。
- 凭证：`deviceId` 与 `refreshToken` 加密保存（AES-256-GCM）；刷新令牌每次轮换后自动写回数据库。
- 播放：夸克只有 4K 档是可直接播放的渐进式 mp4，其余档位是 HLS（m3u8）。优先选 mp4，没有 mp4 才选 HLS（`super` 优先），再失败回退原文件下载地址；地址有效期未知，按不超过 10 分钟处理。夸克 CDN 对带 `Referer` 的请求返回 403（防盗链），浏览器直连会报“格式错误”，所以该来源声明 `proxyPlayback`：`/api/stream/<token>` 由服务器带 Range 转发视频字节（不转发 Referer 与 Cookie）；HLS 播放列表会被改写，分片、密钥与子列表都改为 `?u=<地址>&s=<签名>` 经本路由转发，只有我们签过名的地址才会被转发（`src/server/hls-relay.ts`），**视频流量会经过你的服务器**，要计入带宽。
- 已验证（2026-10-18，本地、真实账号）：扫码登录、列目录（404 个文件）、令牌轮换写回数据库、转码 mp4 在浏览器中播放（4K，约 1400 秒的剧集）。未验证：下载回退路径、mkv 原文件、长时间播放中途地址过期。
- **未验证**：只有模拟 HTTP 的单元测试；二维码获取已在本地确认，但扫码确认、令牌交换、列目录与播放均未用真实账号验证。接口随时可能失效或被夸克限制，使用可能违反夸克服务条款，账号风险自负。

## 新增媒体 Provider 的步骤

1. 在 `src/server/providers/<id>.ts` 实现 `ProviderDefinition`，优先使用官方 SDK。
2. 加入 `registry.ts` 的 `PROVIDERS`。
3. 在契约测试中为其增加用例（可用官方 mock 库模拟 SDK），包括分页与错误映射。
4. 更新本文档、docs/DEPENDENCIES.md 与许可证清单。

## 元数据 Provider

定义在 `src/server/metadata/types.ts`，注册在 `src/server/metadata/registry.ts`。

```ts
interface MetadataProvider {
  id: string; // 存入 Title.metadataProvider
  status(): MetadataStatus; // READY / DEVELOPMENT / NOT_CONFIGURED / BLOCKED_BY_EXTERNAL_AUTHORIZATION
  search(q: { query?; kind?: "movie" | "tv" | "all"; year?; id?; page? }): Promise<SearchPage>;
  getTitle(ref: { kind; id }): Promise<MetadataTitle>;
  getSeason(ref, season, opts?): Promise<MetadataSeason>;
}
```

| id            | 说明                                                                                                                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tmdb`        | TMDB API v3，服务端 `fetch` + Zod，Bearer 令牌。zh-CN 优先，按字段回退（`TMDB_FALLBACK_LANGUAGES`），不伪造翻译；401 / 404 / 429（遵守 Retry-After）/ 5xx 映射与重试；Configuration API 图片尺寸。 |
| `tvmaze`      | TVmaze API：仅剧集，免费无密钥，英文，CC BY-SA（需署名）。含季集。                                                                                                                                 |
| `wikidata`    | Wikidata + 维基百科：电影与剧集，免费无密钥，数据 CC0 / 摘要 CC BY-SA，有中文标签；**没有季集**。限流（429）时自动退避重试。                                                                       |
| `omdb`        | OMDb API：IMDb 派生数据，英文，需要 API 密钥（后台设置）；免费密钥约每天 1000 次，商用需付费套餐。                                                                                                 |
| `open-movies` | 内置的 Blender 开放电影资料，无需外部授权，用于跑通与测试完整链路。                                                                                                                                |

上述三个备用来源与 TMDB 一样在后台“元数据”页配置，可单独停用。

### 自动匹配

同步（及“自动匹配”按钮、定时同步）之后，目录里匹配不上的文件会按“已有作品 → TMDB → TVmaze → Wikidata → OMDb → 开放电影资料”的顺序搜索在线元数据（`src/server/auto-import.ts`）：同一部作品的文件作为一组，只有**唯一且高分**（≥ 0.9，且领先第二名 0.1 以上）的结果才会导入为**草稿**并关联（状态 AUTO_MATCHED）；不会自动发布，也不会自动导入图片；拿不准的留在“匹配审核”。每次最多处理 60 组，可在后台关闭。真实网络下已验证 TVmaze 与 Wikidata；TMDB 与 OMDb 因没有令牌 / 密钥，仅有 Mock 测试。

导入、关联、同步在 `src/server/metadata/import.ts`：作品按“类型 + TMDB ID”与“提供方 + 引用”去重；字段级覆盖策略见 `src/server/metadata/merge.ts`（来源值存 `metadataSnapshot`，管理员修改过的字段记入 `metadataOverrides`，同步永不覆盖；空的来源值永不覆盖已有内容；季集只增不删）。
