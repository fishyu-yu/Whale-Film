# 版本与发布流程（内部）

## 1. 版本号（Semantic Versioning 2.0.0）

格式 `MAJOR.MINOR.PATCH[-prerelease]`：

| 位         | 何时递增                                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| MAJOR      | 不兼容的变化：需要运维手工迁移数据、移除/重命名对外接口（如 `/api/v1/catalog` 格式）、需要停机的数据库变更 |
| MINOR      | 向后兼容的新功能、新增（向后兼容的）迁移                                                                   |
| PATCH      | 向后兼容的缺陷修复、文档与依赖更新                                                                         |
| prerelease | `-rc.1`、`-beta.1`：候选版本，用于预发验证，不用于正式生产                                                 |

**当前状态**：项目处于 `0.x`（初始开发，接口可能变化）。**不要擅自宣布 `1.0.0`**——1.0.0 应在运营方确认首次正式生产发布（TMDB/媒体授权、验收、备份演练都已完成）之后由所有者决定。

> 已知不一致：`package.json` 的 `version` 仍是 `0.1.0`，而 `CHANGELOG.md` 已有 `[0.2.0] - 2026-10-17` 条目，且仓库**没有任何 Git tag / GitHub Release**。发布 `0.2.x` 之前需要由所有者决定如何对齐（例如首个 tag 直接用 `v0.3.0` 并在同一提交中更新 `package.json` 和 CHANGELOG）。不要凭空补打历史 tag。

## 2. 变更日志

`CHANGELOG.md` 采用 Keep a Changelog 结构，分节：Added、Changed、Deprecated、Removed、Fixed、Security。只记录真实发生的改动；每个 PR 把条目写进 `[Unreleased]`；发布时把 `[Unreleased]` 重命名为 `[x.y.z] - YYYY-MM-DD`，并新建空的 `[Unreleased]`。安全修复写在 Security 节，在受影响实例都完成修补前不要描述利用细节。

## 3. 发布清单

复制到发布 Issue 或 PR 中逐项勾选。

**准备**

- [ ] 目标提交在 `main` 上，`CI` 全绿（含 `build · e2e`、`docker build · compose config`）
- [ ] 版本号确定，`package.json` 的 `version` 已更新（`package-lock.json` 同步：`npm version <x.y.z> --no-git-tag-version`）
- [ ] `CHANGELOG.md` 已整理为 `[x.y.z] - 日期`，包含 Security / 破坏性变更说明
- [ ] 新迁移已审阅，是否向后兼容已记录（决定回滚方式，见 [rollback.md](../deployment/rollback.md)）
- [ ] `.env.example`、`docs/` 与代码一致；新增环境变量已写入 [production.md §5](../deployment/production.md#5-环境变量)
- [ ] 依赖许可证检查通过，`THIRD_PARTY_NOTICES.md` 已更新（`node scripts/generate-notices.mjs`）
- [ ] 第三方授权状态未变（TMDB / 夸克），或变化已记录

**打标签**

- [ ] 在 `main` 的目标提交上创建**带注释**的标签：`git tag -a vX.Y.Z -m "vX.Y.Z"`；标签一旦推送就**不可变**（不移动、不删除；发现问题发布新的补丁版本）
- [ ] 推送标签（需要所有者授权）：`git push origin vX.Y.Z`，触发 `Release check` 工作流（校验版本号 = package.json、CHANGELOG 有条目、构建 runner 与 migrate 镜像，**不推送镜像、不部署**）

**部署**

- [ ] 预发环境用同一 tag 完整验证（含迁移、回归）
- [ ] 生产前备份完成并通过 `restore-verify.sh`（[backup-recovery.md](../operations/backup-recovery.md)）
- [ ] 回滚准备：旧版 SHA/镜像标签已记录
- [ ] 维护窗口通知
- [ ] 按 [upgrade.md](../deployment/upgrade.md) 在生产部署该 tag（`git checkout --detach vX.Y.Z`）
- [ ] [production.md §10](../deployment/production.md#10-部署验收清单) 验收通过；观察 15–30 分钟

**发布说明**

- [ ] 在 GitHub 创建 Release（草稿 → 审核 → 发布），说明取自 CHANGELOG：亮点、升级注意事项（迁移、环境变量）、已知问题、回滚方式
- [ ] 不在发布说明中放入密钥、内部主机信息

## 4. 镜像与制品

当前部署在服务器上从源码构建镜像（`docker compose build`），**没有镜像仓库**。因此“发布镜像”目前等同于“服务器上用 tag 构建”。引入镜像仓库（如 GHCR）后：在 `Release check` 之后增加推送镜像（使用 `GITHUB_TOKEN`，权限 `packages: write` 只授予该 job，镜像按 tag 与 digest 固定），服务器改为拉取指定 digest。这需要所有者确认后实现。

## 5. 自动化与 CD 的边界

- `CI`：每个 PR 和 `main` 推送运行；
- `Release check`：打标签或手动触发，只验证、不发布、不部署；
- 生产部署：**手动**，按 [upgrade.md](../deployment/upgrade.md)。如果以后实现自动部署，必须使用有审核人的受保护 Environment（`production`），触发方式为手动或打标签后审批，包含：明确版本、发布前验证、迁移、健康检查、结果通知、回滚入口；默认不启用无人审核的自动生产发布。

## 6. 热修复

从最近的发布 tag 创建 `fix/<topic>` 分支（如果 `main` 已有未发布改动，则从 tag 拉 `release/<x.y>` 分支），修复 → PR → 发布新的 PATCH 版本，之后把修复合回 `main`。
