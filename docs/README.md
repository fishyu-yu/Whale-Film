# 文档索引

仓库内文档分为两类：**工程文档**（架构、接口、测试、许可证）和**内部运维文档**（`docs/internal/`，部署、运维、安全、GitHub 流程）。内部文档包含部署细节，仓库必须保持私有。

## 工程文档

| 文档                                                     | 内容                                             |
| -------------------------------------------------------- | ------------------------------------------------ |
| [architecture.md](architecture.md)                       | 架构、目录、数据模型、关键流程                   |
| [api.md](api.md)                                         | HTTP 接口                                        |
| [provider-contract.md](provider-contract.md)             | 媒体 Provider 与元数据 Provider 契约             |
| [frontend.md](frontend.md)                               | 映集前端整合规则                                 |
| [novel-source-import-report.md](novel-source-import-report.md) | XIU2 小说书源导入、可读状态与验收结果 |
| [testing.md](testing.md)                                 | 测试流程与人工验证清单                           |
| [tasks.md](tasks.md)                                     | 任务与受外部授权限制的项目                       |
| [deployment.md](deployment.md)                           | 旧部署说明（已由内部文档取代，保留迁移专项备注） |
| [DEPENDENCIES.md](DEPENDENCIES.md)                       | 直接依赖登记                                     |
| [LICENSE_COMPLIANCE.md](LICENSE_COMPLIANCE.md)           | 许可证合规评估                                   |
| [OPEN_SOURCE_ATTRIBUTION.md](OPEN_SOURCE_ATTRIBUTION.md) | 开源署名                                         |
| [open-source-evaluation.md](open-source-evaluation.md)   | 开源方案选型                                     |
| [test-reports/](test-reports/2026-10-17-production.md)   | 测试报告                                         |

## 内部文档

入口：[internal/README.md](internal/README.md)。

## 校验

`node scripts/check-docs.mjs` 检查所有 Markdown 的相对链接与标题锚点（CI 的 `docs` 任务会运行）。
