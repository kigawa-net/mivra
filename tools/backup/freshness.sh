#!/usr/bin/env bash
#
# Dead-man's switch for the Mivra backup.
#
# backup.sh announces its own failures, but says nothing if it never runs at all:
# the timer disabled, the host powered off, lingering turned off. This checks the
# newest artifact and raises the alarm when the backup has gone quiet.
#
# Usage:
#   freshness.sh [--max-age-hours N] [--dry-run]
#
# Environment:
#   BACKUP_DIR             where the exports live (default ~/backups/mivra)
#   BACKUP_MAX_AGE_HOURS   staleness threshold (default 26)
#   BACKUP_NOTIFY_WEBHOOK  Discord webhook URL
#
# Exit codes: 0 fresh, 1 stale (or nothing there yet), 2 usage error.
#
set -uo pipefail
umask 077

usage() {
  # Header comment block: stop at the first line that is not a comment.
  awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0"
}

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/mivra}"
MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-26}"
DRY_RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --max-age-hours)
      [ $# -ge 2 ] || { printf 'error: --max-age-hours needs a value\n' >&2; exit 2; }
      MAX_AGE_HOURS="$2"; shift 2 ;;
    --backup-dir)
      [ $# -ge 2 ] || { printf 'error: --backup-dir needs a value\n' >&2; exit 2; }
      BACKUP_DIR="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) printf 'error: unknown option: %s\n' "$1" >&2; exit 2 ;;
    *) printf 'error: unexpected argument: %s\n' "$1" >&2; exit 2 ;;
  esac
done

case "$MAX_AGE_HOURS" in
  ''|*[!0-9]*)
    printf 'error: --max-age-hours must be a non-negative integer\n' >&2
    exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NOTIFY="$SCRIPT_DIR/notify.sh"

# Newest of the D1 export and the R2 size record. Both are written by a
# successful run, so either one proves the run happened.
newest=""
if [ -d "$BACKUP_DIR" ]; then
  newest="$(find "$BACKUP_DIR" -maxdepth 1 -type f \
    \( -name 'mivra-db-*.sql.gz' -o -name 'mivra-db-*.sql.gz.age' -o -name 'r2-size.jsonl' \) \
    -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -n 1 | cut -d' ' -f2-)"
fi

now="$(date -u +%s)"
cutoff=$((now - MAX_AGE_HOURS * 3600))

# Numeric comparison: `[ file -ot string ]` is true whenever the second operand
# is not a path, which would mark a healthy backup stale every time.
if [ -z "$newest" ]; then
  message="Mivra backup FRESHNESS check: no backup found in $BACKUP_DIR
Nothing has ever been written there, so the daily run is not working.
Check: systemctl --user status mivra-backup.timer"
else
  mtime="$(stat -c %Y "$newest" 2>/dev/null || printf '0')"
  if [ "$mtime" -lt "$cutoff" ]; then
    age_hours=$(( (now - mtime) / 3600 ))
    message="Mivra backup is STALE: last artifact is ${age_hours}h old (limit ${MAX_AGE_HOURS}h)
file=$newest
Check: systemctl --user status mivra-backup.timer
       journalctl --user -u mivra-backup.service -n 50"
  else
    printf 'fresh: %s (%sh old, limit %sh)\n' "$newest" $(((now - mtime) / 3600)) "$MAX_AGE_HOURS"
    exit 0
  fi
fi

printf '%s\n' "$message" >&2

if [ "$DRY_RUN" -eq 1 ]; then
  printf 'dry-run: notification not sent\n'
  exit 1
fi

if [ -x "$NOTIFY" ]; then
  "$NOTIFY" "$message" || true
fi
exit 1
