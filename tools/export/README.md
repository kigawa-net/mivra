# Mivra mailbox export

Download every message of a mailbox as `.eml` (RFC 5322) over the normal session
API. Use it for archiving, before cancellation, or to move to another mail system
that accepts EML/MBOX input.

The web reader also has a **元のメール** button for one message
(`GET /api/v1/mailboxes/:id/messages/:messageId/raw`); this CLI is the bulk version.

## Usage

```bash
# The cookie value is in the browser devtools:
# Application -> Cookies -> https://mivra.kigawa.net -> mivra_session
read -rs MIVRA_SESSION
export MIVRA_SESSION

./tools/export/export.mjs --mailbox me@example.com --out ./mivra-export
```

- `--mailbox` accepts the mailbox ID or address.
- `--folders` defaults to `inbox,sent,drafts,trash,junk,archive`.
- `--dry-run` lists the files without downloading (still needs a valid session).
- Re-running skips files that already exist, so an interrupted export resumes.
- Drafts are saved in the mailbox as composer data, not as raw `.eml`; they are
  counted as `without raw data` and skipped. Export them from the UI if needed.
- Output is one file per message: `<folder>/<date>_<subject>_<rowIdTail>.eml`.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--base-url` | `$MIVRA_BASE_URL` or `https://mivra.kigawa.net` | Mivra origin |
| `--cookie` | `$MIVRA_SESSION` | `mivra_session` cookie value |
| `--mailbox` | — | mailbox id or address (required) |
| `--out` | `./mivra-export` | output directory |
| `--folders` | all folders | comma-separated folder list |
| `--dry-run` | off | list without writing |

## Notes

- The session must belong to a user who can read the mailbox. The API enforces the
  tenant and mailbox boundary; the CLI never talks to D1 or R2 directly.
- Keep the export directory private (`umask 077` is a good default). EML files
  contain the full message and attachments.
- The CLI downloads one message at a time. A large mailbox may take a while; it is
  safe to stop and rerun.
- Raw files come from R2. A message whose raw object is missing is reported as
  `without raw data` and does not fail the rest of the export.
- If the session expires, the CLI stops with `session rejected`; sign in again and
  rerun (already downloaded files are skipped).

## Restore/import

The exported `.eml` files can be imported into another IMAP server with any
standard tool (for example `imapsync`-style tooling or a mail client's import
feature). Mivra itself is web-only and does not expose IMAP.
