# Workflow integrations (n8n / Zapier / Make)

Mivra exposes one tenant-scoped API token and a webhook. Together they let any
workflow tool — n8n, Zapier, Make, or your own script — react to incoming mail
without a custom connector.

- **Outbound**: Mivra POSTs an event to your webhook — `message.received` when a
  message lands in a mailbox inbox, and `message.sent` / `message.bounced` /
  `message.complained` when a send is accepted by SES, bounces, or is reported
  as spam. You choose which ones at registration time.
- **Inbound**: the same token authenticates normal REST calls, so the workflow
  can read the body, reply, label, or move the message.

Nothing else has to be enabled: the token replaces the browser session cookie
for API calls, and no extra binding or Worker is required.

---

## 1. Issue a token

A token belongs to a **tenant**. Issue one from the API with a tenant admin's
session (the browser cookie), then store it in the workflow tool as a secret.

```bash
curl -sS -X POST https://mivra.kigawa.net/api/v1/workflow/tokens \
  -H 'Content-Type: application/json' \
  -H "Cookie: mivra_session=$SESSION" \
  -d '{"name":"n8n production"}'
```

```json
{
  "success": true,
  "data": {
    "id": "0193f0c4-…",
    "name": "n8n production",
    "prefix": "mvw_9f2c1a7b",
    "expiresAt": null,
    "createdAt": "2026-12-06T02:00:00.000Z",
    "token": "mvw_9f2c1a7b…"
  },
  "warning": "Store this token now. It is hashed on the server and cannot be shown again."
}
```

- The plaintext `token` appears **once**. Only its SHA-256 hash is stored.
- `prefix` (first 12 characters) is what the list endpoint returns, so you can
  tell tokens apart later.
- Optional: `{"expiresAt":"2027-06-01T00:00:00Z"}` (default never expires).
- Limits: 20 tokens per tenant, names 1–80 characters.

List and revoke:

```bash
curl -sS https://mivra.kigawa.net/api/v1/workflow/tokens \
  -H "Cookie: mivra_session=$SESSION"

curl -sS -X DELETE https://mivra.kigawa.net/api/v1/workflow/tokens/<id> \
  -H "Cookie: mivra_session=$SESSION"
```

Use the token for every other call:

```bash
curl -sS "https://mivra.kigawa.net/api/v1/mailboxes" \
  -H "Authorization: Bearer $MIVRA_TOKEN"
```

A token acts as its **creator** for authorization: the same role and mailbox
memberships that user has. Issue tokens from an account that already has the
access the workflow needs.

- **Reading** works for any mailbox of the tenant (tenant admin can read all).
- **Sending and drafts** require the creator to be a member (owner/member) of
  that mailbox — being a tenant admin alone is not enough, by design. Add the
  user to the mailbox first if the workflow must reply.

Treat a token like a password. Revoke it immediately if it leaks; revocation is
effective on the next request.

---

## 2. Register a webhook

Webhooks are **per mailbox**. Register up to 10 per mailbox:

```bash
curl -sS -X POST https://mivra.kigawa.net/api/v1/mailboxes/$MAILBOX_ID/webhooks \
  -H "Authorization: Bearer $MIVRA_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "url": "https://n8n.example.com/webhook/mivra",
    "events": ["message.received"],
    "secret": "a-long-random-signing-secret",
    "description": "Support inbox → Slack"
  }'
```

| Field | Required | Notes |
| --- | --- | --- |
| `url` | yes | Absolute `https` URL. Plain `http` is accepted only outside production (local n8n). |
| `events` | no | Defaults to `["message.received"]`. Any of `message.received`, `message.sent`, `message.bounced`, `message.complained`. |
| `secret` | no | 16–256 characters. Enables the `X-Mivra-Signature` header. |
| `description` | no | Free text, max 200 characters. |

Other webhook routes:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/mailboxes/:id/webhooks` | List (never returns the secret; `hasSecret` instead) |
| PATCH | `/api/v1/mailboxes/:id/webhooks/:webhookId` | Change `url`, `events`, `secret`, `description`, `enabled:false` to pause |
| DELETE | `/api/v1/mailboxes/:id/webhooks/:webhookId` | Remove |
| POST | `/api/v1/mailboxes/:id/webhooks/:webhookId/test` | Send one test event now (see below) |
| GET | `/api/v1/mailboxes/:id/webhooks/:webhookId/deliveries` | Last 20 delivery attempts |

Failure handling: after **10 consecutive failures** a webhook disables itself and
records `lastError`. Re-enable it with `PATCH {"enabled": true}` once the endpoint
is healthy. A dead webhook never blocks inbound mail.

### Test a webhook

```bash
curl -sS -X POST https://mivra.kigawa.net/api/v1/mailboxes/$MAILBOX_ID/webhooks/$WEBHOOK_ID/test \
  -H "Authorization: Bearer $MIVRA_TOKEN"
```

```json
{
  "success": true,
  "data": {
    "ok": true, "statusCode": 200, "error": null, "durationMs": 23,
    "recorded": true,
    "note": "This was a test delivery: the payload carried test: true and null links."
  }
}
```

- Sent **even when the subscription is paused**, so you can verify an endpoint
  before re-enabling it. It carries the **first event** the subscription listens
  to, so a `message.sent`-only hook is tested with the payload it will actually
  receive; the response's `event` field says which one that was.
- The request is signed exactly like a real one, so it exercises your verification too.
- `ok:false` with `statusCode: 0` means the endpoint was unreachable.
- The attempt is written to the delivery log, so the UI's 配信履歴 shows it.

The same action is available in the UI: **外部連携 → テスト送信**.

---

## 3. Payloads

### The `message.received` payload

```json
{
  "event": "message.received",
  "version": 1,
  "deliveredAt": "2026-12-06T02:03:04.000Z",
  "tenant": { "id": "0193f0c4-…" },
  "mailbox": { "id": "0193f0c4-…", "address": "support@example.com" },
  "message": {
    "id": "0193f0c4-…",
    "mailboxMessageId": "0193f0c4-…",
    "subject": "請求書のご送付",
    "from": "alice@example.com",
    "fromName": "Alice Example",
    "to": ["support@example.com"],
    "cc": [],
    "receivedAt": "2026-12-06T02:03:00.000Z",
    "sizeBytes": 4213,
    "attachmentCount": 1,
    "folder": "inbox"
  },
  "links": {
    "message": "https://mivra.kigawa.net/api/v1/messages/0193f0c4-…",
    "body": "https://mivra.kigawa.net/api/v1/messages/0193f0c4-…/body",
    "raw": "https://mivra.kigawa.net/api/v1/mailboxes/0193f0c4-…/messages/0193f0c4-…/raw"
  }
}
```

- **Metadata only.** No body and no attachments travel in the webhook, so a 20 MB
  PDF never inflates the hook. Fetch `links.body` with the same token.
- `folder` is always `inbox` here: a filter that archives or junks a message
  suppresses the webhook, exactly like it suppresses the browser push.
- `from` is `null` when the header is unparseable; `to`/`cc` are arrays.
- Delivery is at-least-once. Deduplicate on `message.id` if your workflow is not
  idempotent.
- **A test delivery adds `test: true`** and sets `message.id`, `message.mailboxMessageId`
  and `links` to `null`, because no message exists behind it. Everything else is
  identical, so a mapping built against the test keeps working for real mail —
  but branch on `test` first, or a test will trigger real actions.

`sizeBytes` is currently reported as `0`; use the message detail endpoint for the
authoritative size.

### The send payloads

`message.sent`, `message.bounced` and `message.complained` share one shape; only
`event`, `send.status` and `send.error` differ.

```json
{
  "event": "message.bounced",
  "version": 1,
  "deliveredAt": "2026-12-06T02:03:04.000Z",
  "tenant": { "id": "0193f0c4-…" },
  "mailbox": { "id": "0193f0c4-…", "address": "support@example.com" },
  "send": {
    "id": "0193f0c4-…",
    "status": "failed",
    "sesMessageId": "0100018a-…",
    "error": "Permanent failure"
  },
  "message": {
    "id": "0193f0c4-…",
    "subject": "請求書のご送付",
    "to": ["alice@example.com"],
    "queuedAt": "2026-12-06T02:02:55.000Z"
  },
  "links": { "message": "https://mivra.kigawa.net/api/v1/messages/0193f0c4-…" }
}
```

- `message.sent` fires once SES accepts the send: `send.status` is
  `accepted_by_ses` and `send.error` is `null`.
- `message.bounced` and `message.complained` fire from the SES notification:
  `send.status` is `failed` and `send.error` carries the reason.
- `message.id` is the **Sent-folder copy**, so `links.message` opens what was
  actually sent. Both are `null` when no copy is linked.
- A **test delivery** carries `test: true` with null `send.id`, `message.id` and
  `links`, exactly like `message.received`. Branch on `test` before acting.
- Metadata only, as with `message.received`: fetch any detail over the API with
  the same token.

---

## 4. Verifying the signature

When `secret` is set, every request carries:

```
X-Mivra-Event: message.received   (or message.sent / message.bounced / message.complained)
X-Mivra-Signature: sha256=<hex HMAC-SHA256 of the raw request body>
```

Verify against the **raw body**, before JSON parsing, and compare in constant
time. Example for n8n's Function node:

```js
const crypto = require('crypto');
const raw = $input.first().binary ? '' : JSON.stringify($json); // see note
const expected = 'sha256=' + crypto
  .createHmac('sha256', $env.MIVRA_WEBHOOK_SECRET)
  .update(raw)
  .digest('hex');
if ($json.headers['x-mivra-signature'] !== expected) {
  throw new Error('Invalid Mivra signature');
}
```

> The signature covers the exact bytes Mivra sent. Prefer a node that exposes the
> raw body (n8n's Webhook node "Raw Body" option, Zapier's "Raw Hook", or a tiny
> Worker). Do not re-serialize the JSON before hashing.

---

## 5. Examples

### n8n

1. **Webhook** node: POST, path `mivra`, "Raw Body" on.
2. **Function** node: verify `X-Mivra-Signature` (above).
3. **HTTP Request** node: `GET {{$json.body.links.body}}` with header
   `Authorization: Bearer {{$env.MIVRA_TOKEN}}`.
4. Branch on `{{$json.body.message.subject}}` and forward to Slack / a sheet.

### Zapier

1. **Webhooks by Zapier → Catch Hook**: copy the URL into the Mivra webhook.
2. **Code by Zapier** (JavaScript) for signature verification.
3. **Webhooks by Zapier → Custom Request** to fetch `links.body` with the bearer
   token; Zapier stores the token as a connected account or in a Code step.

### Make

1. **Custom webhook** module, then **HTTP → Make a request** to read `links.body`.
2. Add an **HMAC** check in a router filter if you need signature verification.

### Reply from the workflow

```bash
curl -sS -X POST https://mivra.kigawa.net/api/v1/messages/send \
  -H "Authorization: Bearer $MIVRA_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "mailboxId":"'$MAILBOX_ID'",
    "to":["alice@example.com"],
    "subject":"Re: 請求書のご送付",
    "text":"お送りいただきありがとうございます。"
  }'
```

Sends are capped at 100 per mailbox per rolling hour and delayed 10 seconds (the
undo window). See `docs/api/README.md` for the full endpoint list.

---

## 6. Operational notes

- **Token scope**: one tenant, effectively tenant-admin. Issue a separate token
  per workflow and revoke unused ones. Do not share tokens across customers.
- **Webhook egress**: Mivra calls your URL from Cloudflare Workers. Allow inbound
  POSTs from Cloudflare, and return `2xx` quickly (under 8 seconds; the request
  times out after 8 seconds otherwise).
- **Retries**: there is **no automatic retry**. A failed delivery is logged and
  counts toward the 10-failure disable threshold. If you need retries, accept the
  hook and enqueue inside your own tool.
- **Migration**: `015_workflow_integrations.sql` adds three tables
  (`workflow_tokens`, `workflow_subscriptions`, `workflow_deliveries`). Apply it
  with the usual `wrangler d1 migrations apply`.
- **Rate/limit**: 20 tokens per tenant, 10 webhooks per mailbox, 20 delivery rows
  returned per query (older rows remain until a cleanup sweep).

---

## 7. What this does not do

- No event for a send that failed **before** SES accepted it (missing credentials,
  quota) or was `Reject`ed afterwards: `message.sent` simply never arrives. Watch
  the delivery log for those.
- No `message.delivered` / `message.open` / `message.click`: Mivra records the SES
  telemetry but does not forward it to webhooks.
- No body/attachment payload in the webhook (fetch it over the API).
- No retries and no dead-letter queue.
- No per-event filter beyond choosing events at registration time.
