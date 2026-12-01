# mivra-imap-import

Imports existing mail from a Sakura mailbox (IMAPS) into Mivra through the admin Worker's
`POST /import/messages` endpoint. Run it from a trusted machine; it only **reads** from Sakura
(`BODY.PEEK[]`, read-only mailbox lock) and never deletes or flags anything there.

## Setup

Requires Node 22 and pnpm.

```bash
pnpm install
```

You need:

- the IMAP host (`xxx.sakura.ne.jp`), the user (the full mail address) and its password
- the target Mivra mailbox ID (`mailboxes.id`, a UUID) — the mailbox must already exist
- the admin API URL (`https://mivra-admin.kigawa.net`) and the `IMPORT_TOKEN` value configured on the admin Worker

## Usage

The password is read from the environment only; it is never accepted as an argument.

```bash
read -rs MIVRA_IMAP_PASSWORD; export MIVRA_IMAP_PASSWORD
read -rs MIVRA_IMPORT_TOKEN; export MIVRA_IMPORT_TOKEN   # do not pass --token: pnpm echoes the command line

# 1. Dry run: lists folders and counts what would be sent, sends nothing
pnpm --filter mivra-imap-import start -- \
  --host xxx.sakura.ne.jp --user me@example.com --mailbox-id <uuid> \
  --api-url https://mivra-admin.kigawa.net --dry-run

# 2. Try a few messages of a single folder
pnpm --filter mivra-imap-import start -- \
  --host xxx.sakura.ne.jp --user me@example.com --mailbox-id <uuid> \
  --api-url https://mivra-admin.kigawa.net --folder INBOX --limit 5

# 3. Everything
pnpm --filter mivra-imap-import start -- \
  --host xxx.sakura.ne.jp --user me@example.com --mailbox-id <uuid> \
  --api-url https://mivra-admin.kigawa.net
```

| Option | Meaning |
| --- | --- |
| `--host`, `--user` | IMAP server and login (required) |
| `--port` | IMAPS port, default 993 |
| `--mailbox-id`, `--api-url` | Target mailbox and admin API (required unless `--dry-run`) |
| `MIVRA_IMPORT_TOKEN` | Import token (env var; preferred over `--token`, which pnpm echoes) |
| `--folder <path>` | Only this IMAP folder (exact path as listed, e.g. `INBOX`) |
| `--limit <n>` | Stop after n messages (counted across folders) |
| `--since <date>` | Only messages with INTERNALDATE on/after this ISO date (e.g. `2020-01-01`) |
| `--dry-run` | Do not send or write state |

## Behaviour

- Folder mapping: `INBOX`→inbox, `Sent`/`Sent Items`/`送信済み`→sent, `Drafts`/`下書き`→drafts,
  `Trash`/`ゴミ箱`→trash, `Junk`/`迷惑メール`/`Spam`→junk, everything else→archive.
  Only the last segment of nested paths (`INBOX.Sent`) is compared, case-insensitively.
- `\Seen`→isRead, `\Flagged`→isStarred, INTERNALDATE→receivedAt.
- Each message is sent with `dedupKey = imap:<UIDVALIDITY>:<UID>`. The server records it, so re-sending
  the same message returns `duplicate` and creates nothing.
- One POST per message; HTTP 429, 5xx and network errors are retried up to 5 times with exponential backoff (1s, 2s, 4s, …).
  Other errors (e.g. 413 quota/too large) are reported and the message is skipped; the exit code is 1 if any failed.
- Progress is stored in `~/.local/state/mivra-imap-import/<user>.json` so re-runs skip finished messages.
  Deleting this file is safe: the server-side dedup still prevents duplicates (just slower).

## Notes

- If Sakura changes a folder's UIDVALIDITY, UIDs are renumbered and the messages are imported again as new ones.
- Messages are not filtered by the `\Deleted` flag; messages marked deleted but not yet expunged are imported.
- Single messages are limited to 25 MiB by the API.
- Tests: `pnpm --filter mivra-imap-import test` (or `pnpm test` at the repo root).
