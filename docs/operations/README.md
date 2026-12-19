# Mivra Operations & Runbook

Related docs:

- [Backup & restore runbook](./backup-restore.md) — D1 Time Travel/export, R2 mirror, restore and drill.
- [Backup CLI](../../tools/backup/README.md) — the checked-in daily backup script.
- [External-domain ingest](./external-domain-ingest.md) — relaying mail from another Cloudflare account.
- [Sakura migration](./sakura-migration.md) / [cutover](./sakura-cutover.md) — a concrete migration.

## GitHub Actions deployment credentials

The deploy workflow sends every push to `main` and `develop` to the `staging` GitHub environment. A manual `workflow_dispatch` run deploys the selected ref to `production`. Both environments rely on two GitHub Actions **Secrets**:

| Secret | Meaning |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Least-privilege Cloudflare API token (Workers Scripts:Edit, D1:Edit, and read access to the account) |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID used by Wrangler (from the Cloudflare dashboard) |

```bash
# Rotate the token without echoing it into shell history
gh secret set -f <(printf 'CLOUDFLARE_API_TOKEN=%s\nCLOUDFLARE_ACCOUNT_ID=%s\n' "$TOKEN" "$ACCOUNT_ID")
```

Secrets are read at run time only. Rotate the token by rerunning the command above; no workflow change is needed.

The job applies D1 migrations and deploys `mivra-web`, `mivra-admin`, `mivra-receiver`, `mivra-parser`, `mivra-sender`, and `mivra-ses-events`.

To deploy manually without GitHub Actions:

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>
pnpm --filter mivra-web exec wrangler deploy --env production
pnpm --filter mivra-admin exec wrangler deploy --env production
```

## Database Migrations

D1 schema migrations are managed through SQL files in the `migrations/` directory.

```bash
# Apply migrations to local development D1 database
pnpm wrangler d1 migrations apply mivra-db --local

# Apply migrations to remote staging / production
pnpm wrangler d1 migrations apply mivra-db-staging --remote
pnpm wrangler d1 migrations apply mivra-db-production --remote
```

## Scheduled send

`POST /api/v1/messages/send` accepts `scheduledAt`. The job is stored with
`scheduled_at` and `enqueued_at = NULL`, and the **sender Worker's per-minute
cron** enqueues it when due. This requires:

- migrations `012_snooze.sql` and `013_scheduled_send.sql` applied
- the `SEND_QUEUE` producer binding on `mivra-sender` (present in `wrangler.toml`)
- the `[triggers] crons = ["* * * * *"]` entry on each environment

A scheduled send can be cancelled with the normal cancel endpoint until the
sender picks it up. The Sent-folder copy is created at scheduling time.

## Secret Management

Secrets must never be committed to git. Configure them with the Wrangler CLI:

```bash
# Session secret (same value on web AND admin; rotate both together)
python3 -c 'import secrets; print(secrets.token_hex(32))' \
  | pnpm --filter mivra-web exec wrangler secret put SESSION_SECRET --env production
# repeat the same value for mivra-admin:
pnpm --filter mivra-admin exec wrangler secret put SESSION_SECRET --env production

# Set AWS SES credentials on sender worker
pnpm --filter mivra-sender exec wrangler secret put AWS_ACCESS_KEY_ID --env production
pnpm --filter mivra-sender exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production

# Token that SNS must present when calling the SES events endpoint
pnpm --filter mivra-ses-events exec wrangler secret put SES_EVENTS_TOKEN --env production

# SES receipt-rule ingest (receiving for a domain whose DNS is not on Cloudflare)
pnpm --filter mivra-admin exec wrangler secret put SES_INGEST_TOKEN --env production
pnpm --filter mivra-admin exec wrangler secret put AWS_ACCESS_KEY_ID --env production
pnpm --filter mivra-admin exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production
```

`SES_INGEST_TOKEN` guards `POST /import/ses` the same way `SES_EVENTS_TOKEN`
guards the events endpoint: SNS can only carry credentials in the subscription
URL, so subscribe with
`https://mivra-admin.kigawa.net/import/ses?token=<token>`. The two
`AWS_*` secrets on `mivra-admin` are a **separate, read-only** IAM user
(`s3:GetObject` on the ingest bucket only) — not the sender's credentials.
Without them the endpoint answers 503 and imports nothing.

When `SES_EVENTS_TOKEN` is set, `POST /api/v1/ses/events` accepts it either as
`Authorization: Bearer <token>` or as a `?token=<token>` query parameter. Because
SNS HTTP subscriptions can only add credentials through the subscription URL,
subscribe with `https://mivra-ses-events-production.<account>.workers.dev/api/v1/ses/events?token=<token>`.
Without the secret the endpoint is open, which is only intended for local development.

`SESSION_SECRET` must be identical on `mivra-web` and `mivra-admin` (they share the
`mivra_session` cookie). It deliberately lives outside `wrangler.toml`: a plain
`[vars]` entry would be readable from the Cloudflare API and would be overwritten
by every deploy. Rotating it invalidates all existing sessions, so users have to
log in again.

## Web Push notifications (closed-tab mail alerts)

New mail wakes subscribed browsers even with the tab closed. The parser sends an
**empty** push (no message content passes through the push service); the service
worker (`apps/web-ui/public/sw.js`, copied to `apps/web/public/sw.js` at build
time) then fetches `GET /api/v1/push/latest` with the session cookie and shows
the newest inbox message as an OS notification.

Setup per environment (staging/production; local dev already has throwaway keys
in `wrangler.toml`):

```bash
# 1. Generate a VAPID P-256 keypair (one pair per environment is fine)
pnpm --filter mivra-generate-vapid generate

# 2. Publish the public key where the page can read it (mivra-web)
#    -> set VAPID_PUBLIC_KEY in apps/web/wrangler.toml [env.<name>.vars]

# 3. Give the parser the signing key and contact address
pnpm --filter mivra-parser exec wrangler secret put VAPID_PRIVATE_KEY --env production  # paste the JWK line
#    -> set VAPID_PUBLIC_KEY (same value) and VAPID_SUBJECT (mailto:) in
#       apps/parser/wrangler.toml [env.<name>.vars]

# 4. Apply the push_subscriptions table
pnpm wrangler d1 migrations apply mivra-db-production --remote
```

Behavior notes:

- Subscriptions are per user + browser endpoint (`push_subscriptions`). A user
  enables them from the mailbox toolbar ("閉じても通知を受け取る"); the button
  requests `Notification` permission, subscribes via the push service, and
  registers the endpoint with `POST /api/v1/push/subscriptions`.
- The parser fans out to members of each receiving mailbox plus `tenant_admin`s
  of its tenant. Delivery is best effort: push failures never fail the parse,
  and endpoints the push service reports as gone (404/410) are deleted so they
  stop being retried.
- Without `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` the push endpoints stay inert:
  the UI falls back to the in-page toast + `Notification` path and the parser
  skips fan-out.

## Amazon SES & SNS setup

The sender Worker and the SES events Worker both need AWS resources that are not
managed by this repository yet. Order of operations:

1. **Verify the sending domain / address** in SES in the region used by `mivra-sender`.
   Until this is done SES rejects outbound mail. Alias domains count as
   sending domains: every domain used in an alias `source_address` must be
   verified too (domain-level verification covers all its addresses).
2. **Create an SES configuration set** and add an SNS event destination for
   `Delivery`, `Bounce`, `Complaint`, and `Reject`. Point it at an SNS topic in the
   same region.
3. **Store least-privilege IAM credentials** for SES sending:
   ```bash
   pnpm --filter mivra-sender exec wrangler secret put AWS_ACCESS_KEY_ID --env production
   pnpm --filter mivra-sender exec wrangler secret put AWS_SECRET_ACCESS_KEY --env production
   ```
   The sending region is configured in `apps/sender/wrangler.toml`; the same region
   must be used for SES and SNS.
   The sender posts raw MIME to the SES API v2 `outbound-emails` endpoint
   (`/v2/email/outbound-emails`) with `Content.Raw`. **SESv2 raw content
   authorizes against `ses:SendRawEmail`, not `ses:SendEmail`**, so the policy
   must grant both:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["ses:SendEmail", "ses:SendRawEmail"],
         "Resource": "arn:aws:ses:*:ACCOUNT_ID:identity/*"
       }
     ]
   }
   ```

   `arn:aws:ses:*:` (region wildcard) is deliberate: the sending region has
   moved before, and a region-scoped resource brings the same outage back.
   Granting only `ses:SendEmail` does not fail at setup time — it fails on the
   first send with `403 ... not authorized to perform 'ses:SendRawEmail'`, and
   the job is left in `send_jobs` as `failed`. See
   [Recovering from a send failure](#recovering-from-a-send-failure).
4. **Subscribe the events Worker to the SNS topic** with the token in the URL:
   ```bash
   aws sns subscribe \
     --topic-arn <topic-arn> \
     --protocol https \
     --notification-endpoint "https://mivra-ses-events-production.kigawa-e9f.workers.dev/api/v1/ses/events?token=<SES_EVENTS_TOKEN>"
   ```
   SNS posts a `SubscriptionConfirmation` message to that URL; the Worker confirms it
   by fetching the `SubscribeURL` (only `https://sns.<region>.amazonaws.com/` targets
   are allowed, which keeps the endpoint from becoming an SSRF primitive) and answers
   `{"status":"subscription_confirmed"}`. If the automatic confirmation fails, confirm
   manually with the `SubscribeURL` returned by `aws sns subscribe`.
5. Send a test message and check the delivery event lands in
   `delivery_events` (`wrangler d1 execute DB --remote --env production --command "SELECT type, occurred_at FROM delivery_events ORDER BY created_at DESC LIMIT 5"`).

Note that the events endpoint matches SES message IDs against `send_jobs.ses_message_id`.
Events for messages the sender never recorded (or for the wrong environment) return
503 so SNS retries; they are not stored.

### Keeping AWS cost minimal

Current list prices (checked 2026-11): SES à la carte is $0.10 per 1,000 outbound
emails, the Essentials plan is $0.16 per 1,000, attachments are $0.12/GB, dedicated
IPs are $24.95/month, and SNS publishes are $0.50 per million with HTTP deliveries at
$0.60 per million (first 1M publishes and first 100k HTTP deliveries are free).

Decisions that keep the bill near zero:

- **Use à la carte SES pricing.** New accounts default to Essentials at $0.16/1,000.
  We do not use Virtual Deliverability Manager, so à la carte is cheaper
  ($0.10/1,000, roughly 37% less). Switch in the SES console under pricing plans.
- **No dedicated IPs.** The shared pool is free; $24.95/month per IP is not justified
  at this volume.
- **No SES inbound / Mail Manager.** Inbound mail arrives through Cloudflare Email
  Routing, so the $0.10/1,000 inbound charge never applies.
- **Only Bounce, Complaint, Reject (and Delivery) event types.** Open/Click tracking
  multiplies SNS publishes and D1 writes without adding anything the product needs.
  Do not enable open or click tracking on the configuration set.
- **One topic, one HTTPS subscription.** Email/SMS SNS subscriptions are $2.00/100k
  and $0.006+/message; neither is needed.
- **Keep the event JSON under 64 KB.** SNS bills per 64 KB chunk, so a larger payload
  silently costs more requests and deliveries.
- **Staging sends nothing.** `mivra-sender-staging` deliberately has no AWS
  credentials, so experiments in staging never reach SES or SNS.
- **Tokyo region.** SES/SNS pricing is the same as other regions, but keeping the
  region next to the users avoids extra data transfer.

Expected cost at 10,000 emails/month: about **$1.00** for sending, $0 for SNS (inside
the free tier), and $0 for inbound.

## Recovering from a send failure

Symptom: the message never leaves, the UI shows it failed, and `send_jobs` holds
a `failed` row whose `error_message` is the verbatim AWS response:

```bash
pnpm exec wrangler d1 execute mivra-db-production --remote \
  --command "SELECT id, status, error_message, created_at FROM send_jobs WHERE status='failed' ORDER BY created_at DESC LIMIT 5"
```

That message names both the IAM principal and the identity ARN, so it tells you
exactly what to fix. The three ways this breaks:

| `error_message` contains | Cause | Fix |
| --- | --- | --- |
| `not authorized to perform 'ses:SendRawEmail'` on `...:identity/...` | the policy grants `ses:SendEmail` only | 1. below |
| `not authorized to perform 'ses:SendRawEmail'` on `...:configuration-set/...` | the policy grants only `identity/*`; SES also authorizes the configuration set named in the request | 1. below |
| `Email identity ... does not exist` | `AWS_REGION` in `apps/sender/wrangler.toml` has no identity for the From domain | 2. below |
| the API call succeeds but external mail never arrives | the account is still in the SES sandbox | 3. below |

### 1. Grant the send permissions

SESv2 `SendEmail` with `Content.Raw` — which is exactly what `mivra-sender`
sends — authorizes against **`ses:SendRawEmail`**. A policy with only
`ses:SendEmail` therefore passes review and fails on the first message.

The same call is authorized against **two** resources: the From identity and
the configuration set (`mivra-sender` always sends `ConfigurationSetName`). A
policy that names only `identity/*` is rejected on the configuration set, and
SES rejects the message before accepting it, so nothing is delivered.

Managed by Terraform (no account ID or user name written down — this
repository is public, and Terraform reads both from the caller):

```bash
cd infrastructure/terraform
terraform init
terraform apply        # creates the mivra-ses-send policy on the mivra-sender user
```

Console fallback, if Terraform is unavailable:

```bash
aws sts get-caller-identity                      # account id
aws iam list-users --query 'Users[].UserName'    # the sender user is named in the 403

cat > /tmp/sender-send.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ses:SendEmail", "ses:SendRawEmail"],
      "Resource": "arn:aws:ses:*:ACCOUNT_ID:identity/*"
    }
  ]
}
JSON

aws iam put-user-policy --user-name USER_NAME \
  --policy-name mivra-sender-send \
  --policy-document file:///tmp/sender-send.json
```

Substitute the account id and user name printed by the two commands above.

### 2. Confirm the identity exists in the sending region

```bash
aws sesv2 get-email-identity --email-identity example.com --region ap-northeast-1 \
  --query VerificationStatus
```

`Verified` means the three Easy DKIM CNAMEs
(`<token>._domainkey.<domain>` → `<token>.dkim.amazonses.com`) resolve. With Easy
DKIM those CNAMEs *are* the domain verification — there is no `_amazonses` TXT in
the current flow, so its absence is not a fault. All three must resolve; if the
region has no identity at all, either verify it there or point `AWS_REGION` at a
region that already has it (changing the region alone does not create one).

### 3. Confirm the account may send to anyone

```bash
aws sesv2 get-account --region ap-northeast-1 --query ProductionAccessEnabled
```

`true` means production access. In the sandbox SES accepts the API call but
only delivers to verified addresses, so a test to an external address produces
nothing and no `delivery_events` row.

**Status (2026-12-16): production access is granted for ap-northeast-1.**
Quota 50,000 messages/day at 14 messages/second. A message to an external
address that leaves `send_jobs` as `sent` and shows a `delivery_events` row is
the end-to-end proof; the sandbox behaviour above is only what you will see if
access is ever lost again.

If it is `false`, request it from the CLI (no support plan needed; this opens
the same review case as the console's "Request production access"):

```bash
aws service-quotas request-service-quota-increase \
  --service-code ses --quota-code L-804C8AE8 --desired-value 1000 \
  --region ap-northeast-1   # Sending quota: 200/day -> 1000/day
aws service-quotas request-service-quota-increase \
  --service-code ses --quota-code L-CDEF9B6B --desired-value 5 \
  --region ap-northeast-1   # Sending rate: 1/sec -> 5/sec
```

Then watch for the verdict (typically within 24 hours, up to 96):

```bash
aws service-quotas list-requested-service-quota-change-history \
  --service-code ses --region ap-northeast-1 \
  --query 'RequestedQuotas[*].{Quota:QuotaName,Status:Status,Created:Created}'
```

A past denial stays visible as `CASE_CLOSED`. If AWS asks for use-case details
(by mail to the additional contact address), answer with: what is sent
(personal correspondence + opted-in notifications, no marketing or lists),
how bounces/complaints are handled (SNS feedback recorded per send job,
account-level suppression list on), and the expected volume.

### 4. Retry and verify

Send a fresh test message from the web UI (or requeue the failed job), then:

```bash
pnpm exec wrangler d1 execute mivra-db-production --remote \
  --command "SELECT type, occurred_at FROM delivery_events ORDER BY created_at DESC LIMIT 5"
```

A `delivered` row means the whole round trip — IAM, identity, SES, SNS, the events
Worker — works. No row with `send_jobs` back at `accepted_by_ses` means the
configuration set and its SNS destination (step 2 of the setup above) are the next
thing to check.

## Migration runbooks

- [`sakura-migration.md`](./sakura-migration.md): importing existing mail from a Sakura mailbox over IMAP.
- [`sakura-cutover.md`](./sakura-cutover.md): switching MX to Cloudflare Email Routing and outbound to SES.
- [`external-domain-ingest.md`](./external-domain-ingest.md): receiving mail for a domain that is not hosted in Mivra's Cloudflare account — either a relay Worker on a zone in another Cloudflare account, or Amazon SES receipt rules when the customer's DNS is not on Cloudflare at all.

## Monitoring & Observability

- Workers observability logs and distributed traces are enabled in `wrangler.toml` for all Workers.
- View live stream logs using `wrangler tail`:
  ```bash
  pnpm --filter mivra-web exec wrangler tail
  pnpm --filter mivra-receiver exec wrangler tail
  pnpm --filter mivra-parser exec wrangler tail
  pnpm --filter mivra-sender exec wrangler tail
  ```
- **Send health**: on the top of every hour `mivra-sender` posts to the
  `NOTIFY_WEBHOOK` Discord webhook (the same one the backup uses) when a send
  failed in the last hour, or a job has sat in `queued`/`sending` for over 30
  minutes. A failure alerts once — in the hour it happened — while a stuck job
  keeps alerting until it moves. Unset `NOTIFY_WEBHOOK` disables it, and an
  unreachable webhook is logged, never fatal:
  ```bash
  pnpm --filter mivra-sender exec wrangler secret put NOTIFY_WEBHOOK --env production
  ```
  This is the only thing that would have caught the `403` outage described in
  [Recovering from a send failure](#recovering-from-a-send-failure): a failed send
  is otherwise silent, because `message.sent` is only emitted on success.

## Vacation auto-replies

A mailbox owner enables the responder from the mailbox sidebar (不在通知). The
parser checks `mailbox_auto_replies` for every receiving mailbox and, when on,
queues a normal send job through `SEND_QUEUE`:

- one reply per sender per 24 hours (`auto_reply_log`), keyed by the lowercased
  `From` address;
- skipped for automated mail (`Auto-Submitted` other than `no`, `X-Autoreply`,
  `Precedence: bulk|list|junk`, `List-Id`), the mailbox's own address, disabled
  mailboxes and inactive tenants;
- the subject falls back to `Re: <original subject>`, `In-Reply-To`/`References`
  carry the original Message-ID, and `Auto-Submitted: auto-replied` is set;
- a copy is stored in the mailbox's Sent folder (best effort; failures are logged as
  `auto_reply_sent_copy_failed`);
- `mivra-parser` needs the `SEND_QUEUE` producer binding (already in
  `apps/parser/wrangler.toml` for all environments).

Auto-reply failures are logged (`auto_reply_failed`) and never fail the parse or
the inbound delivery.

## Trash retention

The admin Worker's daily cron also deletes messages that have been in the trash
longer than `TRASH_RETENTION_DAYS` (default 30, set to `0` to disable). The clock
starts when a message is moved to the trash (`mailbox_messages.trashed_at`), not
when it arrived; moving it out of the trash clears the stamp. Legacy rows that
were already in the trash before migration 009 have `trashed_at = NULL` and are
never purged automatically.

- Up to 200 placements per run (oldest first). Placements are removed and the
  mailbox's `used_bytes` is reduced; the message row and its R2 objects (raw,
  text/HTML body, attachments) are only removed when no other mailbox still holds
  it.
- R2 failures are logged (`trash_retention_r2_failed`); the message rows are already
  gone, so the daily R2 orphan sweep finishes the cleanup.
- Manual run (platform_admin):

```bash
curl -X POST https://mivra-admin.kigawa.net/maintenance/trash-purge \
  --cookie "mivra_session=<platform_admin session>"
# => {"retentionDays":30,"deleted":2,"messagesDeleted":2}
```

## Orphaned R2 object sweep

Deleting a message removes its D1 rows first and then its R2 objects; a failed R2
call is logged (`message_purge_r2_failed`, `trash_empty_r2_failed`,
`draft_attachment_r2_cleanup_failed`) and left for a later sweep. The admin Worker
runs one daily after the audit prune (03:00 UTC) and can be triggered manually:

```bash
curl -X POST https://mivra-admin.kigawa.net/maintenance/r2-sweep \
  --cookie "mivra_session=<platform_admin session>"
# => {"scanned":500,"deleted":3,"kept":497,"ignored":0,"failed":0}
```

Behavior:

- Scans `tenants/` objects in pages, at most `R2_SWEEP_MAX_OBJECTS` (default 500) per run.
- Skips anything uploaded within `R2_SWEEP_MIN_AGE_HOURS` (default 24), so a key
  written just before its D1 insert is never treated as an orphan.
- Deletes objects only when the parsed message ID has no `messages` row, or the
  outbound job ID has no `send_jobs` row. Unknown key shapes are counted as
  `ignored` and left alone.
- A failed delete batch is counted in `failed` and logged per key; the next run retries.
