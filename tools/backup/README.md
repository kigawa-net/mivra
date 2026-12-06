# Mivra backup CLI

Daily D1 export + additive R2 mirror for the production mail store. The policy and
restore steps live in [`docs/operations/backup-restore.md`](../../docs/operations/backup-restore.md).

```bash
# Show what would happen (no credentials needed)
./tools/backup/backup.sh --dry-run --r2-dest backup:mivra-mail-data-backup

# Real run (D1 export + R2 copy)
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  R2_DEST=backup:mivra-mail-data-backup \
  ./tools/backup/backup.sh
```

## What it does

1. `wrangler d1 export mivra-db-production --remote` into
   `$BACKUP_DIR/mivra-db-YYYY-MM-DD.sql`, gzip it, and append a SHA-256 to
   `SHA256SUMS`. If today's export already exists it is kept (use `--force` to
   replace it), so a re-run cannot overwrite a good backup with a partial one.
   The check looks at the file that actually survives — with `AGE_RECIPIENT` set
   that is the `.age`, not the `.gz` it replaces.
2. Encrypts the gzip with `age -r $AGE_RECIPIENT` when `AGE_RECIPIENT` is set,
   then removes the plaintext. The secret half must be recoverable from the
   password manager or the exports are unreadable.
3. Rewrites `SHA256SUMS` so it only lists files that still exist, one line per
   file (newest hash wins). Without this, `sha256sum -c SHA256SUMS` fails on a
   healthy directory after encryption or retention.
4. Deletes D1 exports older than `--keep-days` (default 30).
5. Runs `rclone copy` (never `sync`) from `r2prod:<bucket>` to **each** destination
   in `R2_DEST` (comma-separated), then appends the destination size to
   `r2-size.jsonl`. Copy is additive, so deleting a message in production never
   deletes its backup copy. Every destination is attempted even if an earlier one
   fails; a broken second site must not cost the first its copy. Any failure makes
   the run exit non-zero, so the failure notice still fires.
6. On any non-zero exit, sends a notice naming the phase it died in, with the
   last 25 log lines, to `BACKUP_NOTIFY_WEBHOOK`. The script's own exit code is
   unchanged — a broken webhook cannot turn a failure into a success.

Every real run truncates `$BACKUP_DIR/backup.log` first, so the log always holds
just the most recent attempt and the notice can quote it.

A missing `R2_DEST` only skips the mirror; a missing `rclone` is an error unless
`--skip-r2` or `--dry-run` is used. `--skip-d1`/`--skip-r2` are useful for testing
retention without touching Cloudflare.

## Two destinations, on purpose

`R2_DEST` is a comma-separated list. Both entries are mirrors of the same source;
they exist because **a second bucket in the same Cloudflare account does not
protect against losing the account.**

| Destination | Remote | Protects against |
| --- | --- | --- |
| `backup:mivra-mail-data-backup` | Cloudflare R2, same account | a mistaken delete or a corrupt object in `mivra-mail-data-prod` |
| `baob2:kigawa-net-bao/mivra-mail-data-backup` | Backblaze B2, **different provider and account** | Cloudflare account loss, Cloudflare-wide outage |

The B2 remote reuses OpenBao's backup key, which is scoped to the single bucket
`kigawa-net-bao` (`allowed.bucketId`), so it cannot touch anything else. It is
**not** a dedicated bucket: the Mivra copy lives under the
`mivra-mail-data-backup/` prefix beside the OpenBao backups. Creating a separate
bucket needs a new B2 application key — an open item, see
`docs/operations/backup-restore.md`.

Two rclone quirks worth remembering when editing `~/.config/rclone/rclone.conf`:

- The B2 remote's `account` field takes the **application key ID**, not the
  Cloudflare-style account ID. The account ID produces a 401 that retries ten
  times before failing.
- `type = b2` with `account` + `key`; no endpoint or region is needed.

| Option | Default | Meaning |
| --- | --- | --- |
| `--backup-dir` | `$BACKUP_DIR` or `~/backups/mivra` | D1 exports and logs |
| `--database` | `mivra-db-production` | D1 database |
| `--bucket` | `mivra-mail-data-prod` | R2 bucket |
| `--r2-source` | `r2prod:<bucket>` | rclone source |
| `--r2-dest` | `$R2_DEST` | rclone destination; comma-separate for several |
| `--keep-days` | `30` | D1 export retention |
| `--age-recipient` | `$AGE_RECIPIENT` | encrypt with age |
| `--skip-d1`, `--skip-r2`, `--force`, `--dry-run` | off | see above |

`WRANGLER_CMD` overrides the wrangler invocation; by default the script uses the
local `node_modules/.bin/wrangler`, then `pnpm exec wrangler`, then
`npx --yes wrangler`.

## Companion scripts

| Script | Purpose | Exit codes |
| --- | --- | --- |
| `notify.sh [--dry-run] "message"` | POST to `BACKUP_NOTIFY_WEBHOOK` (Discord). Truncates over 2000 chars, escapes JSON, disables pings. | 0 always — even on delivery failure |
| `freshness.sh [--max-age-hours N] [--dry-run] [--backup-dir DIR]` | Dead-man's switch: alarm when the newest artifact is older than the limit, or when the directory is empty. | 0 fresh, 1 stale, 2 usage |

`notify.sh` deliberately never fails its caller: the backup's exit status is what
systemd and the tests act on, and a webhook outage must not obscure it.
`BACKUP_NOTIFY_WEBHOOK` empty means "log and move on", which is the right default
for a machine that has not been told where to alert yet.

`freshness.sh` exists because `backup.sh` only speaks when it runs. If the timer
is disabled, lingering is turned off, or the host is off at 03:30, nothing fails
and nothing is said. It accepts `r2-size.jsonl` as proof of a run too, so a
D1-only configuration is still covered.

## Schedule (systemd user timer) — configured

The timer below is **installed and enabled** on the operator machine. The files
listed here are what is actually there.

`~/.config/mivra-backup.env` (mode `600`):

```ini
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
BACKUP_DIR=/home/kigawa/backups/mivra
# Two destinations: same Cloudflare account, then a different provider entirely.
R2_DEST=backup:mivra-mail-data-backup,baob2:kigawa-net-bao/mivra-mail-data-backup
KEEP_DAYS=30
AGE_RECIPIENT=age1... # encrypts the export; secret half in the password manager
BACKUP_NOTIFY_WEBHOOK=https://discord.com/api/webhooks/...   # failure notices
BACKUP_MAX_AGE_HOURS=26                                      # freshness threshold
```

`~/.config/systemd/user/mivra-backup.service`:

```ini
[Unit]
Description=Mivra D1/R2 backup
After=default.target

[Service]
Type=oneshot
WorkingDirectory=/home/kigawa/dev/kigawa-net/mivra
# systemd user units get a minimal PATH: node (wrangler) and rclone live outside it.
Environment=PATH=/home/kigawa/.local/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=-%h/.config/mivra-backup.env
ExecStart=%h/dev/kigawa-net/mivra/tools/backup/backup.sh
UMask=0077
Nice=10
```

`~/.config/systemd/user/mivra-backup.timer`:

```ini
[Unit]
Description=Daily Mivra backup (D1 export + R2 mirror)

[Timer]
# 03:30 UTC = 12:30 JST. Explicit UTC so a host timezone change cannot shift it.
OnCalendar=*-*-* 03:30:00 UTC
Persistent=true
RandomizedDelaySec=10min
Unit=mivra-backup.service

[Install]
WantedBy=timers.target
```

```bash
chmod 600 ~/.config/mivra-backup.env
systemctl --user daemon-reload
systemctl --user enable --now mivra-backup.timer
systemctl --user list-timers mivra-backup.timer
journalctl --user -u mivra-backup.service -n 50
```

### Dead-man's switch — configured

`mivra-backup-freshness.timer` (enabled) runs `freshness.sh` at 00:20 / 06:20 /
12:20 / 18:20 UTC plus once 15 min after boot. It alarms when the newest
artifact is older than `BACKUP_MAX_AGE_HOURS` (26) or the directory is empty.

```ini
# ~/.config/systemd/user/mivra-backup-freshness.service
[Service]
Type=oneshot
WorkingDirectory=/home/kigawa/dev/kigawa-net/mivra
Environment=PATH=/home/kigawa/.local/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=-%h/.config/mivra-backup.env
ExecStart=%h/dev/kigawa-net/mivra/tools/backup/freshness.sh
```

```bash
systemctl --user start mivra-backup-freshness.service   # run the check now
journalctl --user -u mivra-backup-freshness.service -n 20
```

A systemd **user** timer runs while the user is logged in (or with lingering
enabled: `loginctl enable-linger $USER`). Lingering is already enabled here. For a
root cron entry instead:

```cron
30 3 * * * cd /home/kigawa/dev/kigawa-net/mivra && set -a && . /home/kigawa/.config/mivra-backup.env && set +a && ./tools/backup/backup.sh >> /home/kigawa/backups/mivra/backup.log 2>&1
```

## Verify

```bash
journalctl --user -u mivra-backup.service -n 50
cd ~/backups/mivra && sha256sum -c SHA256SUMS    # entries are relative to this dir
rclone size backup:mivra-mail-data-backup
rclone size baob2:kigawa-net-bao/mivra-mail-data-backup
./tools/backup/freshness.sh                      # 0 = fresh, 1 = raise the alarm
```

To prove the export is still readable, decrypt it (never in place, and remove the
plaintext afterwards — it contains personal data):

```bash
age -d -i ~/.config/mivra-backup.agekey -o /tmp/check.sql.gz mivra-db-$(date -u +%F).sql.gz.age
gzip -t /tmp/check.sql.gz && gzip -dc /tmp/check.sql.gz | grep -c 'CREATE TABLE'
rm -f /tmp/check.sql.gz
```

Last verified run (2026-12-06): D1 export 91,278 bytes **encrypted with age**,
25 tables after decrypt; R2 mirror **824 objects, 12.2 MiB** on both sides;
`sha256sum -c SHA256SUMS` OK; a forced failure delivered a notice with HTTP 204.

Restore procedures and the quarterly drill are in the
[backup & restore runbook](../../docs/operations/backup-restore.md). This
script backs up; it does not restore.
