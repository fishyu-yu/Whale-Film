# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
