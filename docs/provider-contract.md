# Media Provider 契约

定义在 `src/server/providers/types.ts`，注册在 `src/server/providers/registry.ts`，契约测试在 `src/server/providers/__tests__/contract.test.ts`。

## 接口

```ts
interface MediaProvider {
  getCapabilities(): ProviderCapabilities;
  validateConnection(): Promise<ConnectionResult>;
  listFiles(options?: { path?: string; recursive?: boolean }): Promise<ProviderFile[]>;
  getFileInfo(key: string): Promise<ProviderFile | null>;
  getPlaybackSource(key: string, options: { ttlSec: number }): Promise<PlaybackSource>;
  disconnect(): Promise<void>;
}
```

| 方法                 | 约定                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getCapabilities`    | 同步返回能力：`supported`、`listFiles`、`playback`、`expiringUrls`、`requiresCredentials`、`note`。`supported=false` 时后台禁用同步，来源状态为 UNSUPPORTED。 |
| `validateConnection` | 不抛异常；返回 `{ ok: true }` 或 `{ ok: false, message, unsupported? }`。结果写入 `MediaSource.status`。                                                      |
| `listFiles`          | 只返回视频文件；`key` 在该来源内稳定唯一；`path` 为相对根目录、以 `/` 分隔的路径（用于文件名解析与展示）；必须遵守 `rootPath`，不得列出根目录之外的文件。     |
| `getFileInfo`        | 不存在或越界返回 `null`。                                                                                                                                     |
| `getPlaybackSource`  | 返回浏览器可直接访问的 URL 与 MIME 类型；若 URL 会过期需给出 `expiresAt`，且有效期不超过 `ttlSec`；越界或不存在抛 `ProviderError("NOT_FOUND")`。              |
| `disconnect`         | 释放连接或撤销令牌；可重复调用。                                                                                                                              |

错误统一使用 `ProviderError(message, code)`，`code` ∈ `NOT_FOUND | UNSUPPORTED | AUTH | UPSTREAM | CONFIG`。

## Provider 定义

```ts
interface ProviderDefinition<C, S> {
  id: string; // 存入 MediaSource.provider
  displayName: string;
  description: string;
  capabilities: ProviderCapabilities;
  fields: ProviderField[]; // 后台表单字段；secret=true 的字段加密存储、只写不读
  configSchema: ZodType<C>; // 非敏感配置
  secretsSchema: ZodType<S>; // 凭证
  create(ctx: { config: C; secrets: S; rootPath: string }): MediaProvider;
}
```

## 已实现的 Provider

| id      | 状态                                             | 说明                                                                                                                                                                          |
| ------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo`  | 可用                                             | 公开的开放电影与 HLS 测试流（含一个故意失效的文件用于测试错误处理）。无需凭证。                                                                                               |
| `s3`    | 可用（契约测试通过；未对真实存储桶做端到端验证） | AWS SDK v3；`HeadBucket` 验证、`ListObjectsV2` 分页列举、`HeadObject`、预签名 `GetObject`。适用于 AWS S3、Cloudflare R2、Backblaze B2 等。HLS 跨域播放需要在存储桶配置 CORS。 |
| `quark` | 不可用（UNSUPPORTED）                            | 仅保留扩展点，见下。                                                                                                                                                          |

## QuarkProvider 的边界

夸克网盘接入必须基于官方授权的公开接口。在取得官方书面授权与正式 API 文档之前：

- 不得使用浏览器 Cookie、抓包得到的令牌、私有网页接口、逆向接口或模拟客户端；
- 不得复用 OpenList 等工具的夸克驱动实现；
- `quark` Provider 的所有文件与播放方法都抛出 `UNSUPPORTED`。

获得授权后需要核实：是否允许服务器自动访问、是否允许第三方在线播放、是否允许多用户共享、是否允许商业分发与对公众提供访问。

## 新增 Provider 的步骤

1. 在 `src/server/providers/<id>.ts` 实现 `ProviderDefinition`，优先使用官方 SDK。
2. 加入 `registry.ts` 的 `PROVIDERS`。
3. 在契约测试中为其增加用例（可用官方 mock 库模拟 SDK）。
4. 更新本文档、docs/DEPENDENCIES.md 与许可证清单。
