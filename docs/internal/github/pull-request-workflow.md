# Pull Request 工作流（内部）

模板：[`.github/PULL_REQUEST_TEMPLATE.md`](../../../.github/PULL_REQUEST_TEMPLATE.md)。分支与提交规范见 [git-workflow.md](git-workflow.md)。

## 1. 创建 PR 之前

```bash
git fetch origin && git rebase origin/main        # 未发布的本地分支可以 rebase；已被他人使用的分支改用 merge
npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check
npm run test:e2e                                  # 改动认证、播放、后台、目录页面时
node scripts/check-docs.mjs                       # 改动了文档时
```

数据库改动：用 `npm run db:migrate -- --name <change>` 生成新迁移，**不修改已有迁移**，并在干净数据库上验证 `npx prisma migrate deploy`。依赖改动：`npm run license:check`，更新 `docs/DEPENDENCIES.md`，`node scripts/generate-notices.mjs`。

## 2. 提交 PR

1. 推送分支（需要推送权限；AI 助手默认不推送，需明确授权）；
2. 在 GitHub 创建 PR，**标题使用 Conventional Commits 格式**（CI 会检查；采用 Squash Merge 时它就是最终提交信息）；
3. 填写模板各节：Summary、Related Issues、Changes、Testing（写真实执行过的命令与结果，也写“未验证”的部分）、Screenshots、Database Changes、Security Impact、Deployment Impact、Checklist；
4. 保持 PR 小而聚焦；无关改动拆分为独立 PR；
5. 草稿 PR（Draft）用于尚未准备好审核的工作。

## 3. Code Review

审核人关注：

- **正确性与测试**：行为是否符合 Issue；是否有测试覆盖；
- **安全**：是否有新的权限判断缺口（Server Action 是否 `requireAdmin`/`requireUser`）；是否引入密钥/日志泄露；Provider 变更是否使用官方授权接口（拒绝 Cookie、抓包令牌、私有接口方案）；
- **数据库**：迁移是否向后兼容、是否可在生产数据上安全执行；
- **部署影响**：环境变量、Dockerfile/Compose/Caddy 变化是否同步更新了文档与 `.env.example`；
- **依赖与许可证**：新依赖是否必要、是否为宽松许可证（不接受 GPL/LGPL/AGPL、SSPL、非商业许可）（见 [docs/LICENSE_COMPLIANCE.md](../../LICENSE_COMPLIANCE.md)）；
- **文档**：是否与代码一致。

CODEOWNERS 指定的路径（`.github/`、`Dockerfile`、`docker-compose.yml`、`deploy/`、`scripts/backup/`、迁移、加密与 Provider 代码、`SECURITY.md`、`LICENSE`）必须由代码所有者审核。

## 4. 请求修改与更新

- 审核人用 “Request changes” 明确列出必须修改项，区分必须与建议；
- 作者在原分支追加提交回应（审核期间尽量不要 force push，让审核人看到增量）；每条评论回复或标记已解决；
- 作者不能批准自己的 PR。

## 5. CI 通过

合并前以下检查必须全部通过（见 `.github/workflows/ci.yml`）：`conventional PR title`、`docs · shell · yaml`、`lint · typecheck · unit tests · license`（含 `npm audit` 高危检查）、`build · e2e`、`docker build · compose config`。CI 失败时在 PR 中修复，不要绕过。CI 使用的是测试专用值，不会接触生产密钥；不要把生产密钥配置给 PR 触发的工作流。

## 6. 合并

- 默认 **Squash and merge**，提交信息 = PR 标题 + 简要正文（保留 `Closes #N`）；
- 合并后删除分支（可启用自动删除）；
- 影响生产的改动：合并 ≠ 部署。部署按 [upgrade.md](../deployment/upgrade.md) 单独执行，不会自动触发。

## 7. 关联 Issue 与发布

- `Closes #N` 在合并时自动关闭 Issue；需要部署后才能验证的 Issue，改用 `Refs #N`，部署验证后手动关闭；
- 面向用户或运维的变更，在 PR 中更新 `CHANGELOG.md` 的 `[Unreleased]`；
- 发布版本按 [release-process.md](release-process.md)。
