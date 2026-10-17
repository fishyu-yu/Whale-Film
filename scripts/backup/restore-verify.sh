#!/usr/bin/env bash
# Restore-drill for a Whale-Film (CineFlow) database backup.
#
# Restores a dump into a THROWAWAY PostgreSQL container (no published ports,
# data on tmpfs, deleted on exit) and checks that the schema and key tables are
# present. It never connects to the production database and never touches the
# production Docker volume, so it is safe to run on the production host.
#
# Usage:
#   scripts/backup/restore-verify.sh /var/backups/whale-film/cineflow-<stamp>.dump
#   scripts/backup/restore-verify.sh /var/backups/whale-film/cineflow-<stamp>.dump.age   # needs age + AGE_IDENTITY
#
# Environment:
#   AGE_IDENTITY   Path to the age private key file (only for .age backups)
#   PG_IMAGE       PostgreSQL image (default: same as docker-compose.yml)
#
# Exit codes: 0 restore verified; 1 verification failed; 2 bad usage or missing tool.
set -Eeuo pipefail
umask 077

fail() { echo "ERROR: $1" >&2; exit "${2:-1}"; }
log() { echo "[$(date -u +%FT%TZ)] $*"; }

[[ $# -eq 1 ]] || fail "usage: $0 <backup file>" 2
SRC="$1"
[[ -f "$SRC" ]] || fail "backup file not found: $SRC" 2
command -v docker >/dev/null 2>&1 || fail "docker not found" 2

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -z "${PG_IMAGE:-}" ]]; then
  PG_IMAGE="$(sed -n 's/^ *image: *\(postgres:[^ ]*\).*/\1/p' "$SCRIPT_DIR/../../docker-compose.yml" | head -n1)"
fi
[[ -n "$PG_IMAGE" ]] || fail "could not determine the PostgreSQL image; set PG_IMAGE" 2

# Verify the checksum when one is stored next to the backup.
if [[ -f "$SRC.sha256" ]]; then
  ( cd "$(dirname "$SRC")" && sha256sum -c "$(basename "$SRC").sha256" >/dev/null ) \
    || fail "checksum mismatch for $SRC" 1
  log "checksum OK"
else
  log "WARNING: no .sha256 file next to the backup; skipping checksum"
fi

WORK="$(mktemp -d)"
NAME="whale-film-restore-drill-$$"
cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

DUMP="$SRC"
if [[ "$SRC" == *.age ]]; then
  command -v age >/dev/null 2>&1 || fail "age not installed" 2
  [[ -n "${AGE_IDENTITY:-}" && -f "$AGE_IDENTITY" ]] || fail "set AGE_IDENTITY to the age private key file" 2
  DUMP="$WORK/restore.dump"
  age -d -i "$AGE_IDENTITY" -o "$DUMP" "$SRC"
fi

# Random password for the throwaway instance; never used elsewhere.
PW="$(head -c 18 /dev/urandom | base64 | tr -d '/+=')"
log "starting throwaway $PG_IMAGE"
docker run -d --name "$NAME" --network none --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_PASSWORD="$PW" -e POSTGRES_USER=cineflow -e POSTGRES_DB=cineflow "$PG_IMAGE" >/dev/null

for _ in $(seq 1 60); do
  docker exec "$NAME" pg_isready -U cineflow -d cineflow >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NAME" pg_isready -U cineflow -d cineflow >/dev/null 2>&1 || fail "throwaway database did not start" 1

log "restoring"
docker exec -i "$NAME" pg_restore -U cineflow -d cineflow --no-owner --exit-on-error <"$DUMP" \
  || fail "pg_restore failed" 1

q() { docker exec "$NAME" psql -U cineflow -d cineflow -At -c "$1"; }

migrations="$(q 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL')"
failed="$(q 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL')"
[[ "$migrations" -ge 1 ]] || fail "no finished migrations found" 1
[[ "$failed" -eq 0 ]] || fail "$failed unfinished migration(s) in the restored database" 1

log "finished migrations: $migrations"
for table in '"user"' '"Title"' '"MediaSource"' '"MediaFile"' '"WatchProgress"'; do
  log "rows in $table: $(q "SELECT count(*) FROM $table")"
done
log "restore verified (throwaway instance will be deleted)"
