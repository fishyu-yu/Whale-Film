# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Contact the maintainers privately (repository owner's security contact or a private GitHub security advisory) with a description, reproduction steps and the affected version. We aim to acknowledge reports within 5 working days.

## Supported versions

Only the latest release on `main` receives security fixes.

## Security design

- Authentication, password hashing, sessions and sign-in rate limiting are provided by Better Auth.
- All authorisation checks run on the server (`src/server/session.ts`); every admin Server Action re-verifies the admin role and is written to the audit log.
- Media provider credentials are encrypted at rest with AES-256-GCM (`CREDENTIALS_ENCRYPTION_KEY`) and are never sent to the browser.
- Playback uses short-lived HMAC-signed tokens bound to the user and file; responses are `no-store`.
- Security headers are set by Next.js and HSTS by Caddy. The database is not exposed outside the Docker network.
- Dependencies are monitored by Dependabot and `npm audit --omit=dev --audit-level=high` in CI.

## Operator responsibilities

- Generate unique secrets (`openssl rand -base64 32`) and keep `.env` out of version control.
- Back up `CREDENTIALS_ENCRYPTION_KEY`; rotating it requires re-entering provider credentials.
- Only connect media sources you are authorised to use and only publish content you are licensed to distribute.
