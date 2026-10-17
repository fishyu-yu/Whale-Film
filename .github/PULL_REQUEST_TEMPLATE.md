## Summary

<!-- What does this change do and why? 1–3 sentences. -->

## Related Issues

<!-- Closes #123 / Refs #456. Use "Closes" only when merging fully resolves the issue. -->

## Changes

<!-- Modules and files touched, grouped by area. -->

-

## Testing

<!-- Commands you actually ran and their results. Say what you did NOT verify. -->

- [ ] `npm run format:check && npm run lint && npm run typecheck && npm test`
- [ ] `npm run test:e2e` (required for auth, playback, admin or catalog changes)
- [ ] Manual checks:

## Screenshots

<!-- Before/after for UI changes. Remove any personal data. Delete this section if not applicable. -->

## Database Changes

- [ ] No database changes
- [ ] Includes a Prisma migration (`prisma/migrations/...`)
  - [ ] Migration is backward compatible (old app version still works on the new schema), or the rollback plan is described below
  - [ ] Verified with `npx prisma migrate deploy` on a clean database

## Security Impact

<!-- Does this touch authentication, authorisation, secrets, provider credentials, playback tokens, or user data? Describe, or write "None". -->

## Deployment Impact

<!-- New or changed environment variables, docker-compose.yml / Dockerfile / Caddyfile changes, manual steps for operators. Or "None". -->

## Checklist

- [ ] Lint passes
- [ ] Type check passes
- [ ] Relevant tests pass
- [ ] No secrets, tokens, cookies or personal data are committed
- [ ] Documentation is updated (README, docs/, `.env.example`, CHANGELOG)
- [ ] Migration verified (or no migration)
- [ ] Third-party dependency licences checked (`npm run license:check`; new direct dependencies recorded in `docs/DEPENDENCIES.md`)
- [ ] No unauthorised media access methods introduced (no cookies, captured tokens, private or reverse-engineered APIs)
