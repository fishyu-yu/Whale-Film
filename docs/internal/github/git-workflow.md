# Git 工作流（内部）

适合小团队的简化 GitHub Flow：`main` 始终可部署，所有改动通过短生命周期分支和 Pull Request 合入。

## 1. 分支

| 分支               | 用途                             | 说明                              |
| ------------------ | -------------------------------- | --------------------------------- |
| `main`             | 唯一长期分支，始终可部署         | 受保护；所有部署的 tag 都从这里打 |
| `feat/<topic>`     | 新功能                           |                                   |
| `fix/<topic>`      | 缺陷修复                         |                                   |
| `refactor/<topic>` | 不改变行为的重构                 |                                   |
| `docs/<topic>`     | 文档                             |                                   |
| `chore/<topic>`    | 工具、依赖、CI、杂项             |                                   |
| `release/<x.y>`    | **仅在需要**对旧版本打补丁时创建 | 默认不用                          |

规则：分支名小写、用连字符，描述主题（`fix/stream-token-expiry`，不要 `fix/bug1`）；分支尽量活不过几天；合并后删除。仓库里已有的非规范分支名（如 `claude/*`、`beta`）属于历史遗留，新工作不要沿用。

## 2. Commit 规范（Conventional Commits）

格式：`<type>(<scope>): <summary>`，英文、祈使句、不超过约 72 个字符，不以句号结尾。需要时在空行后写正文（说明“为什么”）和 `BREAKING CHANGE:` 页脚。

| type       | 用于                           | 示例                                            |
| ---------- | ------------------------------ | ----------------------------------------------- |
| `feat`     | 新功能                         | `feat(catalog): add genre filter`               |
| `fix`      | 缺陷修复                       | `fix(player): handle expired playback session`  |
| `docs`     | 仅文档                         | `docs(deploy): add production deployment guide` |
| `chore`    | 杂项（依赖、配置、仓库管理）   | `chore(github): add issue templates`            |
| `refactor` | 重构                           | `refactor(sync): extract cursor handling`       |
| `test`     | 测试                           | `test(metadata): cover TMDB 429 retry`          |
| `perf`     | 性能                           | `perf(catalog): avoid N+1 on season list`       |
| `build`    | 构建系统、Dockerfile、依赖打包 | `build(docker): pin base image digest`          |
| `ci`       | CI 配置                        | `ci: add docs link check`                       |
| `revert`   | 回退                           | `revert: feat(catalog): add genre filter`       |

常用 scope：`readme`、`deploy`、`ops`、`security`、`release`、`github`、`catalog`、`player`、`admin`、`auth`、`providers`、`metadata`、`sync`、`db`、`docker`。

要求：一个 commit 只做一件逻辑上完整的事；不要提交 “update”“fix bugs” 之类的信息；不要在提交中包含 `.env`、密钥、数据库导出。**本项目的提交不添加 AI 工具的共同作者（Co-Authored-By）署名**，提交作者使用仓库所有者的 GitHub noreply 身份。

### 自动检查

仓库**没有**安装 Husky / commitlint（避免引入额外的开发依赖）。当前的强制手段：

- CI 的 `conventional PR title` 检查要求 PR 标题符合上述格式（采用 Squash Merge 时，PR 标题即最终提交信息）；
- 提交前自行运行：`npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check`（见 AGENTS.md）。

如果之后需要本地钩子，再评估 Husky + commitlint，并按 [docs/DEPENDENCIES.md](../../DEPENDENCIES.md) 登记许可证后引入。

## 3. 日常流程

```bash
git switch main && git pull --ff-only
git switch -c fix/<topic>
# ...修改，小步提交...
git push -u origin fix/<topic>        # 仅在获得推送许可后（见 AGENTS.md）
# 在 GitHub 上创建 PR，见 pull-request-workflow.md
```

**禁止**：强制推送（`--force`）、改写已发布历史、删除远程分支（合并后的清理由维护者在 GitHub 界面完成）、在 `main` 上直接提交、提交 `.env`。需要整理本地未发布的提交（如 squash）是允许的，但不要对已推送并被他人使用的分支这样做。

## 4. 合并方式

推荐 **Squash and merge**：每个 PR 在 `main` 上是一个 Conventional Commit，历史清晰、易于回滚（`git revert <sha>`）。当前历史中有合并提交（`Merge branch ...`），这是早期工作方式，**不要求改写**。若 PR 内的多个 commit 本身都符合规范且有独立价值，维护者可选择 Rebase and merge。

## 5. GitHub 仓库设置检查清单

以下设置无法通过提交代码完成，需要仓库管理员在 GitHub 网页上手动配置。**本次审计未能访问 GitHub 设置，以下均未配置/未验证。**

| #   | 位置（Settings →）                                   | 建议                                                                                                                                                                           |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | General → Visibility                                 | **确认仓库为 Private**（商业闭源项目）。若曾经公开，按访问控制事件处理并轮换密钥                                                                                               |
| 2   | General → Features                                   | 启用 Issues；按需关闭 Wiki / Projects / Discussions                                                                                                                            |
| 3   | General → Pull Requests                              | 允许 Squash merge；关闭 Merge commit（可选）；启用 “Automatically delete head branches”                                                                                        |
| 4   | Branches → Add ruleset / protection for `main`       | 要求 PR 合并；要求 1 位审核；要求状态检查通过（`CI` 各 job：docs、pr-title、checks、e2e、docker）；要求分支为最新；禁止 force push；禁止删除；限制直接推送；要求解决所有会话   |
| 5   | 同上                                                 | “Require review from Code Owners” 对应 `.github/CODEOWNERS`。**只有一位维护者时，作者不能批准自己的 PR**——要么增加第二位审核人，要么暂不勾选该项并允许管理员绕过（记录为例外） |
| 6   | Code security → Private vulnerability reporting      | **启用**（SECURITY.md 依赖它）                                                                                                                                                 |
| 7   | Code security → Secret scanning + Push protection    | 启用（私有仓库需要 GitHub Advanced Security / 套餐支持，不支持则改用本地 gitleaks）                                                                                            |
| 8   | Code security → Dependabot alerts / security updates | 启用（`.github/dependabot.yml` 管理版本更新）                                                                                                                                  |
| 9   | Actions → General                                    | 工作流默认权限设为 “Read repository contents”；对 fork 的 PR 要求审批（私有仓库通常无 fork）；允许的 Actions 限制为 GitHub 官方 + 已审核的第三方                               |
| 10  | Environments                                         | 创建 `production`（必选审核人、仅允许 `main`/tag），日后部署工作流使用；Secrets 放在 Environment 中                                                                            |
| 11  | Deploy keys                                          | 每台服务器一个只读 Deploy Key，不勾选写权限；定期审查                                                                                                                          |
| 12  | Collaborators / Teams                                | 最小权限；所有成员启用 MFA                                                                                                                                                     |
| 13  | Labels                                               | 按 [issue-workflow.md](issue-workflow.md#3-标签) 创建                                                                                                                          |

完成后在发布记录中记录日期和执行人。
