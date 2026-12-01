# mivra-cutover

Automates the Cloudflare side of the Mivra cutover (inbound via Cloudflare Email Routing → `mivra-receiver-production`)
and generates the D1 setup SQL. Every command is a **dry run unless `--apply` is given**. Runbook:
`docs/operations/sakura-cutover.md`.

## Token

`CLOUDFLARE_API_TOKEN` (environment only; never pass it as an argument or commit it). Minimum permissions, scoped to the
single zone:

- Zone: Read
- DNS: Edit
- Email Routing Rules: Edit  (Email Routing enable/DNS may additionally require *Zone Settings: Edit* — see the runbook)

The zone ID is resolved with `GET /zones?name=<domain>`.

## Usage

```bash
read -rs CLOUDFLARE_API_TOKEN; export CLOUDFLARE_API_TOKEN
alias cutover='pnpm --filter mivra-cutover start --'

cutover check --domain kigawa.net --worker mivra-receiver-production            # read-only
cutover update-spf --domain kigawa.net --include amazonses.com [--apply]
cutover update-dmarc --domain kigawa.net --policy none --rua mailto:postmaster@kigawa.net [--apply]
cutover apply-email-routing --domain kigawa.net --worker mivra-receiver-production [--apply]
cutover rollback --domain kigawa.net --backup ~/.local/state/mivra-cutover/<file>.json [--apply]

# prints SQL on stdout (IDs on stderr); never touches D1
cutover setup --tenant-name kigawa --domain kigawa.net --mailbox me@kigawa.net [--quota-gb 10] [--tenant-id ..] [--domain-id ..]
```

| Command | What `--apply` does |
| --- | --- |
| `update-spf` | Merges `include:` into the existing apex SPF (keeps `include:freee.co.jp` etc.); creates one if none. Aborts if there are several SPF records. |
| `update-dmarc` | Sets `p=` / `rua=` on `_dmarc.<domain>`, keeping other tags (`aspf`, `adkim`, …). |
| `apply-email-routing` | Backup → delete non-Cloudflare MX → enable Email Routing → create Email Routing DNS → catch-all → worker → re-fetch and print. |
| `rollback` | Restores MX/SPF/DMARC from the backup (removes records not in it, recreates missing ones) and disables the catch-all. |

## Backups

Every `--apply` that changes DNS first writes `~/.local/state/mivra-cutover/<domain>-<timestamp>.json`
(mode 0600, atomic rename) containing MX, SPF, DMARC and the catch-all rule. Keep it until the cutover is finished.

## Cautions

- Run `check` and the dry run first and read the planned deletions.
- Email Routing's DNS setup can add its own SPF TXT. Two SPF records are invalid, so `apply-email-routing`
  merges Email Routing's includes (notably `include:_spf.mx.cloudflare.net`) into the existing SPF and then
  deletes the duplicate. `include:freee.co.jp` and any sending includes are kept. Verify with `check`.
- Rollback restores DNS from the backup file; changes made to those records after the backup are lost.
- Disabling the catch-all makes Cloudflare drop mail to unmatched addresses; restore the MX first in a real rollback
  (rollback does both in one run).
- Email Routing API response shapes were written from the public API docs and are not verified against the live
  API; check the output of the first dry run / `check`.
- Output includes DNS records (not secrets). The token is never printed.

## Development

```bash
pnpm --filter mivra-cutover typecheck
pnpm test
```
