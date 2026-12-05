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
| Raw mail, text/HTML bodies, attachments, Sent copies | R2 `mivra-mail-data-prod` | R2 durability + daily additive mirror |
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
- `age` or `gpg` if exports leave the operator's machine (recommended)

Keep backups **encrypted at rest**. A D1 export contains personal data (addresses,
subjects, message metadata).

### Secret inventory (names only; values live in the password manager)

`CLOUDFLARE_API_TOKEN`, `SESSION_SECRET`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `VAPID_PRIVATE_KEY`, `IMPORT_TOKEN`, `SES_EVENTS_TOKEN`.
Losing `SESSION_SECRET` only logs users out (they sign in again); losing the SES
keys stops sending until they are reissued.

---

## 3. Daily backup

Run once a day (cron, systemd timer, or a manual step after the morning check).
The commands are safe to re-run.

The checked-in [`tools/backup/backup.sh`](../../tools/backup/README.md) implements
sections 3.1–3.2 with dry-run, idempotent daily exports, retention, optional age
encryption, and an additive R2 copy:

```bash
cd /path/to/mivra
./tools/backup/backup.sh --dry-run --r2-dest backup:mivra-mail-data-prod   # preview
R2_DEST=backup:mivra-mail-data-prod ./tools/backup/backup.sh               # real run
```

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

# Optional: encrypt before it leaves this machine
# age -r "$AGE_RECIPIENT" -o "$BACKUP_DIR/mivra-db-$STAMP.sql.gz.age" \
#   "$BACKUP_DIR/mivra-db-$STAMP.sql.gz"
# rm "$BACKUP_DIR/mivra-db-$STAMP.sql.gz"

sha256sum "$BACKUP_DIR/mivra-db-$STAMP.sql.gz" >> "$BACKUP_DIR/SHA256SUMS"

# Keep 30 daily exports
find "$BACKUP_DIR" -name 'mivra-db-*.sql.gz' -mtime +30 -delete
```

Verify the export is not empty and contains the expected tables:

```bash
gzip -dc "$BACKUP_DIR/mivra-db-$STAMP.sql.gz" | head -n 5
gzip -dc "$BACKUP_DIR/mivra-db-$STAMP.sql.gz" | grep -c 'CREATE TABLE'
```

### 3.2 R2 mirror

Use **`rclone copy`, not `sync`**. Mail objects are immutable; `copy` is additive,
so deleting a message in production does not delete its backup copy.

```bash
rclone copy r2prod:mivra-mail-data-prod backup:mivra-mail-data-prod \
  --fast-list --transfers 8 --checkers 16 --stats-one-line
```

`~/.config/rclone/rclone.conf` (the account ID is not a secret, but keep the keys
out of Git):

```ini
[r2prod]
type = s3
provider = Cloudflare
access_key_id = <R2 access key>
secret_access_key = <R2 secret key>
endpoint = https://<account-id>.r2.cloudflarestorage.com
region = auto

[backup]
type = s3
provider = Cloudflare
access_key_id = <second-account or backup bucket key>
secret_access_key = <secret>
endpoint = https://<backup-account-id>.r2.cloudflarestorage.com
region = auto
```

A second **account** is better than a second bucket in the same account: an account
compromise or a mistaken bulk delete then cannot take both copies. If a second
account is not available, use a second bucket and keep the credentials separate.

Record the object count and size after each run:

```bash
rclone size backup:mivra-mail-data-prod --json >> "$BACKUP_DIR/r2-size.jsonl"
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
# 1. Create a scratch database and import the backup (unzip it first)
pnpm exec wrangler d1 create mivra-db-restore
gunzip -c "$HOME/backups/mivra/mivra-db-2026-12-05.sql.gz" > /tmp/mivra-restore.sql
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
rclone copy "backup:mivra-mail-data-prod/tenants/<tenant>/messages/<message>/raw.eml" \
  "r2prod:mivra-mail-data-prod/tenants/<tenant>/messages/<message>/raw.eml"

# Whole bucket (only after a confirmed loss; check the destination first)
rclone copy backup:mivra-mail-data-prod r2prod:mivra-mail-data-prod \
  --fast-list --transfers 8 --checkers 16 --dry-run
rclone copy backup:mivra-mail-data-prod r2prod:mivra-mail-data-prod \
  --fast-list --transfers 8 --checkers 16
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

1. Export the current production database.
2. Create/restore `mivra-db-staging` from the export.
3. Restore a sample of R2 objects (or the whole bucket if small).
4. Run the verification checklist against staging.
5. Record the elapsed time and any steps that were unclear; update this runbook.
6. Delete the scratch database and any local plaintext exports.

The drill is successful when a message with an attachment can be opened end-to-end
from the restored copies.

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
