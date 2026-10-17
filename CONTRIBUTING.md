# Contributing to CineFlow

## Setup

See the README “快速开始”. You need Node.js ≥ 22 and a PostgreSQL database (`npm run db:dev` starts a local one without Docker).

## Workflow

1. Branch from `main`: `feat/<topic>`, `fix/<topic>`, `refactor/<topic>`, `docs/<topic>` or `chore/<topic>`.
2. Make one logical change per commit, using [Conventional Commits](https://www.conventionalcommits.org/):
   `feat(catalog): add genre filter`, `fix(player): handle expired playback session`, `docs(license): ...`.
   Messages such as “update”, “fix bugs” or “changes” are not accepted.
3. Before pushing run:

   ```bash
   npm run format:check
   npm run lint
   npm run typecheck
   npm test
   git diff --check
   ```

   and `npm run test:e2e` when touching auth, playback, admin or catalog pages.

4. Open a pull request. CI must pass (lint, typecheck, tests, build, E2E, audit, licence check, Docker build).

## Dependencies

- Prefer a maintained, permissively licensed package over custom code.
- Read the package's LICENSE file (not just the GitHub badge). CineFlow is proprietary, closed-source software: dependencies must permit closed-source commercial use (MIT, BSD, ISC, Apache-2.0, ...); GPL, AGPL, SSPL and non-commercial licences are not accepted.
- Record new direct dependencies in `docs/DEPENDENCIES.md`, run `npm run license:check` and `node scripts/generate-notices.mjs`.

## Media providers

New providers implement the contract in `docs/provider-contract.md`, use the provider's official API/SDK under its terms, and add contract tests. Cookie-based, reverse-engineered or otherwise unauthorised access will not be merged.

## Frontend

The public site uses the 映集 design. Read `docs/frontend.md` first: keep the original stylesheets unchanged, put adjustments in `bridge.css`, and reuse the original class names.

## Content

Do not commit copyrighted media, posters or subtitles. Demo content must be openly licensed and attributed.

## Database

Change `prisma/schema.prisma`, then `npm run db:migrate -- --name <change>`; commit the generated migration. Never edit applied migrations.
