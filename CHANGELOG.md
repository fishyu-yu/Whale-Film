# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Multi-account cloud connections with GLOBAL (administrator) and PRIVATE (per user) scopes; PRIVATE sources are invisible and unusable for everybody else, administrators included. Migration `20261018090000_cloud_connections` (additive; existing sources become GLOBAL with shared playback, as before).
- QR authorisation: `CloudAuthSession` state machine (owner-bound, expiring, single-use), reusable `QrAuthDialog`, development-only mock account; Quark stays BLOCKED_BY_EXTERNAL_AUTHORIZATION.
- Sync folders (`CloudSyncRoot`: several, recursive, excludes), folder picker, per-connection sync queue with resume / cancel; `EntitlementService` ("无法验证" when no official API exists).
- `SourceResolver` / `CatalogResolver`: per-viewer playback sources, `/library?lib=all|global|mine`, one card per work.
- Player source menu with source switching (keeps position, revokes the previous session); new playback errors `SOURCE_FORBIDDEN`, `SOURCE_UNAVAILABLE`, `PROVIDER_UNSUPPORTED`.
- Pages `/account/cloud`, `/account/library`, `/admin/cloud`; `/api/v1/cloud/*`, `/api/v1/titles|episodes/<id>/sources`, `/api/v1/playback/sessions`. See docs/cloud-media.md.
- Dependency `qrcode.react` 4.2.0 (ISC).
- Private titles: a user can match their own cloud files to a work that is not in the published catalog (metadata provider search, or the file name) and get a title only they can see (`Title.status = PRIVATE` + `ownerUserId`, tied by a CHECK constraint). A published title is reused when the catalog already has the work. Filtered in every catalog query (`visibleTitleWhere`), hidden from administrators, no provider artwork. `/api/v1/cloud/media/metadata-search|private-match`, `/api/v1/cloud/private-titles`.
- Source health: periodic probe (connection check plus a sample-file playback probe) run by `POST /api/cron/sync`, stored on `MediaSource`, shown in the player source menu, `/account/cloud`, `/admin/cloud` and `/admin/sources`; `POST /api/v1/cloud/connections/<id>/health` for an immediate check. A DOWN source is ranked last but never blocked. New env `HEALTH_CHECK_INTERVAL_MIN`, `HEALTH_CHECK_BATCH`.
- S3 provider `listFolders` (Delimiter-based folder picker).
- Migration `20261018140000_private_titles_source_health` (additive).
- Metadata provider layer: TMDB API v3 client (server-side, Bearer token) and a bundled open-movies provider; zh-CN first with per-field fallback; Configuration API image sizes.
- Admin metadata search, preview, duplicate check, import, link with per-field choices, single and batch refresh, field-level override protection.
- Match review queue with confidence scores; filename parsing for Chinese season/episode names, EP numbers, fansub releases, resolution and container.
- Paginated provider contract, resumable sync jobs (cursor, heartbeat, retries, log), scheduled sync via `POST /api/cron/sync`.
- Playback sessions with explicit error codes, per-title playback rights, browser-format selection and a playback probe (Range, CORS, HLS).
- `/admin/providers` overview; TMDB attribution on /credits and /about.
- Migration `20261017120000_metadata_media_integration` (additive).

### Changed

- Administrator file index, review queue, source list and sync actions only cover GLOBAL sources.
- Playback selection takes the viewer into account; the stream route re-checks source ownership.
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

- The project is now licensed under GPL-3.0-only.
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
