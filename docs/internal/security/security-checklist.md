# 安全检查清单（内部）

> 在首次上线前、每次重大发布前和每季度执行。每项给出检查方法；“当前状态”记录的是本次审计（2026-10-18）基于仓库代码的结论，**服务器侧的项目需要在真实环境中验证**。

## 1. 代码与仓库

| #   | 检查                         | 方法                                                                                        | 当前状态（仓库）                                      |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | `.env`、密钥文件未被追踪     | `git ls-files \| grep -E '^\.env($\|\.)'`（应只有 `.env.example`）；`git log --all -- .env` | `.gitignore` 已忽略 `.env*`（保留 `.env.example`）    |
| 2   | 仓库中没有密钥               | 启用 GitHub Secret scanning；本地可用 gitleaks 等工具扫描                                   | 未配置扫描（需在 GitHub 设置中启用，见 git-workflow） |
| 3   | 依赖无高危漏洞               | `npm audit --omit=dev --audit-level=high`                                                   | 2026-10-18：0 vulnerabilities                         |
| 4   | 依赖许可证合规               | `npm run license:check`                                                                     | 通过                                                  |
| 5   | CI 最小权限、Action 固定 SHA | 查看 `.github/workflows/*.yml` 的 `permissions` 与 `uses:`                                  | 见 CI 改进（`permissions: contents: read`）           |
| 6   | 分支保护                     | GitHub Settings → Branches                                                                  | **需手动配置**                                        |

## 2. 应用

| #   | 检查                             | 方法                                                                                        | 当前状态                                                                                           |
| --- | -------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | 所有后台 Action 校验管理员       | 代码审查 `src/app/(console)/admin/actions.ts` 是否调用 `requireAdmin`；E2E 覆盖非管理员访问 | 设计如此，E2E 有覆盖                                                                               |
| 2   | 播放令牌绑定用户与文件、短时有效 | `src/server/crypto.ts`、`playback.ts`                                                       | HMAC-SHA256，TTL 默认 4 小时                                                                       |
| 3   | 来源凭证加密、不回显             | 后台来源页不显示密钥；数据库 `MediaSource.secrets` 为密文                                   | AES-256-GCM                                                                                        |
| 4   | 登录限流                         | 生产环境连续错误登录 → 429                                                                  | Better Auth 提供（生产 3 次/10 秒）；**真实环境未验证**                                            |
| 5   | `CRON_SECRET` 为空时关闭接口     | `curl -X POST https://<域名>/api/cron/sync` 应返回 503（未配置）或 401（未带令牌）          | 代码已实现                                                                                         |
| 6   | 响应头                           | `curl -sI https://<域名>/`                                                                  | 已有 nosniff、Referrer-Policy、X-Frame-Options、Permissions-Policy、HSTS；**缺少 CSP**（已知缺口） |
| 7   | 日志不含密钥                     | 抽查 `docker compose logs app`                                                              | pino 脱敏兜底                                                                                      |
| 8   | 邮箱验证/找回密码                | —                                                                                           | **未实现**（见 docs/tasks.md）                                                                     |

## 3. 服务器与网络

| #   | 检查           | 方法                                                                | 预期                                  |
| --- | -------------- | ------------------------------------------------------------------- | ------------------------------------- |
| 1   | 仅开放必要端口 | 外部 `nmap -Pn -p 22,80,443,3000,5432 <域名>`                       | 22/80/443 开放，3000/5432 关闭        |
| 2   | SSH 加固       | `sudo sshd -T \| grep -E 'permitrootlogin\|passwordauthentication'` | `no` / `no`                           |
| 3   | 防火墙         | `sudo ufw status verbose`                                           | default deny incoming，仅放行所需端口 |
| 4   | 数据库不暴露   | `docker compose port db 5432`（应无输出）；`ss -tlnp \| grep 5432`  | 无公网监听                            |
| 5   | `.env` 权限    | `stat -c '%a %U' .env`                                              | `600 ops`                             |
| 6   | HTTPS 与 HSTS  | `curl -sI https://<域名>/`；SSL Labs 等工具                         | 有效证书、HSTS                        |
| 7   | 自动安全更新   | `sudo apt-get install unattended-upgrades`（按团队策略）            | 按策略                                |
| 8   | Docker 组成员  | `getent group docker`                                               | 仅可信运维账户                        |

## 4. 数据与备份

| #   | 检查                                        | 预期                                                      |
| --- | ------------------------------------------- | --------------------------------------------------------- |
| 1   | 每日备份成功、已加密、有异地副本            | 见 [backup-recovery.md](../operations/backup-recovery.md) |
| 2   | 近期完成恢复演练                            | 记录在发布记录                                            |
| 3   | `CREDENTIALS_ENCRYPTION_KEY` 与备份分开存放 | 是                                                        |
| 4   | 备份访问权限最小化                          | 目录 700，异地桶仅写入凭证                                |

## 5. 第三方与合规

| #   | 检查                                                                | 预期                                                    |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| 1   | TMDB：商业协议已签署后才设 `TMDB_COMMERCIAL_LICENSE_CONFIRMED=true` | 是；`/credits` 显示官方标识                             |
| 2   | 夸克：没有任何 Cookie/抓包/私有接口实现                             | `quark.ts` 保持 `AUTHORIZATION_REQUIRED`                |
| 3   | 站内媒体均有播放权利                                                | 作品 `rightsStatus` 与来源合规                          |
| 4   | 第三方依赖声明                                                      | `THIRD_PARTY_NOTICES.md` 已更新                         |
| 5   | 演示媒体署名                                                        | `/credits` 页面；`src/server/providers/demo-files.ts`   |
| 6   | 用户隐私                                                            | 隐私政策/用户协议的法律文本由运营方负责（本仓库未提供） |

## 6. 事件响应准备

- 值班/联系人清单（**由运营方填写**，不在仓库中保存个人联系方式）；
- 密钥泄露处置流程：[secrets-management.md §5](secrets-management.md#5-撤销与泄露响应)；
- 回滚与恢复：[rollback.md](../deployment/rollback.md)。
