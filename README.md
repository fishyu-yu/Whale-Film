# Whale-Film

[简体中文](README.zh-CN.md)

A media streaming platform built around curated catalog management, metadata integration and authorised cloud-storage media sources. The site stores no video files: administrators connect authorised sources, the server issues short-lived playback authorisations, and the browser streams from the provider directly.

> Proprietary commercial software. Internal repository; this README is a map, not a self-hosting guide. Deployment and operations documents are internal: see [docs/internal](docs/internal/README.md).
>
> The project is pre-release (`0.x`). Some integrations depend on third-party authorisation that has not been granted (see [Project status](#project-status)). The code name used in package metadata and Docker Compose is **CineFlow**.

## Overview

Whale-Film gives viewers a catalog to browse, search, favourite and resume, and gives administrators one place to maintain a global title library, connect media sources and review automatic file matches.

- **Browsing** - spotlight home page, shelves, a filterable library (channel, country, genre, year, language, sort) and live search, in the 映集 (Whale-Film) design.
- **Catalog** - titles, seasons and episodes with publish/unpublish, per-title playback rights and curated ordering.
- **Metadata** - TMDB search, preview, import and per-field refresh with administrator overrides; a bundled open-movies metadata provider for development.
- **Media sources** - a provider contract with Demo, S3-compatible and Quark (extension point only) implementations.
- **Matching** - paginated, resumable file sync, filename parsing (including Chinese season/episode naming), confidence scoring and a manual review queue.
- **Playback** - Video.js 10 player (MP4, WebM, HLS), resume, next episode, explicit error codes and automatic recovery from expired URLs.
- **Accounts** - registration, sign-in, administrator role, banning; favourites and watch history per account.

## Features by module

| Module          | What exists in the code                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public site     | `/`, `/library`, `/title/[slug]` (detail dialog), `/watch/[slug]`, `/favorites`, `/history`, `/login`, `/register`, `/credits`, `/about`, `/open-source`      |
| Admin console   | `/admin`: titles with seasons/episodes, metadata search and import, sources, providers overview, files and mapping, match review, sync jobs, users, audit log |
| Metadata        | TMDB API v3 client (server-side), field-level override protection, batch refresh; zh-CN first with per-field fallback                                         |
| Media providers | `DemoProvider` (openly licensed films), `S3Provider`, `QuarkProvider` (disabled, see status)                                                                  |
| Playback        | `POST /api/playback` issues an HMAC-signed token; `GET /api/stream/{token}` redirects (302) to the provider URL; progress saved via `POST /api/progress`      |
| Operations      | `GET /api/health`, scheduled sync via `POST /api/cron/sync`, audit log, structured logs (pino)                                                                |

Details: [architecture](docs/architecture.md), [HTTP interfaces](docs/api.md), [provider contract](docs/provider-contract.md).

## Architecture

```mermaid
flowchart LR
  B[Browser] -- HTTPS --> C[Caddy]
  C --> A["Next.js app (pages, Server Actions, /api)"]
  A --> D[(PostgreSQL)]
  A -- provider API --> P["Media provider (S3, ...)"]
  A -. metadata .-> T[TMDB API]
  B -. "video bytes via 302" .-> P
  M[migrate job] --> D
```

| Layer          | Technology (from `package.json` and the Dockerfile)                                     |
| -------------- | --------------------------------------------------------------------------------------- |
| Web + API      | Next.js 16 (App Router, Cache Components, standalone output), React 19, TypeScript      |
| Public UI      | 映集 design (Abyss theme, MIT); admin console with Tailwind CSS and shadcn/ui           |
| Database       | PostgreSQL 17, Prisma 7 with the `pg` adapter, SQL migrations in `prisma/migrations`    |
| Authentication | Better Auth (email + password, admin plugin)                                            |
| Player         | Video.js 10 with hls.js                                                                 |
| Media adapters | `MediaProvider` contract; S3 through AWS SDK v3                                         |
| Runtime        | Node.js 24 container, Docker Compose (`db`, `migrate`, `app`, `caddy`), Caddy for HTTPS |
| Quality        | Vitest, Playwright, ESLint, Prettier, GitHub Actions                                    |

## Screenshots

No product screenshots are committed to the repository yet. Poster artwork in `public/media/` is supplied by the site owner and is not a screenshot of the product.

## Project status

**Implemented**

- Catalog, library filters, search, detail pages, favourites, watch history and resume.
- Accounts and the administrator console, with audit logging.
- Media source management, paginated resumable sync, filename parsing and match review.
- TMDB client and import/refresh workflow (verified with contract mocks only).
- Playback sessions, error codes, format selection and playback probe.
- Docker Compose stack with PostgreSQL, one-shot migrations and Caddy; CI for lint, types, tests, build, E2E, audit, licence check and image builds.

**In development or unverified**

- S3 provider: tested with mocks, not yet against a real bucket.
- Docker Compose deployment: images are built in CI, but `docker compose up` has not yet been run on a production server.
- The 54 catalog titles from the 映集 data have metadata and artwork but no media; only the 7 demo open films are playable.
- Email verification, password reset, subtitles, bulk admin operations, playback-session cleanup.

**Blocked by third-party authorisation**

- **TMDB in production** requires a separate written commercial agreement with TMDB. Until the operator confirms one (`TMDB_COMMERCIAL_LICENSE_CONFIRMED`), production calls are blocked by design. No real TMDB call has been made from this project.
- **Quark Drive**: no official, documented API that allows server-side access and public playback has been found. `QuarkProvider` stays disabled (`AUTHORIZATION_REQUIRED`) and will not be implemented with cookies, captured tokens or private endpoints.

The detailed task list is in [docs/tasks.md](docs/tasks.md); the latest audit is [docs/internal/project-audit.md](docs/internal/project-audit.md).

## Internal development

Maintainers: Node.js 22 or newer and PostgreSQL (a local one is started with `npm run db:dev`).

```bash
npm ci
cp .env.example .env     # then fill in the development values
npm run db:dev           # prints a local database URL for .env
npx prisma migrate deploy
npm run db:seed
npm run dev
```

Full instructions, tests and troubleshooting: [development guide](docs/internal/deployment/development.md). Production deployment is documented only in the internal [production guide](docs/internal/deployment/production.md).

## Documentation

| Topic                        | Document                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Index of all documents       | [docs/README.md](docs/README.md)                                                                                                                                 |
| Architecture                 | [docs/architecture.md](docs/architecture.md)                                                                                                                     |
| HTTP interfaces              | [docs/api.md](docs/api.md)                                                                                                                                       |
| Production deployment        | [docs/internal/deployment/production.md](docs/internal/deployment/production.md)                                                                                 |
| Development environment      | [docs/internal/deployment/development.md](docs/internal/deployment/development.md)                                                                               |
| Upgrade / rollback / backup  | [upgrade](docs/internal/deployment/upgrade.md), [rollback](docs/internal/deployment/rollback.md), [backup](docs/internal/operations/backup-recovery.md)          |
| Troubleshooting              | [docs/internal/operations/troubleshooting.md](docs/internal/operations/troubleshooting.md)                                                                       |
| Git, pull requests, releases | [git](docs/internal/github/git-workflow.md), [pull requests](docs/internal/github/pull-request-workflow.md), [releases](docs/internal/github/release-process.md) |
| Security                     | [SECURITY.md](SECURITY.md), [secrets management](docs/internal/security/secrets-management.md)                                                                   |
| Contributing (internal)      | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                                                                               |
| Change log                   | [CHANGELOG.md](CHANGELOG.md)                                                                                                                                     |
| AI-agent rules               | [AGENTS.md](AGENTS.md)                                                                                                                                           |

## Issues and feedback

Maintainers file work through the structured forms under [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE/): [bug report](.github/ISSUE_TEMPLATE/bug_report.yml), [feature request](.github/ISSUE_TEMPLATE/feature_request.yml) and [documentation issue](.github/ISSUE_TEMPLATE/documentation.yml). Blank issues are disabled. Security problems must never go into a public issue: follow [SECURITY.md](SECURITY.md). Process: [issue workflow](docs/internal/github/issue-workflow.md).

## Licence and copyright

Whale-Film is proprietary commercial software of its owner. All rights reserved. It is not offered as open source and is not intended for public forking, redistribution or self-hosting.

Third-party open-source components keep their own licences and notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md), [docs/OPEN_SOURCE_ATTRIBUTION.md](docs/OPEN_SOURCE_ATTRIBUTION.md), [docs/LICENSE_COMPLIANCE.md](docs/LICENSE_COMPLIANCE.md).

> **Licence file status (needs owner action).** The `LICENSE` file and the `license` field in `package.json` still carry the GNU GPL-3.0 text recorded in an earlier decision (see the 0.2.0 entry in the changelog). That does not match the proprietary intent above. Documentation cannot change legal terms: the rights holder must decide and replace the licence file. Until then `LICENSE` is what the repository states. Tracked in [docs/internal/project-audit.md](docs/internal/project-audit.md).

Film titles, posters and metadata belong to their rights holders. Artwork in `public/media/` is supplied by the site owner, who states they hold the rights. Demo films are openly licensed (Blender Foundation and others) and credited on the site's `/credits` page. This product uses the TMDB API where enabled but is not endorsed or certified by TMDB.
