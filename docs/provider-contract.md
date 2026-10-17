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

### 可选能力

- `listFolders({ parentPath })` + `capabilities.folders`：返回某目录下的子目录（`{ id, name, path, hasChildren }`，按名称排序），供同步目录选择器使用。路径以 `/` 分隔，相对网盘根目录。
- `getEntitlement()`：只有服务商提供**官方**会员 / 容量接口时才实现，返回 `{ tier, expiresAt?, capacityBytes?, usedBytes?, maxResolution? }`。没有实现的提供方在界面上显示“无法验证”，不得根据下载速度、文件大小等推测。
- `ProviderDefinition.hidden`：只能通过账户授权流程创建的提供方（如 `mock-cloud`），不出现在后台“新增来源”表单中。

二维码授权由另一套契约 `CloudAuthProvider`（`src/server/cloud/auth-provider.ts`）描述：`availability()`、`start()`、`poll()`、`cancel?()`、`revoke?()`，并声明授权成功后使用哪个媒体 Provider（`mediaProvider`）。详见 [cloud-media.md](cloud-media.md)。

## 同步

`src/server/sync-core.ts`：逐页 upsert（按 `sourceId + fileKey` 去重），每页提交后保存游标与心跳；单页失败按退避重试 3 次，仍失败则任务 FAILED 并保留游标，可在后台“从断点继续”；超过 10 分钟没有心跳的任务视为中断。只有完整扫描结束后，才把本轮未出现的文件标记为不可用（`missing`，界面显示 UNAVAILABLE）。不会删除作品、剧集或文件关联。定时同步见 `docs/deployment.md`。

## 已实现的媒体 Provider

| id           | 状态                                             | 说明                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo`       | 可用                                             | 公开的开放电影与 HLS 测试流（含一个故意失效的文件用于测试错误处理）。无需凭证。                                                                                                                                   |
| `s3`         | 可用（契约测试通过；未对真实存储桶做端到端验证） | AWS SDK v3；`HeadBucket` 验证、`ListObjectsV2` 分页（ContinuationToken 即游标，无总数上限）、`HeadObject`、预签名 `GetObject`。适用于 AWS S3、Cloudflare R2、Backblaze B2 等。HLS 跨域播放需要在存储桶配置 CORS。 |
| `quark`      | 不可用（AUTHORIZATION_REQUIRED）                 | 仅保留扩展点，见下。                                                                                                                                                                                              |
| `mock-cloud` | 仅开发（`CLOUD_MOCK_AUTH=true`，生产禁用）       | “测试模拟云盘”：用公开授权的样例影片演示目录浏览、同步、播放；隐藏提供方，只由模拟授权创建。不代表任何真实网盘。                                                                                                  |

## QuarkProvider 的边界

调研（2026-10-17）：夸克官方发布的 Agent Skill 提到通过“夸克开放平台 API”与用户授权操作**用户本人**的网盘，但我们没有找到公开的开发者文档（应用注册、授权端点、令牌有效期），也没有找到允许服务器读取管理员网盘、向公众或多用户在线播放、商业分发的条款。OpenList 等项目使用浏览器 Cookie 调用私有网页接口，不属于授权集成。

因此在取得官方书面授权与正式 API 文档之前：

- 不得使用浏览器 Cookie、抓包得到的令牌、私有网页接口、逆向接口、模拟登录、绕过验证码或模拟客户端；
- 不得复用 OpenList 等工具的夸克驱动实现；
- `quark` Provider 的所有文件与播放方法都抛出 `AUTHORIZATION_REQUIRED`，后台显示真实状态，不伪装为已接入。

获得授权后需要核实：是否允许服务器自动访问、是否允许第三方在线播放、是否允许多用户共享、是否允许商业分发与对公众提供访问；然后实现 `oauth`、文件与播放方法（播放只能返回浏览器可播放的流地址，不能把分享链接当作播放地址），并补充契约测试。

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
| `open-movies` | 内置的 Blender 开放电影资料，无需外部授权，用于跑通与测试完整链路。                                                                                                                                |

导入、关联、同步在 `src/server/metadata/import.ts`：作品按“类型 + TMDB ID”与“提供方 + 引用”去重；字段级覆盖策略见 `src/server/metadata/merge.ts`（来源值存 `metadataSnapshot`，管理员修改过的字段记入 `metadataOverrides`，同步永不覆盖；空的来源值永不覆盖已有内容；季集只增不删）。
