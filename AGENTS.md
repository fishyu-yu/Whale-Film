<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# CineFlow — rules for AI coding agents

These rules apply to Claude Code and any other agent working in this repository.

## Principles

1. **Open source first, integration first, custom code last.** Before writing a feature, check whether an installed dependency already provides it (Better Auth for auth/RBAC, Video.js for playback, Prisma for data, Zod for validation, shadcn/ui for UI). Add new dependencies only after checking their LICENSE file, maintenance and security, and record them in `docs/DEPENDENCIES.md`.
2. **Licences.** Never copy third-party source without its licence and attribution. Do not add AGPL/GPL/non-commercial code. Run `npm run license:check` after dependency changes and regenerate notices with `node scripts/generate-notices.mjs`.
3. **Media authorisation.** Never implement provider access through cookies, captured tokens, private/undocumented APIs, reverse engineering or client emulation. `QuarkProvider` stays UNSUPPORTED until an official, authorised API exists (see `docs/provider-contract.md`).
4. **Content.** Do not add copyrighted video, posters or subtitles. Demo media must be openly licensed with attribution recorded in `src/server/providers/demo-files.ts`.
5. **Honesty.** Docs must match the code. Never claim a test passed without running it; say what was not verified.

## Next.js specifics (16.x, Cache Components on)

- Request-time data (session, DB queries, `params`, `searchParams`, `usePathname`) must sit behind a `<Suspense>` boundary; pages rely on `src/app/loading.tsx`.
- `middleware` is now `proxy`; route segment `dynamic`/`revalidate` exports are not available with Cache Components.
- Use `refresh()` from `next/cache` in Server Actions to update the current route; `after()` for post-response work.

## Code layout and conventions

- Authorisation goes through `src/server/session.ts` (`requireUser`, `requireAdmin`). Every Server Action re-checks permissions; never trust client state.
- Admin mutations live in `src/app/admin/actions.ts`, return `ActionState` for `<ActionForm>`, and call `audit()`.
- Modules used by scripts/tests (`crypto.ts`, `providers/*`, `media-parse.ts`, `sync-core.ts`) must not import `server-only` or `@/lib/db`; inject the Prisma client instead.
- Provider secrets are encrypted with `encryptJson` and never returned to the browser.
- Do not edit `src/components/ui/*` by hand; regenerate with the shadcn CLI.
- Do not edit `src/generated/*` (Prisma output) or existing migrations; create a new migration with `npm run db:migrate -- --name <change>`.
- UI text is Simplified Chinese; code, comments and commit messages are English.

## Before committing

```bash
npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check
```

Run `npm run test:e2e` for changes to auth, playback, admin or catalog pages (needs a seeded database and a running server).

## Git

- GitHub Flow: `main` is always deployable; work on `feat/*`, `fix/*`, `refactor/*`, `docs/*`, `chore/*`.
- Conventional Commits (`feat(player): ...`), one logical change per commit.
- Never force-push, rewrite published history, delete branches on the remote, or commit `.env` / credentials. Do not push without explicit permission.
