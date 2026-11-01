<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# CineFlow — rules for AI coding agents

These rules apply to Claude Code and any other agent working in this repository.

## Principles

1. **Open source first, integration first, custom code last.** Before writing a feature, check whether an installed dependency already provides it (Better Auth for auth/RBAC, Video.js for playback, Prisma for data, Zod for validation, shadcn/ui for UI). Add new dependencies only after checking their LICENSE file, maintenance and security, and record them in `docs/DEPENDENCIES.md`.
2. **Licences.** Whale-Film is proprietary commercial software (`LICENSE`, `package.json` `license: UNLICENSED`); do not change either without the owner. Never copy third-party source without its licence and attribution. New dependencies must be permissive (MIT, BSD, ISC, Apache-2.0, ...): do not add GPL/LGPL/AGPL, SSPL or non-commercial code. Keep the third-party notices current (`node scripts/generate-notices.mjs`).
3. **Media authorisation.** Never implement provider access through cookies, captured tokens, private/undocumented APIs, reverse engineering or client emulation. `QuarkProvider` stays UNSUPPORTED until an official, authorised API exists (see `docs/provider-contract.md`).
4. **Content.** Do not add copyrighted video, posters or subtitles on your own. Artwork in `public/media/` is supplied by the site owner, who states they hold the rights; add to it only with the owner's confirmation. Demo media must be openly licensed with attribution recorded in `src/server/providers/demo-files.ts`.
5. **Honesty.** Docs must match the code. Never claim a test passed without running it; say what was not verified.

## Next.js specifics (16.x, Cache Components on)

- Request-time data (session, DB queries, `params`, `searchParams`, `usePathname`) must sit behind a `<Suspense>` boundary; site pages rely on `src/app/(site)/loading.tsx`.
- Two root layouts: `app/(site)` (映集 styles only, no Tailwind) and `app/(console)` (`/admin`, Tailwind + shadcn/ui). See `docs/frontend.md`.
- Keep `src/styles/abyss/` and `src/styles/site/{app,catalog,cinema}.css` byte-for-byte as delivered; put adjustments in `src/styles/site/bridge.css`.
- `middleware` is now `proxy`; route segment `dynamic`/`revalidate` exports are not available with Cache Components.
- Use `refresh()` from `next/cache` in Server Actions to update the current route; `after()` for post-response work.

## Code layout and conventions

- Authorisation goes through `src/server/session.ts` (`requireUser`, `requireAdmin`). Every Server Action re-checks permissions; never trust client state.
- Admin mutations live in `src/app/(console)/admin/actions.ts`, return `ActionState` for `<ActionForm>`, and call `audit()`.
- Modules used by scripts/tests (`crypto.ts`, `providers/*`, `media-parse.ts`, `sync-core.ts`) must not import `server-only` or `@/lib/db`; inject the Prisma client instead.
- Provider secrets are encrypted with `encryptJson` and never returned to the browser.
- Do not edit `src/components/ui/*` by hand; regenerate with the shadcn CLI.
- Do not edit `src/generated/*` (Prisma output) or existing migrations; create a new migration with `npm run db:migrate -- --name <change>`.
- UI text is Simplified Chinese; code, comments and commit messages are English.

## 映集静态应用（frontend/ + backend/）

- `frontend/` 是静态前端，无构建步骤；`backend/` 只提供 `/api`、`/health`、`/catalog.json`，不要把静态文件服务加回后端。
- 前端请求统一走 `frontend/config.js` 的 `apiFetch`；不要在业务代码里硬编码后端域名。
- 本地开发：`node backend/server.js`（默认 4322）+ `node frontend/serve.mjs`（默认 4321，代理 `/api`）；生产由 nginx 分流，见 `deploy/nginx.conf`。
- 图片素材在 `frontend/assets/`；后端本地存储通过 `YINGJI_ASSETS_DIR` 写入，生产默认 S3。
- 静态应用测试：`node --test test/*.test.mjs`（数据库用例需要 `TEST_DATABASE_URL`）。

## Documentation

- **Mandatory change log (owner requirement, 2026-10-29).** In every session, read `Develop.md` before changing this project and append every actual change to its ongoing log before finishing. Cover features, UI, fixes, refactors, performance, data/migrations, dependencies, configuration, scripts, deployment, tests and documentation. Each entry must include the date, actual changes, affected files, verification performed or explicitly not performed, unresolved risks and commit status. Record partial work and cancellations accurately; never claim unrun tests passed. Keep historical records, exclude secrets, and do not substitute chat replies, Git messages or memory notes for `Develop.md`. This rule applies to the current static application and all historical/experimental product lines in this repository.

- Operator and maintainer docs live in `docs/internal/` (private; they describe deployment). Start at `docs/internal/README.md`; the documentation index is `docs/README.md`.
- Docs must match the code and say what was **not** verified. Production deployment (`docker compose up`) has not been run on a real server yet; do not write that it has.
- Never put real secrets, hostnames or IP addresses in docs, examples, issues or logs.
- Changing `Dockerfile`, `docker-compose.yml`, `deploy/Caddyfile`, `.env.example` or the backup scripts means updating `docs/internal/deployment/production.md` in the same change.
- Run `node scripts/check-docs.mjs` after editing Markdown (relative links and anchors).
- Backup scripts live in `scripts/backup/`. They only read production data; restores are manual and documented in `docs/internal/operations/backup-recovery.md`. Never add automatic restore, `migrate reset`, `db push` or `down -v` to scripts or docs as routine steps.

## Before committing

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check
```

Also `node scripts/check-docs.mjs` when Markdown changed.

For the static application (`frontend/` + `backend/`), run `node --check` on changed JS files, `node --test test/*.test.mjs` (database cases need `TEST_DATABASE_URL`), and `git diff --check`.

Run `npm run test:e2e` for changes to auth, playback, admin or catalog pages (needs a seeded database and a running server).

## Git

- GitHub Flow: `main` is always deployable; work on `feat/*`, `fix/*`, `refactor/*`, `docs/*`, `chore/*`.
- Conventional Commits (`feat(player): ...`), one logical change per commit.
- Never force-push, rewrite published history, delete branches on the remote, or commit `.env` / credentials. Do not push without explicit permission.
- Do not add `Co-Authored-By` trailers or other AI attribution to commits or PR descriptions; commits are authored by the repository owner's configured identity.
- Do not create GitHub issues, releases, labels or tags, or change repository settings, without the owner's explicit approval.
