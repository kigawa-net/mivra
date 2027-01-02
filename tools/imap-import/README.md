# mivra-imap-import

Imports existing mail from **any external IMAP server** (sakura, Gmail, Outlook/Microsoft 365, Dovecot, …)
into Mivra through the admin Worker's `POST /import/messages` endpoint. Run it from a trusted machine; it
only **reads** from the source server (`BODY.PEEK[]`, read-only mailbox lock) and never deletes or flags
anything there.

## Setup

Requires Node 22 and pnpm.

```bash
pnpm install
```

You need:

- the IMAP host, the login (usually the full mail address) and a credential
  — a password (`MIVRA_IMAP_PASSWORD`) **or** an OAuth2 access token (`MIVRA_IMAP_ACCESS_TOKEN`)
- the target Mivra mailbox: either its address (`--address me@example.com`, preferred) or its
  UUID (`--mailbox-id`, `mailboxes.id`) — the mailbox must already exist
- the admin API URL (`https://mivra-admin.kigawa.net`) and the `IMPORT_TOKEN` value configured on the admin Worker

## Usage

Credentials are read from the environment only; they are never accepted as arguments.

```bash
read -rs MIVRA_IMAP_PASSWORD; export MIVRA_IMAP_PASSWORD
read -rs MIVRA_IMPORT_TOKEN; export MIVRA_IMPORT_TOKEN   # do not pass --token: pnpm echoes the command line

# 1. Dry run: lists folders and counts what would be sent, sends nothing
pnpm --filter mivra-imap-import start -- \
  --host imap.example.com --user me@example.com --address me@example.com \
  --api-url https://mivra-admin.kigawa.net --dry-run

# 2. Try a few messages of a single folder
pnpm --filter mivra-imap-import start -- \
  --host imap.example.com --user me@example.com --address me@example.com \
  --api-url https://mivra-admin.kigawa.net --folder INBOX --limit 5

# 3. Everything
pnpm --filter mivra-imap-import start -- \
  --host imap.example.com --user me@example.com --address me@example.com \
  --api-url https://mivra-admin.kigawa.net
```

| Option | Meaning |
| --- | --- |
| `--host`, `--user` | IMAP server and login (required) |
| `--port` | Default 993 (implicit TLS), or 143 with `--starttls` |
| `--starttls` | Connect cleartext and require STARTTLS instead of implicit TLS |
| `--address`, `--mailbox-id` | Target mailbox by address (preferred) or by UUID (required unless `--dry-run`) |
| `--api-url`, `MIVRA_IMPORT_TOKEN` | Admin API and import token (required unless `--dry-run`) |
| `--folder <path>` | Only this IMAP folder (exact path as listed, e.g. `INBOX`) |
| `--limit <n>` | Stop after n messages (counted across folders) |
| `--delay <ms>` | Sleep n milliseconds between message uploads (rate limit; default 0) |
| `--max-consecutive-failures <n>` | Stop after n uploads fail in a row (daily quota spent; default 20) |
| `--since <date>` | Only messages with INTERNALDATE on/after this ISO date (e.g. `2020-01-01`) |
| `--dry-run` | Do not send or write state |

## Connecting to specific servers

**sakura (and most traditional Japanese hosts)** — implicit TLS on port 993, password:

```bash
export MIVRA_IMAP_PASSWORD=...
pnpm --filter mivra-imap-import start -- \
  --host xxx.sakura.ne.jp --user me@example.com --address me@example.com \
  --api-url https://mivra-admin.kigawa.net
```

**Cleartext-with-STARTTLS hosts** (port 143) — add `--starttls`. The connection fails rather than
downgrading to plaintext if the server does not offer STARTTLS.

**Gmail** — either

- an **app password** (Google Account → 2-Step Verification → App passwords) with
  `--host imap.gmail.com --user me@gmail.com`, using `MIVRA_IMAP_PASSWORD`; or
- an **OAuth2 access token** with scope `https://mail.google.com/`, exported as
  `MIVRA_IMAP_ACCESS_TOKEN` (sent as `XOAUTH2`).

  Note: this tool does not refresh tokens. Supply one that is still valid for the whole run;
  for long imports prefer the app password.

**Microsoft 365 / Outlook** — `--host outlook.office365.com`. Consumer accounts use an app password;
tenant accounts need OAuth2 (`MIVRA_IMAP_ACCESS_TOKEN`), which requires an Azure app with the
`IMAP.AccessAsApp` application permission or a delegated token with `IMAP.AccessAsUser.All`.

**Self-signed certificates** — TLS certificates are verified against Node's CA store. For a server
with its own CA or a self-signed certificate, point Node at it instead of disabling verification:

```bash
env NODE_EXTRA_CA_CERTS=/path/to/ca.pem pnpm --filter mivra-imap-import start -- ...
```

## Rate limiting

Every imported message spends D1 rows (dedup lookup, mailbox, parser writes), so a
bulk import of a few thousand messages can exhaust the database's **daily free-tier
quota** — after which every D1 read in the whole app fails until midnight UTC. Use
`--delay` to spread the load out, and prefer small per-day batches for big mailboxes:

```bash
pnpm --filter mivra-imap-import start -- ... --delay 600   # 100 messages/minute
```

The state file and server-side dedup make it safe to stop and resume at any time,
so a multi-day import loses nothing. Watch for `failed (HTTP 500)` lines: with the
free tier they usually mean the daily D1 quota is spent. After 20 consecutive
failures (`--max-consecutive-failures`) the run stops instead of burning retries
on every remaining message; re-run after the reset at midnight UTC.

On the free tier both the daily read quota (5M rows) and the daily write quota
(100k rows) are easy to hit with a few thousand imports. A `--delay 600` run that
imports ~3,000 messages and then stops is the expected shape; the next day's run
picks up from the state file.

## Behaviour

- **Folder mapping** prefers the server's own SPECIAL-USE flag (RFC 6154, or Gmail's legacy XLIST):
  `\Inbox`→inbox, `\Sent`→sent, `\Drafts`→drafts, `\Trash`→trash, `\Junk`→junk,
  `\Archive` and `\All`→archive. When the server reports no flag, the last path segment of the
  folder name is matched case-insensitively (`INBOX.Sent`, `[Gmail]/Sent Mail`, `Sent Items`,
  `Deleted Items`, `Junk Email`, `送信済み`, `迷惑メール`, …).
- Aggregate views (`\Flagged`, i.e. Gmail's *Starred*) are **skipped**: their messages are imported
  from the folders they actually live in, so importing them again would only duplicate them.
  Passing such a folder explicitly with `--folder` imports it into archive instead.
- Unknown folders go to archive.
- `\Seen`→isRead, `\Flagged`→isStarred, INTERNALDATE→receivedAt.
- Each message is sent with `dedupKey = imap:<UIDVALIDITY>:<UID>`. The server records it, so re-sending
  the same message returns `duplicate` and creates nothing.
- One POST per message; HTTP 429, 5xx and network errors are retried up to 5 times with exponential backoff (1s, 2s, 4s, …).
  Other errors (e.g. 413 quota/too large) are reported and the message is skipped; the exit code is 1 if any failed.
- Progress is stored in `~/.local/state/mivra-imap-import/<user>.json` so re-runs skip finished messages.
  Deleting this file is safe: the server-side dedup still prevents duplicates (just slower).

## Notes

- If the source server changes a folder's UIDVALIDITY, UIDs are renumbered and the messages are
  imported again as new ones.
- Messages are not filtered by the `\Deleted` flag; messages marked deleted but not yet expunged are imported.
- Single messages are limited to 25 MiB by the API.
- Tests: `pnpm --filter mivra-imap-import test` (or `pnpm test` at the repo root).
