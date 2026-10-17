# Issue 工作流（内部）

Issue 用于跟踪缺陷、功能和文档问题。模板位于 [`.github/ISSUE_TEMPLATE/`](../../../.github/ISSUE_TEMPLATE/)，已关闭空白 Issue，必须使用结构化表单。

## 1. 选择模板

| 情况                               | 模板                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 行为与预期不符、报错、数据异常     | Bug report（`bug_report.yml`）                                                                                           |
| 新功能或改进                       | Feature request（`feature_request.yml`）                                                                                 |
| 文档缺失、错误、命令跑不通         | Documentation issue（`documentation.yml`）                                                                               |
| **安全漏洞、密钥/Cookie/令牌泄露** | **不要建 Issue**。使用 “Report a security vulnerability”（私密漏洞报告）链接，流程见 [SECURITY.md](../../../SECURITY.md) |

提交前：搜索重复 Issue；**脱敏**（Cookie、令牌、密钥、签名/播放 URL、`.env`、真实用户邮箱、生产数据库内容、服务器地址）。已经贴出了敏感信息：立即删除内容并按 [secrets-management.md §5](../security/secrets-management.md#5-撤销与泄露响应) 轮换，编辑历史仍可能被看到，所以轮换是必须的。

## 2. 复现 Bug

1. 在**开发环境**或预发环境复现（[development.md](../deployment/development.md)），不要在生产数据上做破坏性操作；
2. 记录最小步骤、版本（`git rev-parse --short HEAD`）、浏览器/OS；
3. 收集脱敏日志：`docker compose logs --since=15m --tail=200 app`；
4. 尝试判断是否稳定复现；写下预期与实际。

## 3. 标签

> 本次工作**没有**向 GitHub 创建标签（无 `gh` 登录/权限）。创建前先检查现有标签，避免重复：`gh label list --limit 200`。

| 类别   | 标签                                                                                                                                            | 说明                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 类型   | `bug`、`enhancement`、`documentation`、`security`                                                                                               | `bug`/`enhancement`/`documentation` 为 GitHub 默认标签，由模板自动添加 |
| 优先级 | `priority: critical`、`priority: high`、`priority: medium`、`priority: low`                                                                     | 由维护者评估后设置，不以提交者估计为准                                 |
| 状态   | `status: needs-triage`、`status: needs-info`、`status: cannot-reproduce`、`status: blocked`                                                     | `blocked` 需在评论中写明阻塞原因（如等待第三方授权）                   |
| 区域   | `area: catalog`、`area: player`、`area: auth`、`area: admin`、`area: providers`、`area: metadata`、`area: database`、`area: deploy`、`area: ci` |                                                                        |

优先级含义：**critical** = 线上不可用/数据丢失/密钥泄露，立即处理；**high** = 主要功能不可用且无变通；**medium** = 功能受损但有变通；**low** = 外观/小问题。

如已安装并登录 GitHub CLI 且有权限，可用（示例，先检查是否已存在）：

```bash
gh label create "priority: critical" --color B60205 --description "Outage, data loss or exposed secrets"
gh label create "status: needs-info" --color FBCA04 --description "Waiting for the reporter"
gh label create "area: providers" --color 1D76DB
```

## 4. 分派与处理

- 新 Issue 带 `status: needs-triage`；维护者在合理时间内评估：确认类型、设置优先级和区域、指派 **Assignee**（一个明确负责人）；
- 开始工作时在 Issue 中说明方案；大改动先讨论再写代码；
- 进行中可用 GitHub Projects 的看板或里程碑，不强制。

## 5. 关联 Pull Request

- PR 描述中写 `Closes #123`（完全解决时）或 `Refs #123`（部分相关）；合并到默认分支时 `Closes` 会自动关闭 Issue；
- 一个 PR 尽量只解决一个 Issue；
- 分支名可带编号：`fix/123-stream-token-expiry`。

## 6. 关闭

- 修复已合并并**在目标环境验证**后关闭（生产问题需部署后确认）；
- 关闭时写明修复提交/PR 和发布版本；
- 不修复的写明原因（`wontfix` 或设计如此）。

## 7. 重复 Issue

确认重复 → 评论 `Duplicate of #N` 并关闭，把有价值的补充信息搬到保留的 Issue；不要同时保留两个。

## 8. 无法复现

1. 设置 `status: cannot-reproduce` 与 `status: needs-info`，评论说明已尝试的步骤和缺少的信息（版本、日志、环境）；
2. 提交者在约 14 天内无回应则关闭，注明“信息不足，可补充后重新打开”；
3. 间歇性问题不要直接关闭：保留并记录出现的频率与线索，必要时先增加日志。

## 9. 审计发现的待处理项

本次审计发现的问题以**草稿**形式记录在 [project-audit.md](../project-audit.md)（风险清单）。**这些草稿尚未提交到 GitHub**；创建前需要仓库所有者确认，并按上文先去重。
