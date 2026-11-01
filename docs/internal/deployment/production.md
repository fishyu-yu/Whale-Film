# 生产部署指南（内部）

> 适用对象：具备服务器权限的内部运维人员。本文基于仓库中的 `Dockerfile`、`docker-compose.yml`、`deploy/Caddyfile`、`.env.example` 与源码编写。
> 状态：**`docker compose up` 尚未在真实服务器上实际执行过**（开发机没有 Docker，CI 只构建镜像）。首次部署时请严格按“验收”章节逐项确认，并把结果补记到 [project-audit.md](../project-audit.md)。
> 配套文档：[development.md](development.md) · [upgrade.md](upgrade.md) · [rollback.md](rollback.md) · [备份与恢复](../operations/backup-recovery.md) · [密钥管理](../security/secrets-management.md) · [故障排查](../operations/troubleshooting.md)

约定：`$` 开头表示在服务器上以运维用户执行；`<尖括号>` 为需要替换的内容；文档中的任何示例值都不是真实凭证。

---

## 0. 当前产品线：映集静态应用（前后端分离）

仓库根层 `src/`、`prisma/` 与本文 §1 起的 Docker Compose 拓扑属于 Next.js 产品线，冻结维护。**当前在用的映集静态应用**已拆成两个进程，生产配置以 `deploy/` 为准：

```text
Internet ──80/443──> nginx
                       ├── /                 ──> frontend/serve.mjs (127.0.0.1:4321, 静态文件与页面深链)
                       ├── /api/             ──> backend/server.js  (127.0.0.1:4322, 纯 API)
                       ├── /health/          ──> backend/server.js
                       └── /catalog.json     ──> backend/server.js
                                                  │
                                                  └──> PostgreSQL
```

| 组件        | 单元 / 文件                                   | 说明                                                                 |
| ----------- | --------------------------------------------- | -------------------------------------------------------------------- |
| 前端静态站  | `deploy/yingji-web.service` + `/etc/yingji/web.env` | `frontend/serve.mjs`，只读；不写数据库，不需要 `DATABASE_URL`      |
| API 服务    | `deploy/yingji.service` + `/etc/yingji/app.env`     | `backend/server.js`，只提供 API；本地素材模式需可写 `frontend/assets` |
| 反向代理    | `deploy/nginx.conf`                           | 静态/页面转 4321，API/健康检查转 4322；公开 GET 接口保留边缘缓存     |
| 迁移        | `backend/migrate.mjs`（`npm run db:migrate`） | 启动 API 前执行；迁移版本 001–017                                    |

本机开发用 `.\启动预览.ps1` 或 `preview-daemon.mjs` 同时拉起 PostgreSQL、API 与前端；生产按 `deploy/` 的 systemd 单元部署。**该双进程拓扑尚未在真实服务器上执行过**，首次上线需按 §10 验收并回填结果。

跨域部署（前端与 API 不同站点）时，后端设置 `CORS_ORIGINS`，跨站 HTTPS 再设 `COOKIE_SAMESITE=none`；前端在页面写入 `<meta name="yingji-api-base" content="https://api.example.com">`。同源 nginx 部署无需这两项。

---

## 1. 部署架构

### 1.1 默认拓扑：单台服务器 + Docker Compose

```text
Internet ──80/443──> caddy ──> app (Next.js standalone, :3000, 仅内部)
                                │
                                └──> db (PostgreSQL 17, 仅内部)        migrate（一次性任务，先于 app 运行）
                                └──> 媒体提供方 API（S3 等，出站）
浏览器 ──直接──> 媒体提供方（视频字节不经过本服务器）
```

| 组件                | 实现                                                         | 说明                                                                                     |
| ------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 前端 + API + 后台   | `app` 服务，同一个 Next.js 进程                              | 页面、Server Actions、Route Handlers（`/api/*`）都在此进程；没有独立的 API 服务          |
| 数据库              | `db` 服务，`postgres:17.11-alpine3.23`，数据卷 `db-data`     | 不发布端口，只在 Compose 内部网络可达                                                    |
| 迁移与种子          | `migrate` 服务（Dockerfile `migrate` 阶段），`restart: "no"` | 每次 `docker compose up` 都会运行：`prisma migrate deploy` + 幂等种子                    |
| 反向代理 + HTTPS    | `caddy` 服务，`caddy:2.11.4-alpine`，卷 `caddy-data`（证书） | 自动申请与续期证书，设置 HSTS，压缩                                                      |
| 后台任务            | **没有独立 worker**                                          | 同步任务在 `app` 进程内用 `after()` 执行；定时同步由外部 cron 调用 `POST /api/cron/sync` |
| 对象存储 / 媒体来源 | 外部服务，在后台“媒体来源”中配置                             | 本仓库不存储视频                                                                         |
| 队列 / 缓存 / 转码  | 无                                                           | 不需要部署 Redis、消息队列或转码服务                                                     |
| 日志                | 容器标准输出（pino JSON）                                    | 由 Docker 日志驱动收集，见 §7.4                                                          |
| 备份                | 见 [backup-recovery.md](../operations/backup-recovery.md)    | 仓库提供 `scripts/backup/`                                                               |

### 1.2 可选拓扑（未验证，仅作规划参考）

- **外部托管 PostgreSQL**：应用通过 `DATABASE_URL` 或 `DATABASE_HOST/PORT/USER/PASSWORD/NAME` 连接，因此技术上可行；但需要自行修改 `docker-compose.yml`（去掉 `db` 服务及其 `depends_on`，把连接变量改为外部值）。该改法没有测试过，改前先在预发环境验证。
- **多实例 `app`**：当前同步任务在进程内运行，没有分布式锁；**不要**同时运行多个 `app` 实例，除非先解决同步任务的并发问题（见 [docs/tasks.md](../../tasks.md)）。
- 不需要 Kubernetes。

---

## 2. 系统要求

下表区分“已知版本”（来自仓库固定的镜像版本与 CI）与“建议值”（未经压测）。

| 项目         | 要求                                                                                                                                                                               |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 操作系统     | 推荐 Ubuntu 24.04 LTS（与 CI 的 `ubuntu-24.04` 一致）。其他 Linux 发行版理论可行，但**未验证**，本文命令以 Ubuntu 为准                                                             |
| CPU 架构     | x86_64（amd64）。CI 与开发都在 amd64 上；arm64 镜像构建**未验证**                                                                                                                  |
| 最低测试配置 | 2 vCPU、4 GB 内存、40 GB SSD（构建镜像时内存峰值较高；可先加 2 GB swap）。仅适合预发/验收                                                                                          |
| 建议生产配置 | 4 vCPU、8 GB 内存、80 GB SSD 起。**这是初始建议值，尚未压测，不对并发能力做任何承诺**；上线后按监控数据调整（见 [monitoring.md](../operations/monitoring.md)）                     |
| Docker       | Docker Engine（官方 apt 源的最新稳定版）+ Compose v2 插件（`docker compose`）。仓库未固定最低版本；Dockerfile 使用 `# syntax=docker/dockerfile:1.7`，需要 BuildKit（新版默认启用） |
| 基础镜像     | `node:24.22.0-alpine3.23`、`postgres:17.11-alpine3.23`、`caddy:2.11.4-alpine`（见 Dockerfile 与 docker-compose.yml）                                                               |
| Node.js      | 容器内自带，宿主机**不需要**安装；`package.json` 要求 `>=22`                                                                                                                       |
| 网络         | 公网 IPv4（建议同时 IPv6）；出站可访问：Docker Hub、npm registry、GitHub、`api.themoviedb.org`（启用 TMDB 时）、各媒体提供方、Let's Encrypt/ZeroSSL                                |
| 端口         | 入站 22/tcp（SSH，建议限制来源 IP）、80/tcp、443/tcp、443/udp（HTTP/3）。**不要**开放 5432 与 3000                                                                                 |

---

## 3. 服务器初始化

> 以下以 Ubuntu 24.04、拥有 `sudo` 的初始账户为例。**每一步都先在第二个 SSH 会话中验证，确认能登录后再关闭旧会话**，避免把自己锁在门外。

### 3.1 系统更新与时区

```bash
$ sudo apt-get update && sudo apt-get -y upgrade
$ sudo timedatectl set-timezone UTC     # 服务器统一使用 UTC，日志与备份时间戳不会因夏令时错位
$ timedatectl                            # 预期：Time zone: Etc/UTC，System clock synchronized: yes
```

证书申请和令牌过期都依赖准确的系统时间，务必确认 `System clock synchronized: yes`。

### 3.2 创建非 root 运维用户

```bash
$ sudo adduser --disabled-password --gecos "" ops
$ sudo usermod -aG sudo ops
$ sudo install -d -m 700 -o ops -g ops /home/ops/.ssh
```

在你自己的电脑上生成密钥（如已有可跳过），把**公钥**放到服务器：

```bash
# 本机
$ ssh-keygen -t ed25519 -C "ops@whale-film" -f ~/.ssh/whale_film_ops
$ ssh-copy-id -i ~/.ssh/whale_film_ops.pub ops@<服务器地址>
# 新开一个终端验证：
$ ssh -i ~/.ssh/whale_film_ops ops@<服务器地址> 'sudo -n true || echo "需要密码的 sudo"'
```

预期：能免密码登录。若 `sudo` 需要密码，请给 `ops` 设置密码（`sudo passwd ops`）。

### 3.3 SSH 加固

只有在 §3.2 的密钥登录已在**另一个会话**中验证成功之后才执行：

```bash
$ sudo tee /etc/ssh/sshd_config.d/99-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
$ sudo sshd -t && sudo systemctl reload ssh      # sshd -t 无输出才代表配置合法
```

然后**不要关闭当前会话**，再开一个新终端执行 `ssh ops@<服务器地址>`，确认仍能登录。失败时在原会话中删除 `/etc/ssh/sshd_config.d/99-hardening.conf` 并重新加载。云服务器通常还提供网页控制台，可作为最后的救援通道。

### 3.4 防火墙

```bash
$ sudo ufw default deny incoming
$ sudo ufw default allow outgoing
$ sudo ufw allow 22/tcp        # 如果有固定办公 IP：sudo ufw allow from <IP> to any port 22 proto tcp
$ sudo ufw allow 80/tcp
$ sudo ufw allow 443/tcp
$ sudo ufw allow 443/udp
$ sudo ufw enable              # 提示可能中断 SSH 时输入 y，前提是上面已放行 22
$ sudo ufw status verbose
```

> **Docker 与 UFW 的已知陷阱**：Docker 发布的端口（`ports:`）会绕过 UFW 规则。本项目只有 `caddy` 发布 80/443/443udp（本来就要公开），`db` 与 `app` 只用 `expose`/内部网络，不会被公网访问。**不要**在 `docker-compose.yml` 中给 `db` 添加 `ports:`。云厂商的安全组也应只放行上述端口。

### 3.5 安装 Docker 与 Compose

按 Docker 官方文档的 apt 源方式（Ubuntu）：

```bash
$ sudo apt-get install -y ca-certificates curl
$ sudo install -m 0755 -d /etc/apt/keyrings
$ sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
$ sudo chmod a+r /etc/apt/keyrings/docker.asc
$ echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
$ sudo apt-get update
$ sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
$ sudo usermod -aG docker ops      # 重新登录后生效
$ docker --version && docker compose version
$ docker run --rm hello-world       # 预期输出 "Hello from Docker!"
```

> `docker` 组等同于 root 权限，只加给可信运维账户。安装命令以 Docker 官方文档为准，如有变化请以官方为准并更新本文。

### 3.6 目录与权限

```bash
$ sudo install -d -m 755 -o ops -g ops /opt/whale-film          # 代码与 .env
$ sudo install -d -m 700 -o ops -g ops /var/backups/whale-film  # 备份（见备份文档）
```

数据库与证书数据在 Docker 命名卷中（`cineflow_db-data`、`cineflow_caddy-data`、`cineflow_caddy-config`，前缀来自 Compose 的 `name: cineflow`），不需要手工建目录。

---

## 4. 获取项目代码

仓库是私有的，服务器只应拥有**只读**权限。推荐 **Deploy Key**（单仓库、只读、不绑定个人账号）：

```bash
$ ssh-keygen -t ed25519 -N "" -C "whale-film-deploy@<服务器标识>" -f ~/.ssh/whale_film_deploy
$ cat ~/.ssh/whale_film_deploy.pub     # 复制公钥
```

在 GitHub：仓库 **Settings → Deploy keys → Add deploy key**，粘贴公钥，**不要勾选 “Allow write access”**。然后：

```bash
$ cat >> ~/.ssh/config <<'EOF'
Host github-whale-film
  HostName github.com
  User git
  IdentityFile ~/.ssh/whale_film_deploy
  IdentitiesOnly yes
EOF
$ chmod 600 ~/.ssh/config ~/.ssh/whale_film_deploy
$ ssh -T git@github-whale-film          # 预期：Hi fishyu-yu/Whale-Film! You've successfully authenticated...
$ git clone git@github-whale-film:fishyu-yu/Whale-Film.git /opt/whale-film
$ cd /opt/whale-film && git fetch --tags
```

**部署固定版本，不要部署分支头**：

```bash
$ git checkout --detach <tag 或经过 CI 的 commit SHA>
$ git rev-parse HEAD           # 记录下来，写入发布记录
```

不要把个人 GitHub 密码或个人访问令牌保存在服务器上。以后如果引入镜像仓库（GHCR）与 CI 构建，可改为服务器只拉取镜像（目前仓库未配置，见 [release-process.md](../github/release-process.md)）。

---

## 5. 环境变量

```bash
$ cd /opt/whale-film
$ cp .env.example .env
$ chmod 600 .env
$ $EDITOR .env
```

Compose 只会把 `docker-compose.yml` 里**明确列出**的变量传给容器，`.env` 里的其他变量（例如 `DATABASE_URL`、`DATABASE_IDLE_TIMEOUT_MS`）在 Compose 部署中**不生效**；数据库连接由 Compose 以分项方式注入。

### 5.1 生成密钥

```bash
$ openssl rand -base64 32     # BETTER_AUTH_SECRET
$ openssl rand -base64 32     # CREDENTIALS_ENCRYPTION_KEY（必须正好 32 字节 base64）
$ openssl rand -base64 32     # PLAYBACK_SIGNING_SECRET（建议单独设置）
$ openssl rand -base64 24     # POSTGRES_PASSWORD
$ openssl rand -base64 32     # CRON_SECRET
```

每个值都单独生成，**不要复用**。将它们存入团队的密码管理器或 CI/CD Secrets，并且 **`CREDENTIALS_ENCRYPTION_KEY` 的备份必须与数据库备份分开存放**（见 [secrets-management.md](../security/secrets-management.md)）。

### 5.2 变量清单（生产）

| 变量                                        | 必填           | 敏感 | 用途与生产原则                                                                                                                                                      | 未设置时                                   |
| ------------------------------------------- | -------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `CINEFLOW_DOMAIN`                           | 是             | 否   | 对外域名（不含 `https://`）。Caddy 用它申请证书，`BETTER_AUTH_URL` 自动设为 `https://<域名>`                                                                        | Compose 报错 `set CINEFLOW_DOMAIN in .env` |
| `POSTGRES_PASSWORD`                         | 是             | 是   | 数据库密码，可含特殊字符。**首次创建数据卷后再改 `.env` 不会修改数据库里的密码**，见 §6.3                                                                           | Compose 报错                               |
| `BETTER_AUTH_SECRET`                        | 是             | 是   | 会话签名密钥，≥32 字节随机值。更换会使所有登录会话失效                                                                                                              | Compose 报错                               |
| `CREDENTIALS_ENCRYPTION_KEY`                | 是             | 是   | AES-256-GCM 密钥（32 字节 base64），加密媒体来源凭证。**丢失 = 已保存的凭证全部无法解密**；不得与数据库备份放在一起                                                 | Compose 报错                               |
| `PLAYBACK_SIGNING_SECRET`                   | 建议           | 是   | 播放令牌 HMAC 密钥。为空则回退使用 `BETTER_AUTH_SECRET`（代码行为，见 `src/server/crypto.ts`）；建议单独设置以便独立轮换                                            | 回退到 `BETTER_AUTH_SECRET`                |
| `PLAYBACK_TOKEN_TTL_SEC`                    | 否             | 否   | 播放授权有效期，默认 14400（4 小时）                                                                                                                                | 14400                                      |
| `CRON_SECRET`                               | 使用定时同步时 | 是   | `POST /api/cron/sync` 的 Bearer 令牌。**为空时该接口返回 503（关闭）**                                                                                              | 定时同步关闭                               |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`  | 首次部署必填   | 是   | 创建（或提升）首个管理员。生产环境密码少于 12 位时种子脚本报错。**模板里的 `admin@example.com` 必须改掉**。首次登录成功后建议清空这两项，见 §6.5                    | 为空则跳过创建管理员                       |
| `SEED_DEMO`                                 | 否             | 否   | 是否创建演示来源与 7 部演示开放电影。Compose 默认 `false`；仅在要展示演示内容时设为 `true`                                                                          | `false`                                    |
| `SEED_WHALE_CATALOG`                        | 否             | 否   | 是否导入 `prisma/whale-catalog.json` 中的 54 部作品。**每次运行都会覆盖后台对这些作品的修改**。Compose 默认 `false`；**首次部署**设为 `true` 导入一次，之后删除该项 | `false`                                    |
| `TMDB_BEARER_TOKEN`                         | 启用 TMDB 时   | 是   | **后备项**：TMDB 现在在后台“元数据”页配置（令牌加密存入数据库，优先于环境变量）。仅服务端使用，绝不能加 `NEXT_PUBLIC_` 前缀                                         | TMDB 显示 `NOT_CONFIGURED`                 |
| `TMDB_COMMERCIAL_LICENSE_CONFIRMED`         | 启用 TMDB 时   | 否   | 仅在已与 TMDB 签署商业书面协议后设为 `true`。**它只是确认标记，不授予任何许可**。为 `false` 时生产环境拒绝调用 TMDB                                                 | `false`                                    |
| `TMDB_LANGUAGE` / `TMDB_FALLBACK_LANGUAGES` | 否             | 否   | 主语言（默认 `zh-CN`）与逐字段回退（默认 `en-US,original`）                                                                                                         | 默认值                                     |
| `TMDB_ATTRIBUTION_LOGO`                     | 启用 TMDB 时   | 否   | `/credits` 页展示的 TMDB 官方标识路径，文件放在仓库 `public/` 下（构建时打入镜像），见 §9.1                                                                         | 不显示标识                                 |
| `DATABASE_POOL_MAX`                         | 否             | 否   | 每个应用进程的连接池大小，默认 10                                                                                                                                   | 10                                         |
| `LOG_LEVEL`                                 | 否             | 否   | pino 日志级别，生产默认 `info`                                                                                                                                      | `info`                                     |

不在 Compose 中使用（仅开发/测试）：`DATABASE_URL`、`DATABASE_IDLE_TIMEOUT_MS`、`INTEGRATION_DATABASE_URL`、`E2E_BASE_URL`。

### 5.3 检查配置

```bash
$ docker compose config --quiet && echo "compose 配置合法"      # 缺少必填变量时会报错并指出变量名
$ docker compose config | grep -E "BETTER_AUTH_URL|DATABASE_HOST"   # 确认域名与数据库主机
```

> `docker compose config` 会打印**已展开的密钥**，不要把完整输出贴到工单或聊天里。

---

## 6. 数据库部署与初始化

### 6.1 首次部署

数据库由 Compose 创建（用户 `cineflow`、库 `cineflow`），数据在卷 `db-data` 中。Schema 初始化由 `migrate` 服务完成，等价于 `npx prisma migrate deploy`，并随后运行 `npx tsx prisma/seed.ts`。

- `migrate deploy` 只应用**尚未执行**的迁移，不会删除数据，是生产唯一允许的迁移命令。
- **禁止**在生产使用：`prisma migrate dev`（开发用，可能提示重置）、`prisma migrate reset`（删除全部数据）、`prisma db push`（绕过迁移历史，可能丢数据）。
- 迁移位于 `prisma/migrations/`，已应用的迁移文件不得修改。

### 6.2 启动并检查迁移

见 §7.2 启动命令。迁移结果检查：

```bash
$ docker compose logs migrate | tail -30
# 预期包含 "migrations found in prisma/migrations" 与 "All migrations have been successfully applied."（或 "No pending migrations to apply."）
$ docker compose exec db psql -U cineflow -d cineflow -c "SELECT migration_name, finished_at IS NOT NULL AS ok FROM _prisma_migrations ORDER BY started_at;"
# 预期：当前 3 个迁移（init、frontend_fields、metadata_media_integration）ok 均为 t
```

若 `migrate` 失败（退出码非 0），`app` 不会启动。处理见 [troubleshooting.md](../operations/troubleshooting.md#migration-失败)。

### 6.3 数据库密码

`POSTGRES_PASSWORD` 只在**首次初始化空数据卷**时写入数据库。之后修改 `.env` 只会让应用和数据库密码不一致（应用连接失败）。需要改密码时：

```bash
$ docker compose exec db psql -U cineflow -d cineflow -c "ALTER USER cineflow WITH PASSWORD '<新密码>';"
# 然后更新 .env 中的 POSTGRES_PASSWORD，再 docker compose up -d
```

（命令里的密码会进入 shell 历史，可先 `set +o history`，或在 `psql` 交互会话里用 `\password cineflow`。）

### 6.4 数据库连接测试

```bash
$ docker compose exec db pg_isready -U cineflow -d cineflow     # 预期 accepting connections
$ docker compose exec app wget -qO- http://127.0.0.1:3000/api/health
# 预期 {"status":"ok"}；数据库不可达时返回 HTTP 503 {"status":"degraded",...}
```

### 6.5 初始管理员

首次启动时，种子脚本用 `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` 创建管理员（密码用 Better Auth 的哈希器写入）。已存在同邮箱账号时，**只把它提升为管理员，不修改密码**。

首次登录 `https://<域名>/admin` 成功后：

1. 在 `.env` 中清空 `SEED_ADMIN_PASSWORD`（也建议清空 `SEED_ADMIN_EMAIL`），并删除 `SEED_WHALE_CATALOG=true`（它只应在首次导入时开启）；
2. `docker compose up -d`（`migrate` 会再次运行但不再改动这些数据）。

这样可避免“管理员账号被删除后，有人用同邮箱注册、下次部署被自动提升为管理员”的风险。

### 6.6 数据校验

```bash
$ docker compose exec db psql -U cineflow -d cineflow -c 'SELECT (SELECT count(*) FROM "user") AS users, (SELECT count(*) FROM "Title") AS titles, (SELECT count(*) FROM "MediaSource") AS sources;'
```

首次部署且设置了 `SEED_WHALE_CATALOG=true` 时，预期 `titles` ≥ 54（未设置则只有管理员，目录为空，由后台导入或录入）；`users` ≥ 1。

---

## 7. 构建与启动

所有命令在 `/opt/whale-film` 中执行。

### 7.1 构建

```bash
$ docker compose build        # 依赖由 npm ci 按 package-lock.json 安装（可复现），next build 生成 standalone 输出
```

首次构建需要数分钟。预期最后出现 `Built`/`naming to ...` 且无报错。失败时看最后 50 行输出（常见：内存不足 → 加 swap 或升配；网络失败 → 重试）。

### 7.2 启动

```bash
$ docker compose up -d        # 顺序：db（healthy）→ migrate（成功退出）→ app → caddy
$ docker compose ps           # 预期：db healthy；migrate Exited (0)；app healthy（约 20–60 秒后）；caddy running
$ docker compose logs -f --tail=100 migrate app
```

### 7.3 日常管理

| 操作       | 命令                                                                           |
| ---------- | ------------------------------------------------------------------------------ |
| 状态       | `docker compose ps`                                                            |
| 日志       | `docker compose logs -f --tail=200 app`（`db`、`caddy`、`migrate` 同理）       |
| 重启应用   | `docker compose restart app`                                                   |
| 停止全部   | `docker compose stop`（保留容器与数据）                                        |
| 删除容器   | `docker compose down`（**保留**卷；数据库和证书不丢）                          |
| **禁止**   | `docker compose down -v` 与 `docker volume rm ...`：会**永久删除数据库和证书** |
| 进入数据库 | `docker compose exec db psql -U cineflow -d cineflow`                          |
| 磁盘占用   | `docker system df`；清理未使用镜像：`docker image prune`（确认后再执行）       |

### 7.4 日志轮换

`docker-compose.yml` 通过 `x-logging` 为四个服务设置了 `json-file` 日志驱动，单文件 20 MB、保留 5 个（每个容器最多约 100 MB），无需额外配置。验证：

```bash
$ docker inspect -f '{{.HostConfig.LogConfig}}' $(docker compose ps -q app)
# 预期包含 max-file:5 max-size:20m
```

Docker 日志只是缓冲：要长期保留或集中检索，请另行收集（见 [monitoring.md](../operations/monitoring.md)）。

### 7.5 健康检查

- `app`：Dockerfile 内置 `HEALTHCHECK`，每 30 秒请求 `http://127.0.0.1:3000/api/health`（含数据库 `SELECT 1`），连续 3 次失败变为 `unhealthy`。
- `db`：Compose 中的 `pg_isready`。
- 注意：`caddy` 对 `app` 只是 `depends_on`（不等待 healthy）；应用未就绪时用户会收到 502，通常数秒后恢复。
- Docker 不会因为 `unhealthy` 自动重启容器（`restart: unless-stopped` 只处理进程退出）；需要自动处置请参见 [monitoring.md](../operations/monitoring.md)。

---

## 8. 域名与 HTTPS

1. **DNS**：为 `CINEFLOW_DOMAIN` 添加 `A` 记录（有 IPv6 时再加 `AAAA`）指向服务器公网地址。验证：`dig +short <域名>`。DNS 生效前不要启动 Caddy，避免证书申请失败并触发 CA 频率限制。
2. **证书**：Caddy 启动后自动通过 ACME 申请并自动续期，证书保存在卷 `caddy-data`。**不要删除该卷**。验证：

   ```bash
   $ docker compose logs caddy | grep -iE "certificate obtained|tls" | tail
   $ curl -sI https://<域名>/api/health | head -5      # 预期 HTTP/2 200，包含 strict-transport-security
   ```

3. **HSTS**：`deploy/Caddyfile` 设置 `Strict-Transport-Security: max-age=31536000; includeSubDomains`。`includeSubDomains` 会影响该域名下**所有子域名**，如果同域名下有仍使用 HTTP 的子域，请先评估。
4. **安全响应头**：`X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy` 由应用（`next.config.ts`）设置。目前**没有** `Content-Security-Policy`（已知缺口，见 project-audit）。
5. **Cookie**：会话 Cookie 由 Better Auth 管理；基础 URL 为 https 时应带 `Secure`。验收时在浏览器开发者工具 → Application → Cookies 中确认 `Secure`、`HttpOnly`、`SameSite=Lax`。
6. **WebSocket**：应用不使用 WebSocket；Caddy 的 `reverse_proxy` 默认已支持，无需配置。
7. **超时与上传**：`reverse_proxy` 默认不设响应超时；应用没有文件上传功能，播放走 302 重定向，不经过本服务器。若要限制请求体，可在站点块中加入 `request_body { max_size 1MB }`（**未验证**，后台表单均为小文本）。
8. **Cloudflare（可选，未在仓库中配置）**：
   - 若开启代理（橙云），SSL/TLS 模式必须用 **Full (strict)**；源站仍由 Caddy 持有有效证书。
   - 本站视频字节由媒体提供方直接传给浏览器，不经过源站，因此经 Cloudflare 的主要是 HTML/API。**不要**把视频流量路由到 Cloudflare 代理，也不要假定 Cloudflare 无条件免费转发视频，使用前请核对其当前服务条款和套餐限制。
   - 经 Cloudflare 后，源站看到的客户端 IP 是 Cloudflare 的地址，Better Auth 的登录限流（按 IP）会受影响；需要配置 Caddy `trusted_proxies` 并验证（**未验证**）。
   - 防火墙可只允许 Cloudflare IP 段访问 80/443。

---

## 9. 第三方媒体服务

当前授权状态（以 `src/server/providers/quark.ts`、`src/server/metadata/tmdb.ts` 与 `docs/tasks.md` 为准）：

| 服务     | 状态                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Demo     | 可用（Blender 等开放电影，来源见 `src/server/providers/demo-files.ts`）                                                                         |
| S3 兼容  | 代码完成，仅有 Mock 契约测试，**未连接真实存储桶验证**                                                                                          |
| TMDB     | 代码完成，仅有契约 Mock 测试，**未做过真实调用**；商业使用需先与 TMDB 签署书面协议                                                              |
| 夸克网盘 | **不可用**（`AUTHORIZATION_REQUIRED`）。没有官方授权接口之前不得以 Cookie、抓包令牌、私有接口等方式接入，也不要在 `.env` 或文档中放任何夸克凭证 |

### 9.1 启用 TMDB（仅在取得 TMDB 书面商业授权之后）

1. 将 TMDB 官方标识文件放入仓库 `public/attribution/`（需提交并重新构建镜像，因为 `public/` 在构建时被复制进镜像），在“TMDB 设置”的徽标字段填写 `/attribution/tmdb.svg`。
2. 登录后台，在 `/admin/metadata` 的“TMDB 设置”中填写 API 读访问令牌、勾选商业授权确认并保存（立即生效，无需重启；令牌加密存入数据库，需要 `CREDENTIALS_ENCRYPTION_KEY` 保持不变，否则需重新填写）。旧的 `TMDB_*` 环境变量仍作为未填字段的后备。
3. `docker compose up -d --build`。
4. 验证：后台 `/admin/metadata` 与 `/admin/providers` 中 TMDB 状态不再是 `NOT_CONFIGURED` / `BLOCKED_BY_EXTERNAL_AUTHORIZATION`；搜索一部作品并预览；`/credits` 页面出现标识。
5. TMDB 资料缓存不得超过 6 个月；终止授权时必须删除全部 TMDB 内容（见 [docs/deployment.md](../../deployment.md) 的 TMDB 一节）。

**不可用时的降级**：不勾选“商业授权确认”，生产环境会拒绝 TMDB 调用；已有作品、播放、片库不受影响，仍可使用手工录入与内置 open-movies 元数据。

### 9.2 配置并验证 S3 兼容来源

1. 后台 → 媒体来源 → 新增 → “S3-compatible storage”，填写 Bucket、Region、Endpoint 与访问密钥（密钥会用 `CREDENTIALS_ENCRYPTION_KEY` 加密保存，页面不会回显）。使用最小权限：只读 + 仅限该 Bucket 与前缀。
2. “验证连接” → 预期状态 `CONNECTED`。
3. “同步并自动匹配” → `/admin/sync` 中任务状态完成，文件数符合预期；`/admin/files` 查看索引；`/admin/matching` 处理待审核项。
4. 播放检测：在作品页或来源页运行“播放检测”（Range、CORS、HLS）。使用 HLS 时需在存储桶上为站点域名配置 CORS（允许 `GET`）。
5. 凭证失效（状态变为 `ERROR`/认证错误）：轮换存储桶的访问密钥，在来源设置中重新填写，再次验证。来源不可用时，已索引文件标记不可用，作品资料保留，播放返回明确错误码，不会删除数据。

### 9.3 定时同步（可选）

来源设置里填写“定时同步间隔（分钟）”，`.env` 设置 `CRON_SECRET`，并在宿主机配置 cron。**不要把令牌直接写在命令行**（会出现在进程列表）：

```bash
$ sudo install -d -m 700 -o ops -g ops /etc/whale-film
$ printf 'Authorization: Bearer %s\n' '<CRON_SECRET>' | sudo -u ops tee /etc/whale-film/cron-header >/dev/null
$ chmod 600 /etc/whale-film/cron-header
$ crontab -e
# 每 10 分钟：
*/10 * * * * curl -fsS -X POST -H @/etc/whale-film/cron-header https://<域名>/api/cron/sync >/dev/null || logger -t whale-film "cron sync failed"
```

手动验证：`curl -fsS -X POST -H @/etc/whale-film/cron-header https://<域名>/api/cron/sync`，预期 JSON 含 `staleJobsFailed` 与 `started`；未带或错误令牌返回 401；`CRON_SECRET` 为空返回 503。

---

## 10. 部署验收清单

逐项完成并记录日期、执行人、提交 SHA。**使用合法的测试媒体**（演示开放电影，或你拥有播放权利的自有文件）。

| #   | 检查项             | 方法                                                                               | 预期结果                                                                                      |
| --- | ------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | 容器状态           | `docker compose ps`                                                                | db、app healthy；migrate Exited (0)；caddy running                                            |
| 2   | HTTPS              | `curl -sI https://<域名>/` 与 `curl -sI http://<域名>/`                            | HTTPS 返回 200 且含 HSTS；HTTP 301/308 跳转到 HTTPS；证书由公共 CA 签发                       |
| 3   | 首页               | 浏览器打开 `https://<域名>/`                                                       | 页面正常渲染，无控制台错误                                                                    |
| 4   | 健康检查与数据库   | `curl -s https://<域名>/api/health`                                                | `{"status":"ok"}`                                                                             |
| 5   | 注册与登录         | 在 `/register` 用测试邮箱注册，退出，再在 `/login` 登录                            | 成功；会话 Cookie 带 Secure、HttpOnly                                                         |
| 6   | 管理员后台         | 管理员登录 `/admin`；普通用户访问 `/admin`                                         | 管理员可进入；普通用户被拒绝/跳转                                                             |
| 7   | 影视目录           | `/library`，用频道、类型、搜索筛选                                                 | 列表与筛选正常；`/api/v1/catalog` 返回 JSON                                                   |
| 8   | 影视详情           | 打开任一作品详情                                                                   | 资料、图片、季集（剧集）显示正确                                                              |
| 9   | 元数据状态         | `/admin/metadata`、`/admin/providers`                                              | 状态与 §9 中的授权状态一致（TMDB 未授权时显示被阻止，不报错）                                 |
| 10  | 媒体 Provider 状态 | `/admin/sources` 验证连接，`/admin/providers` 总览                                 | Demo/已授权来源 `CONNECTED`；夸克显示 `AUTHORIZATION_REQUIRED`                                |
| 11  | 播放权限           | 未登录访问 `/watch/<slug>`；登录后访问                                             | 未登录被引导登录；登录后可播放；`rightsStatus=RESTRICTED` 的作品被拒绝                        |
| 12  | 合法媒体播放       | 播放一部演示开放电影（MP4/WebM 与 HLS 各一）                                       | 能起播、拖动；浏览器网络面板显示 `/api/stream/<token>` 302 到提供方                           |
| 13  | 播放进度           | 播放 30 秒后刷新页面或退出重进                                                     | 从原位置继续；首页“继续观看”和 `/history` 有记录                                              |
| 14  | 错误日志           | `docker compose logs --since=15m app \| grep -iE "error\|fatal"`                   | 无持续性错误                                                                                  |
| 15  | 数据持久化         | `docker compose restart db app`，然后再次登录并查看作品                            | 数据仍在；再做一次 `docker compose down && docker compose up -d`（**不要加 `-v`**），数据仍在 |
| 16  | 端口暴露           | 本机 `ss -tlnp`；外部 `nmap -Pn -p 22,80,443,3000,5432 <域名>`                     | 仅 22、80、443 开放；3000、5432 关闭                                                          |
| 17  | 备份               | 执行一次备份并做恢复演练（[backup-recovery.md](../operations/backup-recovery.md)） | 备份文件存在、校验通过、演练恢复成功                                                          |
| 18  | 定时同步（若启用） | §9.3 的手动 curl                                                                   | 返回 `started`/401/503 符合预期                                                               |

任何一项失败都不要对外开放，按 [troubleshooting.md](../operations/troubleshooting.md) 排查。
