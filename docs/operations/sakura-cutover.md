# Sakura → Mivra cutover runbook (kigawa.net)

Inbound moves to Cloudflare Email Routing (→ `mivra-receiver-production`), outbound to Amazon SES.
Tool: `tools/cutover` (see its README). All its commands are dry-run unless `--apply` is passed.

## Order

1. Mivra setup (tenant / domain / mailbox)
2. Import existing mail ([sakura-migration.md](./sakura-migration.md)) — Sakura still receives
3. SES verification (domain, DKIM, SPF, DMARC, sandbox exit, IAM, secrets)
4. Test sending
5. MX switch (Cloudflare Email Routing)
6. Post-cutover import (picks up mail that arrived on Sakura meanwhile)
7. Monitoring
8. Cancel Sakura (only after the grace period)

Current state: MX `0 kigawa.sakura.ne.jp`; SPF `v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp ~all`;
DMARC `v=DMARC1; p=quarantine; aspf=r; adkim=r`. Lower the MX TTL to 300 at least one old-TTL period before step 5.

## 1. Mivra setup

```bash
pnpm --filter mivra-cutover start -- setup --tenant-name kigawa --domain kigawa.net --mailbox me@kigawa.net > /tmp/setup.sql
# review /tmp/setup.sql (IDs are printed to stderr), then:
pnpm wrangler d1 execute mivra-db-production --remote --file /tmp/setup.sql
pnpm wrangler d1 execute mivra-db-production --remote --command "SELECT id, address, status FROM mailboxes"
```

Migrations must already be applied (`pnpm wrangler d1 migrations apply mivra-db-production --remote`).
The mailbox ID is what the IMAP import needs. Link your user to the mailbox (`mailbox_members`) so the web UI shows it.

## 2. Import existing mail

Follow `sakura-migration.md` (dry run → 5-message trial → full import). Sakura is never modified.

## 3. SES

1. Verify the **domain** `kigawa.net` (SES v2 identity, Easy DKIM) in the region used by `mivra-sender` (`ap-northeast-1`).
2. Add the **3 DKIM CNAMEs** shown by SES to Cloudflare DNS (DNS only, not proxied).
3. SPF — keep freee:
   ```bash
   pnpm --filter mivra-cutover start -- update-spf --domain kigawa.net --include amazonses.com            # dry run
   pnpm --filter mivra-cutover start -- update-spf --domain kigawa.net --include amazonses.com --apply
   ```
   Expected: `v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp include:amazonses.com ~all`.
4. DMARC — relax to observation first:
   ```bash
   pnpm --filter mivra-cutover start -- update-dmarc --domain kigawa.net --policy none --rua mailto:postmaster@kigawa.net --apply
   ```
5. Request **production access** (leave the sandbox). In the sandbox only verified recipients work.
6. IAM: a dedicated user with `ses:SendEmail` **and** `ses:SendRawEmail` (SESv2 raw
   content authorizes against the latter — see `README.md`, "Amazon SES & SNS setup"), then
   ```bash
   pnpm --filter mivra-sender exec wrangler secret put AWS_ACCESS_KEY_ID --env production
   pnpm --filter mivra-sender exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production
   ```
7. Configuration set `mivra-production` + SNS bounce/complaint → `mivra-ses-events` (see `README.md`, "Amazon SES & SNS setup").

## 4. Test sending

Send from the web UI to an external address (Gmail etc.). Check: delivered, "show original" shows
`spf=pass dkim=pass dmarc=pass`, and a `delivery_events` row appears.

## 5. MX switch

```bash
export CLOUDFLARE_API_TOKEN=...   # read -rs
pnpm --filter mivra-cutover start -- check --domain kigawa.net --worker mivra-receiver-production
pnpm --filter mivra-cutover start -- apply-email-routing --domain kigawa.net --worker mivra-receiver-production            # dry run
pnpm --filter mivra-cutover start -- apply-email-routing --domain kigawa.net --worker mivra-receiver-production --apply
```

This backs up MX/SPF/DMARC (note the printed path), deletes the Sakura MX, enables Email Routing, creates its DNS,
merges Email Routing's `include:_spf.mx.cloudflare.net` into the existing SPF (then removes the duplicate), sets the
catch-all to the Worker, and prints the result. Confirm there is still exactly **one** SPF record and it contains
`include:freee.co.jp`, `include:amazonses.com`, and `include:_spf.mx.cloudflare.net`.
If Cloudflare reports it cannot enable Email Routing, enable it once in the dashboard (Email → Email Routing) and rerun.
Before the switch, note the current catch-all (it was `kigawa01@outlook.jp` on kigawa.net); it is replaced by the
Worker, so mail is not forwarded there after the switch.

## 6. Verification

- `dig +short MX kigawa.net` → only `*.mx.cloudflare.net` (check with `@1.1.1.1` and `@8.8.8.8`).
- `dig +short TXT kigawa.net` / `TXT _dmarc.kigawa.net` — SPF/DMARC as intended.
- Send mail **from an external account** to me@kigawa.net → it appears in the web UI (parsing takes a moment).
- Send from Mivra via SES → arrives externally with SPF/DKIM/DMARC pass.
- Bounce / complaint: send to the SES simulator (`bounce@simulator.amazonses.com`, `complaint@simulator.amazonses.com`)
  and confirm rows in `delivery_events`.
- Post-cutover import (step 6): rerun the IMAP import; the dedup makes it safe.

## 7. Monitoring

`wrangler tail` on receiver/parser/sender/ses-events, DMARC `rua` reports, SES bounce/complaint rates, and the
`parse_status` query from `sakura-migration.md`. Keep `p=none` for about 1–2 weeks of clean reports, then restore:

```bash
pnpm --filter mivra-cutover start -- update-dmarc --domain kigawa.net --policy quarantine --apply
```

(`rua` is retained.) Delete `IMPORT_TOKEN` when imports are finished.

## Rollback

```bash
pnpm --filter mivra-cutover start -- rollback --domain kigawa.net --backup ~/.local/state/mivra-cutover/<file>.json          # dry run
pnpm --filter mivra-cutover start -- rollback --domain kigawa.net --backup ~/.local/state/mivra-cutover/<file>.json --apply
```

Restores the MX (`0 kigawa.sakura.ne.jp`), SPF and DMARC from the backup and disables the catch-all. Wait for the
TTL (300 s) to expire; verify with `dig`. Mail received by Mivra meanwhile stays in Mivra. If the tool is
unavailable, do the same by hand in the Cloudflare dashboard.

Cloudflare locks the DNS records it manages for Email Routing (MX/SPF/DKIM). Unlock them first
(Email Routing → Settings → Unlock) if the API refuses to delete or replace them during rollback.

## Cautions

- **Do not delete mail on Sakura**; keep the account for a grace period (weeks) after the MX switch.
- Keep `include:freee.co.jp` in SPF; only one SPF record may exist.
- DMARC: `p=none` first, observe, then `quarantine`.
- Cancel Sakura only after: a clean post-cutover import, working send/receive, and no mail still reaching Sakura.
- Backups in `~/.local/state/mivra-cutover/` contain DNS data only (no secrets) but keep them private.
