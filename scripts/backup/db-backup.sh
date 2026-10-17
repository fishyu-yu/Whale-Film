#!/usr/bin/env bash
# Whale-Film (CineFlow) PostgreSQL backup for the single-server Docker Compose stack.
#
# Creates one custom-format pg_dump of the `cineflow` database from the `db`
# service, verifies it can be listed by pg_restore, writes a SHA-256 file,
# optionally encrypts it with age, and prunes backups older than the retention
# period. It only READS the database; it never restores or modifies anything.
#
# Usage (run from anywhere; needs docker compose access):
#   scripts/backup/db-backup.sh
#
# Environment:
#   BACKUP_DIR            Destination directory (default: /var/backups/whale-film)
#   RETENTION_DAYS        Delete backups older than this many days (default: 14, 0 = keep all)
#   COMPOSE_DIR           Directory holding docker-compose.yml and .env (default: repo root)
#   BACKUP_AGE_RECIPIENT  age public key ("age1..."). When set the dump is encrypted
#                         to this recipient and the plaintext dump is deleted.
#
# Exit codes: 0 success; 1 runtime failure; 2 bad configuration or missing tool.
set -Eeuo pipefail
umask 077

fail() { echo "ERROR: $1" >&2; exit "${2:-1}"; }
log() { echo "[$(date -u +%FT%TZ)] $*"; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="${COMPOSE_DIR:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/whale-film}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

command -v docker >/dev/null 2>&1 || fail "docker not found" 2
[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || fail "RETENTION_DAYS must be a non-negative integer" 2
[[ -f "$COMPOSE_DIR/docker-compose.yml" ]] || fail "docker-compose.yml not found in $COMPOSE_DIR" 2
if [[ -n "${BACKUP_AGE_RECIPIENT:-}" ]]; then
  command -v age >/dev/null 2>&1 || fail "BACKUP_AGE_RECIPIENT is set but age is not installed" 2
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# One backup at a time (cron overlap protection).
exec 9>"$BACKUP_DIR/.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || fail "another backup is running" 1
fi

compose() { docker compose --project-directory "$COMPOSE_DIR" "$@"; }

# The db service must be running and accepting connections.
compose exec -T db pg_isready -U cineflow -d cineflow >/dev/null \
  || fail "database service is not ready (docker compose up -d db)" 1

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/cineflow-$STAMP.dump"
TMP="$OUT.partial"
# Remove unfinished files on any exit (success has already renamed them).
trap 'rm -f "$TMP" "$OUT.age"' EXIT

log "dumping database to $OUT"
compose exec -T db pg_dump -U cineflow -d cineflow --format=custom --no-owner >"$TMP"

[[ -s "$TMP" ]] || fail "dump is empty" 1
# A valid custom-format archive must list at least the _prisma_migrations table.
compose exec -T db pg_restore --list <"$TMP" | grep -q "_prisma_migrations" \
  || fail "dump failed verification (no _prisma_migrations entry)" 1

mv "$TMP" "$OUT"
( cd "$BACKUP_DIR" && sha256sum "$(basename "$OUT")" >"$(basename "$OUT").sha256" )

if [[ -n "${BACKUP_AGE_RECIPIENT:-}" ]]; then
  log "encrypting with age"
  age -r "$BACKUP_AGE_RECIPIENT" -o "$OUT.age" "$OUT" \
    || { rm -f "$OUT" "$OUT.sha256" "$OUT.age"; fail "encryption failed; plaintext dump removed" 1; }
  rm -f "$OUT" "$OUT.sha256"
  ( cd "$BACKUP_DIR" && sha256sum "$(basename "$OUT").age" >"$(basename "$OUT").age.sha256" )
  OUT="$OUT.age"
fi

if [[ "$RETENTION_DAYS" -gt 0 ]]; then
  log "pruning backups older than $RETENTION_DAYS days"
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'cineflow-*.dump*' \) -mtime "+$RETENTION_DAYS" -print -delete
fi

log "OK $(basename "$OUT") ($(du -h "$OUT" | cut -f1))"
