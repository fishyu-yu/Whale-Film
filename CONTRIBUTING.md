# 贡献与 Git 规范

本文件是本仓库唯一的 Git 与协作规范入口。`docs/internal/github/` 下的英文文档属于 Next.js 产品线的历史资料，与本文冲突时以本文为准。

适用范围：所有分支、所有提交者（含自动化脚本与 AI 代理）。规范的目的只有三条：历史可读、回滚可做、评审省时间。

## 仓库构成

| 目录                   | 内容                                                   | 主开发线     |
| ---------------------- | ------------------------------------------------------ | ------------ |
| `frontend/`            | 映集静态前端（HTML/CSS/ES Module、`serve.mjs` 静态服务） | 是           |
| `backend/`             | 映集 Node.js 24 API 服务（`backend/server.js`）          | 是           |
| `scripts/`、`test/`    | 数据导入、迁移、基准与测试                             | 是           |
| `deploy/`              | 生产配置示例、systemd、Nginx、数据库权限               | 是           |
| `docs/`                | 映集设计与验证文档                                     | 是           |
| `src/`、`prisma/`      | Next.js 版 Whale-Film（另一条产品线）                  | 否，冻结维护 |

两个产品线的代码不要混在同一个提交里：提交信息用 scope 区分（`web` 与 `next`）。

## 分支模型

- `main`：随时可部署的稳定线，受保护，只接受合并，不直接提交。
- `beta`：预发验证线，用于上线前联调。
- 工作分支：从 `main` 切出，命名 `<type>/<简短主题>`，小写英文与连字符。

| 前缀        | 用途                       | 示例                              |
| ----------- | -------------------------- | --------------------------------- |
| `feat/`     | 新功能                     | `feat/reading-manga-sources`      |
| `fix/`      | 缺陷修复                   | `fix/virtual-grid-scroll-restore` |
| `refactor/` | 不改变行为的重构           | `refactor/catalog-routes`         |
| `perf/`     | 性能优化                   | `perf/candidate-set-reuse`        |
| `docs/`     | 文档                       | `docs/git-workflow`               |
| `chore/`    | 构建、依赖、配置、忽略规则 | `chore/git-ignore-rules`          |
| `test/`     | 仅测试                     | `test/reading-service`            |

规则：

1. 一个分支只做一件事，生命周期尽量不超过一周；长期分支必须拆。
2. 分支合并后立即删除远端分支，避免仓库里堆积僵尸分支。
3. 禁止在 `main` 上 `git push --force`；确需改写历史时先开分支并在群里说明。

## 提交信息

采用 [Conventional Commits](https://www.conventionalcommits.org/)，格式：

```
<type>(<scope>): <主题>

<正文：为什么改、改了什么、影响范围>

<附注：BREAKING CHANGE / Refs / Co-authored-by>
```

硬性要求：

- `type` 取 `feat`、`fix`、`refactor`、`perf`、`test`、`docs`、`chore`、`build`、`ci`、`revert`。
- `scope` 见下表，无法归类可省略，但不要自造同义词。
- 主题不超过 72 字符，中文可用，句末不加句号，动词开头，描述结果而非过程。
- 禁止 `update`、`修改`、`fix bug`、`提交`、`123` 这类无信息量的主题。
- 正文说明动机与验证方式；只改一行的修复可以不写正文，但必须能从上文看出影响面。
- 破坏性变更必须在 footer 写 `BREAKING CHANGE: 说明`，并同步迁移说明。
- 一次提交只做一件事：格式化、重命名与逻辑改动分开提交。做不到拆分时，在正文里说明原因。

| scope     | 覆盖范围                                            |
| --------- | --------------------------------------------------- |
| `web`     | 前台页面与交互（`frontend/app.js`、`index.html`、样式） |
| `admin`   | 管理后台                                            |
| `catalog` | 片库、筛选、分页、服务端缓存                        |
| `reading` | 漫画、小说来源与阅读器                              |
| `auth`    | 注册登录、会话、限流                                |
| `db`      | 迁移脚本、索引、数据导入                            |
| `assets`  | 图片与静态素材                                      |
| `deploy`  | 部署配置、运维脚本                                  |
| `git`     | 忽略规则、钩子、仓库配置                            |
| `docs`    | 文档                                                |
| `next`    | Next.js 产品线                                      |

示例：

```
feat(reading): 接入漫画与小说来源和章节阅读

后台可维护 Suwayomi 与 Any Reader/ESO 来源，前台按来源加载章节并记录进度。
新增 005/006 迁移，作品表按影视/漫画/小说拆分。

Refs: docs/漫画小说接入.md
```

```
fix(catalog): 列数变化时保持可见影片位置

虚拟列表按行高重新计算后会把视口跳回顶部，改为复用首个可见项锚点。
验证：test/virtual-grid.test.mjs 10 项通过；1920/2560 两档实测无跳动。
```

## 钩子与本地配置

首次克隆后执行一次：

```bash
git config core.hooksPath .githooks
```

`commit-msg` 钩子会校验提交信息格式，不合规直接拒绝提交。临时绕过用 `git commit --no-verify`，但合并到 `main` 前必须改写成合规信息。

同时建议：

```bash
git config pull.rebase true      # 拉取用 rebase，避免无意义的合并提交
git config core.autocrlf false   # 换行交给 .gitattributes
```

## 提交前自检

```bash
git diff --check                    # 空白与冲突标记
git status --short                  # 确认没有把截图、日志、.env 带进来

cd backend && npm test             # 需要 TEST_DATABASE_URL 或 DATABASE_URL
```

涉及前台交互与虚拟滚动的改动，额外跑 `node --test test/virtual-grid.test.mjs`（无需数据库）；涉及迁移的改动，必须跑 `node --test test/migration.test.mjs` 并在正文写明迁移版本。

## 分支合并与评审

1. 推分支 → 开 PR，标题同样使用 Conventional Commits 格式。
2. PR 描述写清：改了什么、为什么、怎么验证、影响面（含迁移/配置变更）。
3. 至少一人 review；涉及权限、会话、支付或数据迁移的改动需要两人。
4. 合并前先把 `main` rebase 进分支，解决冲突后再合并。
5. 合并方式：功能分支用 `--no-ff` 保留合并点；单提交的小修可以 squash。
6. 合并后删除远端分支，本地 `git branch -d`。

## 版本与发布

- 版本号 `vX.Y.Z`：破坏性变更升 X，新功能升 Y，修复升 Z。
- 发布提交同步更新 `CHANGELOG.md` 与对应 `docs/` 文档，再打 tag：`git tag -a v0.9.0 -m "v0.9.0"`。
- 上线顺序：`beta` 验证 → 打 tag → 合并 `main` → 部署。

## 大文件与素材

- 单文件超过 5 MB 需要在 PR 里说明来源与用途；超过 50 MB 一律不入库，改走对象存储。
- 正式图片放 `frontend/assets/`，命名用内容哈希或语义名；调试截图、验收图留在本机（已在 `.gitignore` 中排除）。
- 禁止提交 `node_modules/`、数据库文件、`*.log`、`.env*`（示例文件除外）。

## 自动化与 AI 协作

- 由脚本或 AI 生成的提交同样受本规范约束，提交者需对内容负责。
- 自动化提交前必须通过 `git diff --check` 与相关测试；不得提交"待整理"的中间状态。
- AI 生成的提交需要在正文注明生成方式与人工复核结论，例如 `Reviewed-by: <姓名>`。
