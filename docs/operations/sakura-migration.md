# Sakura mailbox migration: importing existing mail

This document covers **only the import of existing mail** from the Sakura mailbox into Mivra.

## Where this fits in the overall migration

1. Prepare Mivra (tenant, domain, mailbox, migrations, `IMPORT_TOKEN`) — below.
2. **Import existing mail from Sakura via IMAP (this document).** Run it first, while Sakura still receives mail.
3. Switch MX to Cloudflare Email Routing (details elsewhere).
4. Switch outbound to SES (details elsewhere).
5. Run the import once more after the MX switch to pick up mail that arrived on Sakura in the meantime
   (the dedup makes this cheap and safe). Keep the Sakura mailbox for a grace period.

## Prerequisites

- Migration `002_import_records.sql` is applied to the target D1 database:
  `pnpm wrangler d1 migrations apply mivra-db-production --remote` (the deploy workflow also applies migrations).
- `mivra-admin` is deployed with the `MAIL_STORAGE` R2 and `RECEIVE_QUEUE` bindings, and `mivra-parser` is deployed
  (imported mail is parsed through the same queue as received mail).
- The target tenant, domain and mailbox exist, and the mailbox is `active` with enough `quota_bytes`
  (the import checks `used_bytes + size <= quota_bytes` and answers 413 otherwise).

## What you need

- The Mivra mailbox ID (`mailboxes.id`).
- `IMPORT_TOKEN`, set as an admin Worker secret (a random value; keep it out of git and shell history):
  ```bash
  python3 -c 'import secrets; print(secrets.token_hex(32))' \
    | pnpm --filter mivra-admin exec wrangler secret put IMPORT_TOKEN --env production
  ```
  Without it the endpoint answers 503. Remove it after the migration (`wrangler secret delete IMPORT_TOKEN --env production`).
- The Sakura IMAP host (`xxx.sakura.ne.jp`), the user (full mail address) and its password.
- A machine with Node 22 and pnpm.

## Procedure

```bash
pnpm install
read -rs MIVRA_IMAP_PASSWORD; export MIVRA_IMAP_PASSWORD
read -rs MIVRA_IMPORT_TOKEN; export MIVRA_IMPORT_TOKEN   # do not pass --token: pnpm echoes the command line

# 1. Dry run
pnpm --filter mivra-imap-import start -- --host xxx.sakura.ne.jp --user me@example.com \
  --mailbox-id <uuid> --api-url https://mivra-admin.kigawa.net --dry-run
# 2. Small trial
pnpm --filter mivra-imap-import start -- ... --folder INBOX --limit 5
# 3. Full import
pnpm --filter mivra-imap-import start -- ...
```

See `tools/imap-import/README.md` for all options. Check the trial in the web UI (folder, read/starred state, date)
before the full run.

## Verification

Run with `wrangler d1 execute mivra-db-production --remote --command "<SQL>"` (substitute `<mailbox>`).

```sql
-- imported count per folder
SELECT folder, COUNT(*) FROM import_records WHERE mailbox_id = '<mailbox>' GROUP BY folder;

-- import ledger vs. mailbox contents (should match for imported mail)
SELECT COUNT(*) FROM import_records ir
JOIN mailbox_messages mm ON mm.message_id = ir.message_id WHERE ir.mailbox_id = '<mailbox>';

-- parse progress (all should reach 'ready'; investigate 'parse_failed')
SELECT m.parse_status, COUNT(*) FROM messages m
JOIN import_records ir ON ir.message_id = m.id WHERE ir.mailbox_id = '<mailbox>' GROUP BY m.parse_status;

-- quota usage vs. imported bytes
SELECT used_bytes, quota_bytes FROM mailboxes WHERE id = '<mailbox>';
```

Also compare the per-folder message counts with the dry-run output.

## Re-running

Re-running is safe. The CLI skips what its state file records, and the server answers `duplicate` for any
`dedupKey` it already has. After a failure (network, 5xx, quota) fix the cause and run the same command again.
If you changed the mailbox quota, only the failed messages are retried.

## Rollback

Sakura is never modified, so the source stays intact. To undo an import of a mailbox:

```sql
-- list messages to remove first and review them
SELECT message_id FROM import_records WHERE mailbox_id = '<mailbox>';
```

Then delete the rows (`mailbox_messages` and attachments/addresses cascade from `messages`), subtract the sizes from
`mailboxes.used_bytes`, delete the matching `import_records`, and delete the R2 objects under
`tenants/<tenantId>/messages/<messageId>/`. Do this only for imported messages (join on `import_records`),
never for mail received through Email Routing. Remove the CLI state file
(`~/.local/state/mivra-imap-import/<user>.json`) before importing again, otherwise it will skip those messages.

## Cautions

- The endpoint stores the raw message and queues parsing; Mivra shows the message after the parser has run.
- `used_bytes` is incremented by the raw size on import. (The receiver does not currently update it.)
- Do not run two imports against the same mailbox in parallel with different state files; they stay correct
  (dedup is enforced by a unique key) but waste bandwidth.
- If Sakura changes a folder's UIDVALIDITY, its messages are imported again as new ones; check for duplicates by `Message-ID`
  (`messages(tenant_id, message_id_header)` is indexed once the parser has filled it in).
- Use the token only over HTTPS; rotate or delete `IMPORT_TOKEN` when finished.
- Max 25 MiB per message.
