#!/usr/bin/env bash
#
# Mivra daily backup: D1 SQL export + additive R2 mirror.
# See README.md next to this script and docs/operations/backup-restore.md.
#
set -euo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: backup.sh [options]

Exports the production D1 database to a gzipped SQL file and, when configured,
mirrors the R2 bucket with `rclone copy` (additive; it never deletes backups).

Options:
  --backup-dir DIR     Where D1 exports and logs are written
                       (default: $BACKUP_DIR or ~/backups/mivra)
  --database NAME      D1 database name (default: mivra-db-production)
  --bucket NAME        R2 bucket name (default: mivra-mail-data-prod)
  --r2-dest REMOTE:DIR rclone destination (default: $R2_DEST)
  --r2-source REMOTE:DIR
                       rclone source (default: $R2_SOURCE or r2prod:<bucket>)
  --keep-days N        Delete D1 exports older than N days (default: 30)
  --age-recipient KEY  Encrypt the export with `age -r KEY` (requires age)
  --skip-d1            Do not export D1
  --skip-r2            Do not mirror R2
  --force              Overwrite today's D1 export if it already exists
  --dry-run            Print the commands without running them
  -h, --help           Show this help

Environment:
  CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   required for a real D1 export
  WRANGLER_CMD          override the wrangler command (default: node_modules/.bin/wrangler,
                        then pnpm exec wrangler, then npx --yes wrangler)

Examples:
  backup.sh --dry-run
  BACKUP_DIR=/var/backups/mivra R2_DEST=backup:mivra-mail-data-backup backup.sh
  backup.sh --skip-r2 --keep-days 14
EOF
}

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

DRY_RUN=0
SKIP_D1=0
SKIP_R2=0
FORCE=0
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/mivra}"
DATABASE="${DATABASE:-mivra-db-production}"
BUCKET="${BUCKET:-mivra-mail-data-prod}"
R2_SOURCE="${R2_SOURCE:-}"
R2_DEST="${R2_DEST:-}"
KEEP_DAYS="${KEEP_DAYS:-30}"
AGE_RECIPIENT="${AGE_RECIPIENT:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --backup-dir) [ $# -ge 2 ] || die "--backup-dir needs a value"; BACKUP_DIR="$2"; shift 2 ;;
    --database) [ $# -ge 2 ] || die "--database needs a value"; DATABASE="$2"; shift 2 ;;
    --bucket) [ $# -ge 2 ] || die "--bucket needs a value"; BUCKET="$2"; shift 2 ;;
    --r2-dest) [ $# -ge 2 ] || die "--r2-dest needs a value"; R2_DEST="$2"; shift 2 ;;
    --r2-source) [ $# -ge 2 ] || die "--r2-source needs a value"; R2_SOURCE="$2"; shift 2 ;;
    --keep-days) [ $# -ge 2 ] || die "--keep-days needs a value"; KEEP_DAYS="$2"; shift 2 ;;
    --age-recipient) [ $# -ge 2 ] || die "--age-recipient needs a value"; AGE_RECIPIENT="$2"; shift 2 ;;
    --skip-d1) SKIP_D1=1; shift ;;
    --skip-r2) SKIP_R2=1; shift ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'error: unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$KEEP_DAYS" in
  ''|*[!0-9]*) die "--keep-days must be a non-negative integer" ;;
esac

[ -n "$R2_SOURCE" ] || R2_SOURCE="r2prod:$BUCKET"

if [ -n "${WRANGLER_CMD:-}" ]; then
  # shellcheck disable=SC2206
  WRANGLER=(${WRANGLER_CMD})
elif [ -x node_modules/.bin/wrangler ]; then
  WRANGLER=(node_modules/.bin/wrangler)
elif command -v pnpm >/dev/null 2>&1; then
  WRANGLER=(pnpm exec wrangler)
else
  WRANGLER=(npx --yes wrangler)
fi

run() {
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would run:'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

STAMP="$(date -u +%F)"
SQL_PATH="$BACKUP_DIR/mivra-db-$STAMP.sql"
GZ_PATH="$SQL_PATH.gz"
ARTIFACT="$GZ_PATH"
TMP_SQL=''
cleanup() { if [ -n "$TMP_SQL" ]; then rm -f "$TMP_SQL"; fi; }
trap cleanup EXIT

if command -v sha256sum >/dev/null 2>&1; then
  HASH=(sha256sum)
else
  HASH=(shasum -a 256)
fi

if [ "$DRY_RUN" = 0 ]; then
  mkdir -p "$BACKUP_DIR"
fi

# ---------------------------------------------------------------------------
# D1 export
# ---------------------------------------------------------------------------
if [ "$SKIP_D1" = 0 ]; then
  if [ -e "$GZ_PATH" ] && [ "$FORCE" = 0 ]; then
    log "D1 export already exists for $STAMP; skipping ($GZ_PATH; use --force to replace)"
  else
    if [ "$DRY_RUN" = 0 ]; then
      [ -n "${CLOUDFLARE_API_TOKEN:-}" ] || die "CLOUDFLARE_API_TOKEN is required for a real D1 export"
      [ -n "${CLOUDFLARE_ACCOUNT_ID:-}" ] || die "CLOUDFLARE_ACCOUNT_ID is required for a real D1 export"
      TMP_SQL="$(mktemp "$BACKUP_DIR/.mivra-db-XXXXXX.sql")"
    else
      TMP_SQL="$BACKUP_DIR/.mivra-db-DRYRUN.sql"
    fi

    log "exporting D1 database $DATABASE"
    run "${WRANGLER[@]}" d1 export "$DATABASE" --remote --output "$TMP_SQL"

    if [ "$DRY_RUN" = 0 ]; then
      [ -s "$TMP_SQL" ] || die "D1 export produced an empty file"
      gzip -9 -c "$TMP_SQL" > "$GZ_PATH.tmp"
      mv "$GZ_PATH.tmp" "$GZ_PATH"

      if [ -n "$AGE_RECIPIENT" ]; then
        command -v age >/dev/null 2>&1 || die "age is required for --age-recipient"
        age -r "$AGE_RECIPIENT" -o "$GZ_PATH.age" "$GZ_PATH"
        rm -f "$GZ_PATH"
        ARTIFACT="$GZ_PATH.age"
      fi

      ( cd "$BACKUP_DIR" && "${HASH[@]}" "$(basename "$ARTIFACT")" ) >> "$BACKUP_DIR/SHA256SUMS"
      log "wrote $ARTIFACT ($(wc -c < "$ARTIFACT") bytes)"
      rm -f "$TMP_SQL"
      TMP_SQL=''
    fi
  fi
fi

# ---------------------------------------------------------------------------
# Retention: keep the last N days of D1 exports
# ---------------------------------------------------------------------------
if [ -d "$BACKUP_DIR" ]; then
  while IFS= read -r old; do
    [ -n "$old" ] || continue
    if [ "$DRY_RUN" = 1 ]; then
      log "would delete old export $old"
    else
      rm -f "$old"
      log "deleted old export $old"
    fi
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name 'mivra-db-*.sql.gz' -o -name 'mivra-db-*.sql.gz.age' \) \
    -mtime +"$KEEP_DAYS" 2>/dev/null)
fi

# ---------------------------------------------------------------------------
# R2 mirror (additive: copy, never sync/delete)
# ---------------------------------------------------------------------------
if [ "$SKIP_R2" = 0 ]; then
  if [ -z "$R2_DEST" ]; then
    log "R2 mirror skipped: set R2_DEST=remote:bucket or pass --r2-dest"
  else
    if [ "$DRY_RUN" = 0 ]; then
      command -v rclone >/dev/null 2>&1 || die "rclone is required for the R2 mirror"
    fi
    log "mirroring $R2_SOURCE -> $R2_DEST (additive)"
    run rclone copy "$R2_SOURCE" "$R2_DEST" \
      --fast-list --transfers 8 --checkers 16 --stats-one-line

    if [ "$DRY_RUN" = 0 ]; then
      rclone size "$R2_DEST" --json >> "$BACKUP_DIR/r2-size.jsonl"
    fi
  fi
fi

log "backup finished"
