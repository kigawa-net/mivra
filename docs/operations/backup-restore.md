# Backup & restore runbook

Mivra keeps mail in two places: **D1** (metadata, folders, labels, filters, jobs) and
**R2** (raw MIME, extracted bodies, attachments, send copies). A restore is only
complete when both are consistent.

This runbook is written for the low-effort hosting model: one operator, a handful
of tenants, no 24/7 on-call. It favours simple, boring, verifiable steps over
automation.

---

## 1. What is protected, and how

| Data | Location | Protection |
| --- | --- | --- |
| Metadata (tenants, users, mailboxes, messages, labels, filters, send jobs, audit log) | D1 `mivra-db-production` | D1 Time Travel + daily SQL export |
| Raw mail, text/HTML bodies, attachments, Sent copies | R2 `mivra-mail-data-prod` | Daily additive mirror to **two** destinations: Cloudflare R2 `mivra-mail-data-backup` and Backblaze B2 `kigawa-net-bao/mivra-mail-data-backup` |
| Worker code and bindings | Git + `wrangler.toml` | Git history; prod IDs in the repo |
| Worker secrets | Cloudflare Secrets | Password manager (names below) |
| DNS (MX/SPF/DKIM/DMARC) | Cloudflare DNS | Terraform/`wrangler` config + registrar login |

`apps/web/public` (built SPA) is generated and gitignored; it is rebuilt on deploy.

### Targets

| Metric | Target | How |
| --- | --- | --- |
| RPO (max data loss) | **24 hours** | daily D1 export + daily R2 mirror |
| RTO (time to restore) | **4 hours** | this runbook, rehearsed quarterly |
| D1 point-in-time | **30 days** (Workers Paid) / 7 days (Free) | Time Travel |

> Time Travel covers accidental SQL mistakes within its window. The SQL export is
> the fallback for anything older and for migrating to a new database.

---

## 2. Prerequisites

```bash
export CLOUDFLARE_API_TOKEN=...       # Workers Scripts:Edit, D1:Edit, R2:Edit
export CLOUDFLARE_ACCOUNT_ID=...
```

- `wrangler` (via `pnpm exec wrangler` or `npx wrangler`)
- `rclone` for the R2 mirror (S3-compatible)
- `age` — required here, because exports are encrypted at rest (see 3.4)

Keep backups **encrypted at rest**. A D1 export contains personal data (addresses,
subjects, message metadata). This is no longer optional: `AGE_RECIPIENT` is set,
so a run without `age` fails rather than writing plaintext.

### Secret inventory (names only; values live in the password manager)

`CLOUDFLARE_API_TOKEN`, `SESSION_SECRET`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `VAPID_PRIVATE_KEY`, `IMPORT_TOKEN`, `SES_EVENTS_TOKEN`,
`mivra-backup-age-secret-key`, `mivra-r2-backup-access`, `mivra-r2-backup-secret`.
Losing `SESSION_SECRET` only logs users out (they sign in again); losing the SES
keys stops sending until they are reissued; losing `mivra-backup-age-secret-key`
makes every archived D1 export permanently unreadable, and losing the R2 pair
stops the mirror.

---

## 3. Daily backup

Run once a day (cron, systemd timer, or a manual step after the morning check).
The commands are safe to re-run.

The checked-in [`tools/backup/backup.sh`](../../tools/backup/README.md) implements
sections 3.1–3.2 with dry-run, idempotent daily exports, retention, optional age
encryption, and an additive R2 copy:

```bash
cd /path/to/mivra
./tools/backup/backup.sh --dry-run --r2-dest backup:mivra-mail-data-backup   # preview
R2_DEST=backup:mivra-mail-data-backup ./tools/backup/backup.sh               # real run
```

**Scheduled:** a systemd user timer runs this daily — see section 3.3.

The manual commands below are the equivalent, for understanding or for repairing
a run by hand.

### 3.1 D1 export

```bash
set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/mivra}"
STAMP="$(date -u +%Y-%m-%d)"
mkdir -p "$BACKUP_DIR"

pnpm exec wrangler d1 export mivra-db-production --remote \
  --output "$BACKUP_DIR/mivra-db-$STAMP.sql"

gzip -9 "$BACKUP_DIR/mivra-db-$STAMP.sql"

# Encrypt at rest (configured: AGE_RECIPIENT is set in mivra-backup.env)
age -r "$AGE_RECIPIENT" -o "$BACKUP_DIR/mivra-db-$STAMP.sql.gz.age" \
  "$BACKUP_DIR/mivra-db-$STAMP.sql.gz"
rm "$BACKUP_DIR/mivra-db-$STAMP.sql.gz"   # never leave the plaintext behind

sha256sum "$BACKUP_DIR/mivra-db-$STAMP.sql.gz.age" >> "$BACKUP_DIR/SHA256SUMS"

# Keep 30 daily exports, and drop checksum lines for whatever that removed
find "$BACKUP_DIR" -name 'mivra-db-*.sql.gz*' -mtime +30 -delete
```

Verify the export is not empty and contains the expected tables. Exports are
encrypted, so decrypt to a scratch file and remove it afterwards:

```bash
age -d -i ~/.config/mivra-backup.agekey \
  -o /tmp/check.sql.gz "$BACKUP_DIR/mivra-db-$STAMP.sql.gz.age"
gzip -dc /tmp/check.sql.gz | head -n 5
gzip -dc /tmp/check.sql.gz | grep -c 'CREATE TABLE'
rm -f /tmp/check.sql.gz
```

### 3.2 R2 mirror

Use **`rclone copy`, not `sync`**. Mail objects are immutable; `copy` is additive,
so deleting a message in production does not delete its backup copy.

```bash
# Both destinations, as backup.sh runs them
rclone copy r2prod:mivra-mail-data-prod backup:mivra-mail-data-backup \
  --fast-list --transfers 8 --checkers 16 --stats-one-line
rclone copy r2prod:mivra-mail-data-prod baob2:kigawa-net-bao/mivra-mail-data-backup \
  --fast-list --transfers 8 --checkers 16 --stats-one-line
```

`~/.config/rclone/rclone.conf` (mode `600`; the account ID is not a secret, but
keep the keys out of Git):

```ini
[r2prod]
type = s3
provider = Cloudflare
access_key_id = <mivra-backup-s3 token id>
secret_access_key = <sha256 of the token value, lowercase hex>
endpoint = https://<account-id>.r2.cloudflarestorage.com
region = auto

[backup]
type = s3
provider = Cloudflare
access_key_id = <same token>          # scoped to the backup bucket too
secret_access_key = <same secret>
endpoint = https://<account-id>.r2.cloudflarestorage.com
region = auto
```

**Current state:** one Cloudflare account, two buckets, **plus a copy outside
Cloudflare entirely.** The Cloudflare credentials come from the account API token
**`mivra-backup-s3`**, scoped per bucket:

| Bucket | Permission |
| --- | --- |
| `mivra-mail-data-prod` | Object Read only |
| `mivra-mail-data-backup` | Object Read & Write |

Read-only on the source is deliberate: a leaked backup credential cannot modify or
wipe production mail. An R2 S3 key is the token `id` as the Access Key ID and the
lowercase hex SHA-256 of the token `value` as the Secret Access Key.

`R2_DEST` is comma-separated, so every run writes to both sites:

```ini
R2_DEST=backup:mivra-mail-data-backup,baob2:kigawa-net-bao/mivra-mail-data-backup
```

**The second destination exists because a second bucket in the same account does
not protect against losing the account.** The Backblaze copy is a different
provider and a different account (`016573f7408c`), so a Cloudflare account loss,
billing problem, or Cloudflare-wide outage leaves it intact.

```ini
[baob2]
type = b2
account = <B2 application key ID>   # NOT the account ID; that yields 401
key = <B2 application key>
```

It reuses OpenBao's backup key, which is scoped to the single bucket
`kigawa-net-bao` (`allowed.bucketId`), so it cannot read or write anything else.
**The Mivra copy is not in its own bucket** — it sits under the
`mivra-mail-data-backup/` prefix beside the OpenBao backups, because that key
cannot create buckets (`b2_create_bucket` → 401).

Open item: issue a dedicated B2 application key for a `mivra-mail-data-backup`
bucket, so the two backup sets are not in one bucket and one key.

Credentials are stored in the password manager as `mivra-r2-backup-access` /
`mivra-r2-backup-secret` (Cloudflare) and `bao-backup-b2-key-id` /
`bao-backup-b2-application-key` (Backblaze). The older `r2-access` / `r2-secret`
pair is scoped to the `infra` bucket only and **cannot** read Mivra data.

Record the object count and size after each run:

```bash
rclone size backup:mivra-mail-data-backup --json >> "$BACKUP_DIR/r2-size.jsonl"
rclone size baob2:kigawa-net-bao/mivra-mail-data-backup --json >> "$BACKUP_DIR/r2-size.jsonl"
```

A destination that fails does not stop the others: `backup.sh` attempts every
entry in `R2_DEST`, then exits non-zero if any of them failed, so the failure
notice still fires.

### 3.3 Schedule (systemd user timer) — configured

The daily run is scheduled on the operator machine, not in CI:

| Unit | File |
| --- | --- |
| service | `~/.config/systemd/user/mivra-backup.service` |
| timer | `~/.config/systemd/user/mivra-backup.timer` |
| environment | `~/.config/mivra-backup.env` (mode `600`) |

- Fires **03:30 UTC daily** (12:30 JST), `Persistent=true` so a missed run happens
  on the next boot, `RandomizedDelaySec=10min`.
- `EnvironmentFile` carries `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`,
  because systemd user units do not source `~/.profile`.
- `PATH` is set explicitly in the unit: `rclone` lives in `~/.local/bin` and
  `node` (for wrangler) in `/usr/local/bin`, neither of which is on the unit's
  default `PATH`.
- `UMask=0077`; the export holds personal data.
- `loginctl enable-linger $USER` is already enabled, so the timer fires even when
  no session is open.

```bash
systemctl --user status mivra-backup.timer     # next trigger
systemctl --user start mivra-backup.service    # run now
journalctl --user -u mivra-backup.service -n 50
```

### 3.4 Encryption and alerting — configured

**Encryption.** `AGE_RECIPIENT` is set in `mivra-backup.env`, so every export is
written as `.sql.gz.age` and the plaintext `.gz` is removed in the same step.
The keypair:

| Half | Where |
| --- | --- |
| public (`age134uz…`) | `AGE_RECIPIENT` in `mivra-backup.env` |
| secret (`AGE-SECRET-KEY-1…`) | `~/.config/mivra-backup.agekey` (mode 600) and password manager entry `mivra-backup-age-secret-key` |

Losing the secret half makes every archived export unreadable, so it must stay in
the password manager — not only on this machine.

**Alerting.** Two independent paths to the ops Discord webhook
(`BACKUP_NOTIFY_WEBHOOK` in `mivra-backup.env`):

| Trigger | Script | When |
| --- | --- | --- |
| the run fails | `backup.sh` (EXIT trap) | immediately, quoting the failing phase and the last 25 log lines |
| the run never happens | `freshness.sh` via `mivra-backup-freshness.timer` | 00:20 / 06:20 / 12:20 / 18:20 UTC, plus 15 min after boot |

`freshness.sh` alarms when the newest artifact is older than
`BACKUP_MAX_AGE_HOURS` (26) or the directory is empty. It treats `r2-size.jsonl`
as proof of a run, so a D1-only setup is still covered.

Both go through `notify.sh`, which **always exits 0**: a webhook outage must not
change the backup's own exit status. Check delivery with:

```bash
./tools/backup/freshness.sh --dry-run     # prints the notice, sends nothing
journalctl --user -u mivra-backup-freshness.service -n 20
```

Manual confirmation after any host change:

```bash
ls -l ~/backups/mivra/mivra-db-$(date -u +%F).sql.gz.age  # today's encrypted export
tail -1 ~/backups/mivra/r2-size.jsonl                     # mirror object count
cd ~/backups/mivra && sha256sum -c SHA256SUMS             # must be all OK
```

---

## 4. Restore D1

Stop writes first (mail keeps arriving through the receiver Worker):

1. Post a short maintenance notice if the outage is user-visible.
2. Pause inbound mail by disabling the Cloudflare Email Routing rule / MX, or
   suspend affected tenants with the admin API.
3. Restore the database.
4. Resume inbound mail and verify.

### 4.1 Preferred: Time Travel (within 30 days)

Find the timestamp to restore to (UTC). Then:

```bash
# Inspect what the database looked like at that time
pnpm exec wrangler d1 time-travel info mivra-db-production \
  --timestamp 2026-12-05T03:00:00Z

# Restore in place (this rewrites the database)
pnpm exec wrangler d1 time-travel restore mivra-db-production \
  --timestamp 2026-12-05T03:00:00Z
```

Wrangler prints a bookmark before and after; save both in the incident notes.
Time Travel restores the **whole database**, not one table.

### 4.2 Fallback: import a SQL export

Use this when the export is older than Time Travel, or when you want to inspect
the backup before switching production to it.

```bash
# 1. Decrypt, create a scratch database and import the backup
pnpm exec wrangler d1 create mivra-db-restore
age -d -i ~/.config/mivra-backup.agekey \
  -o /tmp/mivra-restore.sql.gz "$HOME/backups/mivra/mivra-db-2026-12-05.sql.gz.age"
gzip -dc /tmp/mivra-restore.sql.gz > /tmp/mivra-restore.sql
rm -f /tmp/mivra-restore.sql.gz
pnpm exec wrangler d1 execute mivra-db-restore --remote --file /tmp/mivra-restore.sql
rm /tmp/mivra-restore.sql

# 2. Compare counts with the old database before switching
pnpm exec wrangler d1 execute mivra-db-restore --remote --command \
  "SELECT (SELECT COUNT(*) FROM mailboxes) AS mailboxes,
          (SELECT COUNT(*) FROM mailbox_messages) AS placements,
          (SELECT COUNT(*) FROM messages WHERE parse_status='ready') AS ready"

# 3. Point wrangler.toml at the new database_id, deploy all Workers, and keep the
#    old database until the restore is confirmed.
```

Do not import into the live database on top of partial data. Either restore in
place with Time Travel or switch the binding to a freshly imported database.

---

## 5. Restore R2

R2 is content-addressed by key; restore only what is missing unless the bucket was
lost entirely.

```bash
# Single object (preferred for a few lost files)
rclone copy "backup:mivra-mail-data-backup/tenants/<tenant>/messages/<message>/raw.eml" \
  "r2prod:mivra-mail-data-prod/tenants/<tenant>/messages/<message>/raw.eml"

# Whole bucket (only after a confirmed loss; check the destination first)
rclone copy backup:mivra-mail-data-backup r2prod:mivra-mail-data-prod \
  --fast-list --transfers 8 --checkers 16 --dry-run
rclone copy backup:mivra-mail-data-backup r2prod:mivra-mail-data-prod \
  --fast-list --transfers 8 --checkers 16
```

**If Cloudflare is the thing that is lost** (account gone, not just a bad
delete), the Cloudflare mirrors are gone with it. Restore from Backblaze instead —
note the prefix, which the Cloudflare side does not have:

```bash
rclone lsf baob2:kigawa-net-bao/mivra-mail-data-backup/tenants/
rclone copy baob2:kigawa-net-bao/mivra-mail-data-backup \
  r2prod:mivra-mail-data-prod --fast-list --transfers 8 --checkers 16 --dry-run
```

`copy` will not delete extra objects in the destination. That is intentional: stale
objects are cleaned by the admin R2 sweep only when their D1 row is gone.

Object key shapes (see `packages/storage`):

- `tenants/<tenantId>/messages/<messageId>/raw.eml`
- `tenants/<tenantId>/messages/<messageId>/body.txt`
- `tenants/<tenantId>/messages/<messageId>/body.html`
- `tenants/<tenantId>/messages/<messageId>/attachments/<index>`
- outbound copies under `tenants/<tenantId>/send-jobs/<jobId>/...`

---

## 6. Verify after a restore

Run these in order and record the results in the incident notes.

```bash
# 1. Health (D1 probe included)
curl -fsS https://mivra.kigawa.net/health

# 2. Counts
pnpm exec wrangler d1 execute mivra-db-production --remote --command \
  "SELECT (SELECT COUNT(*) FROM tenants) AS tenants,
          (SELECT COUNT(*) FROM mailboxes) AS mailboxes,
          (SELECT COUNT(*) FROM messages) AS messages,
          (SELECT COUNT(*) FROM mailbox_messages) AS placements,
          (SELECT COUNT(*) FROM send_jobs WHERE status='queued') AS queued_sends"

# 3. Spot-check a raw object and an attachment
pnpm exec wrangler r2 object get \
  mivra-mail-data-prod/tenants/<tenantId>/messages/<messageId>/raw.eml \
  --file /tmp/check.eml
head -n 3 /tmp/check.eml
```

Then, in the web UI:

- sign in as a tenant admin and open the inbox;
- open a message with an attachment and download it;
- send a test mail and confirm it appears in Sent;
- check a label and a filter still exist;
- confirm `/health` is green and the external monitor has recovered.

---

## 7. Quarterly drill

Once a quarter, restore into staging (not production) and time it:

1. Export the current production database, then decrypt it to a scratch file
   (`age -d -i ~/.config/mivra-backup.agekey …`). This is also the only real test
   that the secret key still opens the archives.
2. Create/restore `mivra-db-staging` from the export.
3. Restore a sample of R2 objects (or the whole bucket if small).
4. Run the verification checklist against staging.
5. Record the elapsed time and any steps that were unclear; update this runbook.
6. Delete the scratch database and any local plaintext exports.

The drill is successful when a message with an attachment can be opened end-to-end
from the restored copies — **and** when the age key decrypted the export, since an
unreadable archive is a failed restore no matter what else worked.

---

## 8. What is not covered

- **In-flight Queues**: messages being parsed or sent at the moment of failure may
  be retried by Cloudflare Queues. Check the queue backlog and the `send_jobs`
  table after recovery.
- **SES reputation / DNS**: restoring data does not restore sender reputation.
  Keep SPF/DKIM/DMARC configuration in Git and re-verify after a domain move.
- **Keycloak**: users and credentials live in the identity provider, not in D1.
  Back it up according to its own runbook.
- **Cloudflare account recovery**: enable MFA and keep recovery codes offline.
