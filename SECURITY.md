# Security Policy

Whale-Film is proprietary commercial software that handles user accounts, viewing history and encrypted media-provider credentials. Security reports are taken seriously and are handled privately.

## Reporting a vulnerability

**Do not open a public issue, pull request or discussion for a security problem, and do not post details in chat channels.**

1. Use GitHub **Private Vulnerability Reporting**: on the repository page open **Security → Advisories → Report a vulnerability**. (A repository administrator must enable the feature under _Settings → Code security_; see [the GitHub settings checklist](docs/internal/github/git-workflow.md#5-github-仓库设置检查清单).)
2. If that option is not available to you, contact the repository owner ([@fishyu-yu](https://github.com/fishyu-yu)) directly on GitHub and say only that you have a security report. Do not include technical details until a private channel has been agreed.

Please include: the affected component and version (commit SHA or tag), what an attacker can do, step-by-step reproduction, and any suggested fix. Use test accounts and test data only.

No response-time commitment is published here. The project owner will triage reports as soon as practicable; urgent issues affecting production should also be escalated to the owner directly.

## What must never be posted publicly

Cookies, session tokens, API keys, TMDB tokens, provider credentials (S3 keys, cloud-drive authorisation data), `.env` contents, database dumps, real user data, playback or signed URLs, and production host details (addresses, ports, internal hostnames). If any of these was exposed, report it as a security incident immediately so it can be rotated (see [secrets management](docs/internal/security/secrets-management.md)).

## Supported versions

Only the latest release on `main` receives security fixes. The project has not published a stable 1.0 release yet (see [CHANGELOG.md](CHANGELOG.md)).

## Handling principles

- Reports are acknowledged privately, reproduced, and fixed on a private branch or advisory fork where possible.
- A fix is released with a CHANGELOG entry under **Security** that does not reveal exploit details before deployed instances are patched.
- Credentials suspected to be exposed are rotated first, investigated second.
- Researchers acting in good faith, using only their own test accounts, and not accessing other users' data are not treated as attackers.

## Security design (summary)

- Authentication, password hashing, sessions and sign-in rate limiting: Better Auth.
- All authorisation checks run on the server (`src/server/session.ts`); every admin Server Action re-verifies the admin role and writes to the audit log.
- Media provider credentials are encrypted at rest with AES-256-GCM (`CREDENTIALS_ENCRYPTION_KEY`) and are never returned to the browser.
- Playback uses short-lived HMAC-signed tokens bound to the user and file; responses are `no-store`.
- Security headers are set by Next.js and HSTS by Caddy. The database is not published outside the Docker network.
- Dependencies are monitored by Dependabot and `npm audit --omit=dev --audit-level=high` in CI.

Operational guidance for maintainers: [secrets management](docs/internal/security/secrets-management.md) and the [security checklist](docs/internal/security/security-checklist.md).
