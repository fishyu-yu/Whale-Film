# Internal contributing guide

Whale-Film (code name CineFlow) is proprietary commercial software maintained by an internal team. This guide is for those maintainers; external contributions are not solicited.

## Where to start

| Need                            | Document                                                               |
| ------------------------------- | ---------------------------------------------------------------------- |
| Set up a development machine    | [development guide](docs/internal/deployment/development.md)           |
| Branches and commit messages    | [Git workflow](docs/internal/github/git-workflow.md)                   |
| Open and review pull requests   | [pull request workflow](docs/internal/github/pull-request-workflow.md) |
| File bugs, features, doc issues | [issue workflow](docs/internal/github/issue-workflow.md)               |
| Cut a release                   | [release process](docs/internal/github/release-process.md)             |
| Rules for AI coding agents      | [AGENTS.md](AGENTS.md)                                                 |

## Workflow in short

1. Branch from `main`: `feat/<topic>`, `fix/<topic>`, `refactor/<topic>`, `docs/<topic>`, `chore/<topic>`.
2. One logical change per commit, written as a [Conventional Commit](https://www.conventionalcommits.org/): `fix(player): handle expired playback session`. Messages such as "update" or "fix bugs" are not accepted.
3. Before pushing:

   ```bash
   npm run format:check && npm run lint && npm run typecheck && npm test && git diff --check
   ```

   Also `npm run test:e2e` when touching auth, playback, admin or catalog pages, and `node scripts/check-docs.mjs` when touching Markdown.

4. Open a pull request with a Conventional Commit title and fill in the template. CI must pass (docs/shell/YAML checks, PR title, lint, types, tests, licence check, audit, build, E2E, Docker build and Compose validation).

## Dependencies

- Prefer a maintained, permissively licensed package over custom code ("integration first, custom code last").
- Read the package's own LICENSE file, not just the registry badge. Accept MIT, BSD, ISC, Apache-2.0 and similar permissive licences; do not add GPL/LGPL/AGPL, SSPL or non-commercial code.
- Record new direct dependencies in [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md), then run `npm run license:check` and `node scripts/generate-notices.mjs`.

## Media providers

New providers implement the contract in [docs/provider-contract.md](docs/provider-contract.md), use the provider's **official** API or SDK under its terms, and add contract tests. Cookie-based, captured-token, reverse-engineered or otherwise unauthorised access is never merged. `QuarkProvider` stays disabled until Quark grants written authorisation and documents an API.

## Frontend

The public site uses the 映集 design. Read [docs/frontend.md](docs/frontend.md) first: keep the original stylesheets unchanged, put adjustments in `bridge.css`, and reuse the original class names.

## Database

Change `prisma/schema.prisma`, then `npm run db:migrate -- --name <change>` and commit the generated migration. Never edit applied migrations. Keep migrations backward compatible (see [rollback](docs/internal/deployment/rollback.md)).

## Content and secrets

Do not commit copyrighted media, posters or subtitles. Demo content must be openly licensed and attributed. Never commit `.env`, credentials, tokens, cookies or database dumps; see [secrets management](docs/internal/security/secrets-management.md). Report security problems privately ([SECURITY.md](SECURITY.md)).
