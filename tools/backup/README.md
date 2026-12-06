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
2. Optionally encrypts the gzip with `age -r $AGE_RECIPIENT`.
3. Deletes D1 exports older than `--keep-days` (default 30).
4. Runs `rclone copy` (never `sync`) from `r2prod:<bucket>` to `R2_DEST`, then
   appends the destination size to `r2-size.jsonl`. Copy is additive, so
   deleting a message in production never deletes its backup copy.

A missing `R2_DEST` only skips the mirror; a missing `rclone` is an error unless
`--skip-r2` or `--dry-run` is used. `--skip-d1`/`--skip-r2` are useful for testing
retention without touching Cloudflare.

| Option | Default | Meaning |
| --- | --- | --- |
| `--backup-dir` | `$BACKUP_DIR` or `~/backups/mivra` | D1 exports and logs |
| `--database` | `mivra-db-production` | D1 database |
| `--bucket` | `mivra-mail-data-prod` | R2 bucket |
| `--r2-source` | `r2prod:<bucket>` | rclone source |
| `--r2-dest` | `$R2_DEST` | rclone destination |
| `--keep-days` | `30` | D1 export retention |
| `--age-recipient` | `$AGE_RECIPIENT` | encrypt with age |
| `--skip-d1`, `--skip-r2`, `--force`, `--dry-run` | off | see above |

`WRANGLER_CMD` overrides the wrangler invocation; by default the script uses the
local `node_modules/.bin/wrangler`, then `pnpm exec wrangler`, then
`npx --yes wrangler`.

## Schedule (systemd user timer) — configured

The timer below is **installed and enabled** on the operator machine. The files
listed here are what is actually there.

`~/.config/mivra-backup.env` (mode `600`):

```ini
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
BACKUP_DIR=/home/kigawa/backups/mivra
R2_DEST=backup:mivra-mail-data-backup
KEEP_DAYS=30
# AGE_RECIPIENT=age1...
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

A systemd **user** timer runs while the user is logged in (or with lingering
enabled: `loginctl enable-linger $USER`). Lingering is already enabled here. For a
root cron entry instead:

```cron
30 3 * * * cd /home/kigawa/dev/kigawa-net/mivra && set -a && . /home/kigawa/.config/mivra-backup.env && set +a && ./tools/backup/backup.sh >> /home/kigawa/backups/mivra/backup.log 2>&1
```

## Verify

```bash
journalctl --user -u mivra-backup.service -n 50   # systemd: no backup.log
cd ~/backups/mivra && sha256sum -c SHA256SUMS    # entries are relative to this dir
rclone size backup:mivra-mail-data-backup
```

Last verified run (2026-12-06): D1 export 90,752 bytes / 25 tables; R2 mirror
**821 objects, 11.8 MiB** on both sides, `r2-size.jsonl` appended.

Restore procedures and the quarterly drill are in the
[backup & restore runbook](../../docs/operations/backup-restore.md). This script
backs up; it does not restore.
