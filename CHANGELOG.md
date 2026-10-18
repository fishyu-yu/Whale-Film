# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Player: controls stay clickable (the bar used to hide with pointer events off, so clicks landed on the video), autoplay-blocked and muted states are shown with a click-to-play / unmute button, the in-video title no longer crowds the corner, and the stage is centred with consistent rounding.
- Watch page: "返回详情" is a plain link, so the detail page no longer opens as a dialog over the playing video.
- Quark playback: HLS variants are relayed through the server with signed segment URLs; progressive mp4 is preferred.

### Added

- TVBox / 影视仓 source compatibility (`docs/internal/tvbox-architecture.md`): import TVBox JSON/XML configs (URL, file, paste; preview, versions, rollback, scheduled refresh), HTTP site types 0/1/4 (home, category, search, detail, multi-line episodes), a `tvbox` media provider that resolves play URLs at playback time (direct MP4, HLS, JSON parse interfaces) behind an SSRF-guarded relay, aggregated multi-site search with partial failure / cancel / incremental results, TMDB and catalogue matching, admin management at `/admin/tvbox`, user search and playback at `/sources`, GLOBAL and PRIVATE configs, and a player source switcher. Migration `tvbox_sources`. Spider/JAR sites need an operator-run isolated host (gateway only; no host is shipped). Tested against local mock sites only; not against real third-party sites.
- TVBox auto-publish (opt-in per GLOBAL config, default off, per-run title limit): crawls a config's sites, matches titles against the catalogue / TMDB (falling back to the site's own data), adds playable lines to the library and publishes the titles it created. Migration `tvbox_auto_publish`.
- `POST /api/playback` accepts an optional `fileId` and returns `sources[]`; new `GET /api/tvbox/search` (NDJSON) and `POST /api/tvbox/play`; `POST /api/cron/sync` also refreshes due TVBox configs.

- Backup metadata providers TVmaze (series), Wikidata/Wikipedia (movies and series, Chinese labels) and OMDb (API key), configurable in the admin console, with a shared HTTP helper that retries 429/5xx.
- Automatic matching against online metadata: after a sync, files the catalog pass could not match are searched across TMDB → TVmaze → Wikidata → OMDb → open movies and, only for a single clear high-scoring result, imported as DRAFT titles (never published, no images). Can be turned off in `/admin/metadata`.
- TMDB settings (read access token, languages, commercial-licence confirmation, attribution logo) are edited in the admin console (`/admin/metadata`) and stored encrypted in a new `AppSetting` table; `TMDB_*` environment variables remain as a fallback. Migration `app_settings`.
- Quark Drive source with QR-code login (unofficial TV-client protocol, owner decision; not verified with a real account).
- Internal operations documentation under `docs/internal/` (production, development, upgrade, rollback, backup and recovery, troubleshooting, monitoring, maintenance, secrets management, security checklist, project audit) and GitHub process docs (issues, pull requests, Git workflow, releases); `docs/api.md` and a documentation index.
- `scripts/backup/db-backup.sh` (verified `pg_dump`, checksum, optional age encryption, retention) and `scripts/backup/restore-verify.sh` (restore drill in a throwaway container). Control flow tested with stubbed `docker`/`age`; not yet run against a real Docker host and PostgreSQL.
- GitHub issue forms (bug, feature, documentation), pull request template, `CODEOWNERS`, `.editorconfig`, `CLAUDE.md`, `release.yml` (release check; no publish or deploy).
- `scripts/check-docs.mjs` (relative links and anchors) and CI jobs for docs, shell scripts, YAML, Compose validation and Conventional Commit PR titles.
- English `README.md` and `README.zh-CN.md`.
- Metadata provider layer: TMDB API v3 client (server-side, Bearer token) and a bundled open-movies provider; zh-CN first with per-field fallback; Configuration API image sizes.
- Admin metadata search, preview, duplicate check, import, link with per-field choices, single and batch refresh, field-level override protection.
- Match review queue with confidence scores; filename parsing for Chinese season/episode names, EP numbers, fansub releases, resolution and container.
- Paginated provider contract, resumable sync jobs (cursor, heartbeat, retries, log), scheduled sync via `POST /api/cron/sync`.
- Playback sessions with explicit error codes, per-title playback rights, browser-format selection and a playback probe (Range, CORS, HLS).
- `/admin/providers` overview; TMDB attribution on /credits and /about.
- Migration `20261017120000_metadata_media_integration` (additive).

### Changed

- Licence: the project is now proprietary (`LICENSE` replaced, `package.json` `license` set to `UNLICENSED`); this supersedes the GPL-3.0-only decision recorded in 0.2.0. Third-party notices are unchanged. `/open-source` page text updated.
- `docker-compose.yml`: `SEED_DEMO` and `SEED_WHALE_CATALOG` now default to `false`, so a production `migrate` run no longer creates demo content or overwrites admin edits unless explicitly enabled. Set `SEED_WHALE_CATALOG=true` once for the first import of the 54 catalog titles.
- CI: actions pinned to commit SHAs, `persist-credentials: false`, job timeouts, reusable via `workflow_call`.
- Dependabot: grouped updates, `docker-compose` ecosystem, major upgrades of Next.js, Prisma, Better Auth and PostgreSQL left to manual planning.
- `docker-compose.yml`: container log rotation (20 MB x 5 per service).
- `SECURITY.md`: private reporting steps without a published response-time promise; `docs/deployment.md` now points to the internal guides; `AGENTS.md` and `CONTRIBUTING.md` updated for the internal workflow.
- Sync no longer creates draft titles from filenames; unmatched files go to review.
- QuarkProvider reports AUTHORIZATION_REQUIRED instead of UNSUPPORTED.
- `prisma/demo-catalog.ts` moved to `src/server/metadata/open-movies-catalog.ts`.

### Fixed

- Deleting a title sends its files back to review instead of leaving them confirmed without a mapping.

## [0.2.0] - 2026-10-17

### Added

- Merged the 映集 frontend (fishyu-yu/Whale-Film) with its history and ported it to Next.js pages: spotlight home, shelves, library filters and live search, detail dialog via intercepting routes, history, favourites, sign-in and player pages in the same design.
- Separate root layouts for the public site (original styles, unmodified) and the admin console (Tailwind / shadcn/ui).
- Title fields for the frontend (countries, language, director, logo, curated order, spotlight, metadata source, external id) and the admin form for them.
- Seed import of the 54-title 映集 catalog; `/api/v1/catalog` in the original catalog.json format; generated SVG posters.
- Unit tests for catalog filtering, facets, sorting and mapping; E2E tests for the new pages.

### Changed

- The project was licensed under GPL-3.0-only (superseded by the proprietary licence, see Unreleased).
- Old routes `/movies`, `/series`, `/anime`, `/search` redirect to `/library`.

### Fixed

- P1017 connection errors with the local `prisma dev` database (configurable pool idle timeout).
- E2E cleanup verifies that test titles are actually deleted.

## [0.1.0] - 2026-10-17

### Added

- Open-source evaluation report and selection (Next.js 16, Better Auth, Video.js 10, Prisma 7, shadcn/ui, AWS SDK v3).
- PostgreSQL schema with Prisma migrations: catalog (titles, seasons, episodes), media sources, file index, sync jobs, favourites, watch progress, audit log; Better Auth models.
- Email/password authentication, sessions, admin role and banning via Better Auth.
- Media provider contract with DemoProvider (openly licensed Blender open movies and public HLS test streams), S3-compatible provider and a Quark Drive extension point that reports UNSUPPORTED.
- File index sync with filename-based auto-matching; unknown titles are created as drafts.
- Playback authorisation with short-lived HMAC tokens that redirect to the provider URL.
- Video.js 10 player with HLS, resume, progress tracking, next episode, error overlay and automatic recovery from expired sources.
- Public site: home rails, movies / series / anime lists, search and filters, title details with season and episode lists, favourites, history.
- Admin: dashboard, title CRUD and publishing, file mapping, source configuration and validation, sync jobs, user management, audit log.
- /about, /open-source and /credits pages.
- Health endpoint, security headers, Docker multi-stage image, Docker Compose stack with PostgreSQL and Caddy.
- Vitest unit and provider contract tests, Playwright end-to-end tests, GitHub Actions CI, Dependabot.
- License gate (`npm run license:check`) and THIRD_PARTY_NOTICES generator.

### Fixed

- Filename parsing no longer reads a release year as a season/episode number.
- A re-issued playback grant always remounts the media element, so failed sources reach the error overlay.
- Replaced a demo HLS stream whose host does not send CORS headers.
