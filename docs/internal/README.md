# 内部文档

> 仅供内部维护人员使用。这些文档描述部署方式、运维流程和安全实践，**仓库必须保持私有**。如果仓库曾被公开，应当作为访问控制事件处理（轮换密钥、评估影响），而不是依靠隐藏文档来保护商业源码。

## 按任务查找

| 我要……                                                                    | 看这里                                                                                         |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 了解现状与风险                                                            | [project-audit.md](project-audit.md)                                                           |
| 在新服务器上首次部署                                                      | [deployment/production.md](deployment/production.md)                                           |
| 搭建本地开发环境                                                          | [deployment/development.md](deployment/development.md)                                         |
| 升级生产环境                                                              | [deployment/upgrade.md](deployment/upgrade.md)                                                 |
| 回滚                                                                      | [deployment/rollback.md](deployment/rollback.md)                                               |
| 备份与恢复                                                                | [operations/backup-recovery.md](operations/backup-recovery.md)                                 |
| 排查故障                                                                  | [operations/troubleshooting.md](operations/troubleshooting.md)                                 |
| 设置监控与告警                                                            | [operations/monitoring.md](operations/monitoring.md)                                           |
| 日常维护                                                                  | [operations/maintenance.md](operations/maintenance.md)                                         |
| 管理密钥与凭证                                                            | [security/secrets-management.md](security/secrets-management.md)                               |
| 上线前安全检查                                                            | [security/security-checklist.md](security/security-checklist.md)                               |
| 提交 Issue                                                                | [github/issue-workflow.md](github/issue-workflow.md)                                           |
| 提交 / 审核 PR                                                            | [github/pull-request-workflow.md](github/pull-request-workflow.md)                             |
| 分支、提交规范、仓库设置                                                  | [github/git-workflow.md](github/git-workflow.md)                                               |
| 发布版本                                                                  | [github/release-process.md](github/release-process.md)                                         |
| 第三方依赖与许可证                                                        | [../DEPENDENCIES.md](../DEPENDENCIES.md)、[../LICENSE_COMPLIANCE.md](../LICENSE_COMPLIANCE.md) |
| TMDB / 夸克集成设计与调研                                                 | [integration-plan.md](integration-plan.md)                                                     |
| TVBox / 影视仓兼容层（架构、FlyTV 复用记录、安全、Spider 方案、测试证据） | [tvbox-architecture.md](tvbox-architecture.md)                                                 |

## 约定

- 文档中的示例值都不是真实凭证；真实密钥只放在密码管理器或 CI/CD Secrets 中；
- 命令默认在 Ubuntu 24.04 服务器的 `/opt/whale-film`（部署目录）中以运维用户执行，`<尖括号>` 内为需要替换的内容；
- 每份文档都注明哪些内容**已在真实环境验证**、哪些没有；没有验证的步骤首次执行时要格外小心并回写结果；
- 修改部署相关代码（Dockerfile、Compose、Caddyfile、`.env.example`）时，同一个 PR 里更新对应文档。
