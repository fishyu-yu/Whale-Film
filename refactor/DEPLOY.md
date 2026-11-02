# 映集 v2 部署（node + nginx 静态分流）

不引入容器编排。三个进程：`api`（Fastify）、`web`（nginx 直接托管 `apps/web/dist`）、PostgreSQL。

## 1. 构建

```bash
npm ci
npm run build -w @yingji/shared
npm run build -w @yingji/api
npm run build -w @yingji/web
```

产物：
- `apps/api/dist/` — 含迁移 SQL、provider `.mjs` 与 vendor 运行时
- `apps/web/dist/` — `index.html` + `static/`（构建产物）+ `favicon.svg`

> 构建产物放在 `/static/`，`/assets/` 留给海报等用户上传素材（旧站 URL 契约）。

## 2. 数据库

```bash
export DATABASE_URL=postgresql://yingji_app:...@db.internal:5432/yingji
node apps/api/dist/scripts/migrate.js          # 建表（001–017）
node apps/api/dist/scripts/migrate-data.js --source="$OLD_DATABASE_URL" --target="$DATABASE_URL"
```

迁移脚本幂等，可重复执行；详细说明见 [BACKUP.md](./BACKUP.md)。

## 3. API 进程

`deploy/app.env.example` 为完整变量表。最小集合：

```
NODE_ENV=production
HOST=127.0.0.1
PORT=4322
PUBLIC_ORIGIN=https://cinema.example.com
DATABASE_URL=...
SESSION_SECRET=<32+ 随机字符>
ASSET_STORAGE=local
PUBLIC_ASSET_BASE=https://cinema.example.com
YINGJI_ASSETS_DIR=/srv/yingji/assets
YINGJI_DATA_DIR=/var/lib/yingji
```

```bash
node --env-file=/etc/yingji/api.env apps/api/dist/server.js
```

systemd 单元见 `deploy/yingji.service`。

## 4. nginx

`deploy/nginx.conf` 已按新结构更新：

| 路径 | 处理 |
|---|---|
| `/api/` `/health/` | 反代到 4322，`/api/auth/` 单独限流 |
| `/api/(movies|home|filters|comic/shelves…)` | 共享边缘缓存 15s |
| `/assets/` | 反代到 4322（本地素材）或直接由 nginx 指向素材目录 |
| `/static/` | 由 nginx 直接返回 `apps/web/dist/static`，长缓存 |
| 其它 | `try_files $uri /index.html`（SPA 回退） |

## 5. 灰度

1. `YINGJI_READ_ONLY=1` 启动新 API，只承接读流量（写请求返回 503）。
2. nginx 将 `/api/` 逐步切到新进程；观察 24 小时。
3. 关闭只读模式，切换写流量。
4. 旧 `backend/` + `frontend/` 下线。

## 6. 验证

```bash
curl -fsS https://cinema.example.com/health/ready
node refactor/tools/budget.mjs      # 首屏体积预算
node refactor/tools/api-bench.mjs   # 新旧 API 延迟对比
```
