#!/usr/bin/env bash
#
# Best-effort notification for Mivra backup failures and staleness.
#
# Always exits 0 when it cannot notify: a broken webhook must never mask, or be
# confused with, the backup's own exit status. The caller decides the exit code.
#
# Usage:
#   notify.sh [--dry-run] "message..."
#
# Environment:
#   BACKUP_NOTIFY_WEBHOOK   Discord webhook URL. Empty = warn and do nothing.
#
set -uo pipefail
umask 077

DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help)
      # Header comment block: stop at the first line that is not a comment.
      awk 'NR==1{next} /^#/{sub(/^# ?/,""); print; next} {exit}' "$0"
      exit 0
      ;;
    --) shift; break ;;
    -*) printf 'error: unknown option: %s\n' "$1" >&2; exit 2 ;;
    *) break ;;
  esac
done

MESSAGE="$*"
if [ -z "$MESSAGE" ]; then
  printf 'error: a message is required\n' >&2
  exit 2
fi

# Escape for a JSON string literal. Enough for the text we generate; the
# webhook payload is built here rather than with jq so this stays dependency-free.
json_escape() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  printf '%s' "$s"
}

# Discord rejects content over 2000 characters.
if [ "${#MESSAGE}" -gt 1900 ]; then
  MESSAGE="${MESSAGE:0:1900}"$'\n… (truncated)'
fi

PAYLOAD="$(printf '{"content":"%s","allowed_mentions":{"parse":[]}}' "$(json_escape "$MESSAGE")")"

if [ "$DRY_RUN" = 1 ]; then
  printf '%s\n' "$PAYLOAD"
  exit 0
fi

WEBHOOK="${BACKUP_NOTIFY_WEBHOOK:-}"
if [ -z "$WEBHOOK" ]; then
  printf 'notify: BACKUP_NOTIFY_WEBHOOK is not set; skipping notification\n' >&2
  exit 0
fi

if ! command -v curl >/dev/null 2>&1; then
  printf 'notify: curl not found; skipping notification\n' >&2
  exit 0
fi

# 204 on success; anything else is reported but never made fatal.
HTTP_CODE="$(curl -sS -o /dev/null -w '%{http_code}' \
  --max-time 20 -X POST -H 'Content-Type: application/json' \
  --data "$PAYLOAD" "$WEBHOOK" 2>/dev/null || printf '000')"

case "$HTTP_CODE" in
  2??) printf 'notify: delivered (HTTP %s)\n' "$HTTP_CODE" ;;
  *)   printf 'notify: delivery failed (HTTP %s)\n' "$HTTP_CODE" >&2 ;;
esac
exit 0
