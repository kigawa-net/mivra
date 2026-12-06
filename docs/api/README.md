# Mivra API Specification (`/api/v1`)

All endpoints return JSON responses and require session authentication unless otherwise noted.
Mutating endpoints also enforce the tenant boundary: `platform_admin` can act across
tenants, every other role is confined to the tenant in its session.

## Response Standards

- **Success Response**: `{ "success": true, "data": ... }`
- **Error Response**: `{ "success": false, "error": { "code": "...", "message": "...", "details": { ... } } }`
- **Cursor Pagination**: `{ "items": [...], "nextCursor": "...", "hasMore": true/false }`
- **Security headers**: every response carries `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`.

## System & Authentication

- `GET /health`, `GET /api/v1/health` — Service health, environment and a D1 probe
  (`database: ok|error`, HTTP 503 when the probe fails).
- `GET /api/v1/me` — Profile: `id`, `email`, `name`, `role`, `tenantId`, `status`, `signature`.
- `PATCH /api/v1/me` — `{ signature: string | null }` (max 2000 chars; `null` clears it).
- `GET /auth/login`, `GET /auth/callback` — Keycloak OIDC login flow (browser).
- `POST /api/v1/auth/logout` — Clears the session cookie.

## Mailboxes

- `GET /api/v1/mailboxes` — Mailboxes the user can read. A `tenant_admin` gets every
  mailbox of their tenant (`member_role: null` when not a member); others get their
  memberships.
- `GET /api/v1/mailboxes/:id/messages?folder=inbox&limit=50&before=...` — Message list.
  - `q=` searches every folder (subject, or any of From/To/Cc/Bcc address and
    display name). Terms are ANDed; `from:`, `to:`, `cc:`, and `subject:` narrow
    a term to one field, and double quotes keep a phrase together. At most 8
    terms of 100 characters each are used.
  - `unread=1` returns only unread messages; `starred=1` only starred ones.
  - `has_attachment=1` returns only messages with non-inline attachments.
  - `after=` / `until=` bound the placement time (ISO date-time; `after`
    inclusive, `until` exclusive). The SPA sends JST day boundaries.
  - Each item carries `attachment_count` (non-inline attachments).
- `PATCH /api/v1/mailboxes/:id/messages` — Bulk read state:
  `{ ids: string[1..100], is_read: boolean }` → `{ updated }`.
- `GET /api/v1/mailboxes/:id/counts` — Unread count per folder: `{ inbox: 3, junk: 1 }`.
- `POST /api/v1/mailboxes/:id/read-all` — `{ folder }` marks the folder read.
- `GET /api/v1/mailboxes/:id/aliases` — Aliases that deliver to this mailbox
  (usable as `from` when sending).
- `GET /api/v1/mailboxes/:id/contacts?q=` — Recipient suggestions (the user's address
  book merged with the tenant's mail history, at most 20).

## Labels & filters

- `GET /api/v1/mailboxes/:id/labels` — `{ items: [{ id, name, color, message_count }] }`.
- `POST /api/v1/mailboxes/:id/labels` — `{ name, color? }` (owner/tenant admin).
- `PATCH /api/v1/mailboxes/:id/labels/:labelId` — `{ name?, color? }` rename or
  recolor (duplicate names are rejected).
- `DELETE /api/v1/mailboxes/:id/labels/:labelId` — deletes the label and its links.
- `PUT /api/v1/mailboxes/:id/messages/:mailboxMessageId/labels` — `{ labelIds }`
  replaces the label set on one message.
- `GET /api/v1/mailboxes/:id/filters` — inbound rules (owner/tenant admin).
- `POST /api/v1/mailboxes/:id/filters` — `{ field: from|to|subject, value,
  labelId?, moveTo?: inbox|archive|junk, isStarred?, isRead? }`; at least one action.
- `PATCH /api/v1/mailboxes/:id/filters/:filterId` — partial update of the same
  fields plus `enabled: false` to pause a rule without deleting it.
- `DELETE /api/v1/mailboxes/:id/filters/:filterId` — removes the rule.

Filters run in the parser after the MIME metadata is stored. A rule that moves mail
to `archive` or `junk` also suppresses the new-mail push notification. Existing
messages are not re-evaluated.

## Messages

- `GET /api/v1/messages/:id` — Summary, addresses (From/To/Cc/Bcc), attachment metadata.
- `GET /api/v1/messages/:id/body?format=html|text` — Extracted body.
- `GET /api/v1/messages/:id/headers` — The raw header block before the first
  blank line (max 32 KB), for diagnostics.
- `GET /api/v1/messages/:id/thread` — Other messages in the same conversation
  (oldest first, at most 50).
- `GET /api/v1/messages/:id/attachments/:attachmentId` — Downloads the attachment from
  R2 (`Content-Disposition: attachment`). `?inline=1` switches the disposition to
  `inline` so the reader can preview images in an `<img>`.
- `PATCH /api/v1/mailboxes/:id/messages/:mailboxMessageId` — Per-message update:
  `is_read`, `is_starred` (boolean or 0/1) and/or `folder`
  (`inbox|sent|drafts|trash|junk|archive`).
- `GET /api/v1/mailboxes/:id/messages/:mailboxMessageId/raw` — Downloads the original
  RFC 5322 message (`message/rfc822`, `.eml`) from R2. Used by the reader's
  元のメール button and the bulk export CLI (`tools/export`).
- `DELETE /api/v1/mailboxes/:id/messages/:mailboxMessageId` — Permanently deletes a
  message that is **already in the trash** (otherwise 400). When no other mailbox
  references the message, its R2 objects are removed too.
- `POST /api/v1/mailboxes/:id/trash/empty` — Deletes up to 100 trashed messages and
  returns `{ deleted, remaining }` (repeat until `remaining` is 0).
- `POST /api/v1/messages/send` — Queues an outbound mail for SES (202 Accepted).
  - Body: `{ mailboxId, from?, to[], cc[]?, bcc[]?, subject, text, clientRequestId?,
    attachments?, draftMailboxMessageId?, inReplyTo? }`.
  - `from` must be the mailbox address or one of its aliases. The `From` header
    carries the authenticated user's display name when set (`"Name" <addr>`).
  - `attachments`: `[{ filename, contentType, data(base64) }]` (max 20, 10 MB total);
    sent as `multipart/mixed`.
  - `inReplyTo` adds `In-Reply-To` / `References` (threading).
  - A successful send stores a copy in the mailbox's Sent folder (best effort) and
    deletes the draft referenced by `draftMailboxMessageId`.
  - Rate limit: 100 sends per mailbox in a rolling hour (`429` beyond that).
  - Disabled mailboxes and suspended tenants cannot send (403).
  - The job is delayed by 10 seconds; the response includes `undoSeconds`.
- `POST /api/v1/messages/send/:sendJobId/cancel` — Cancels a job that is still
  `queued`, removes its Sent-folder copy and outbound R2 object. Returns 400 once
  delivery has started and 403 for another tenant.

## Vacation auto-reply

- `GET /api/v1/mailboxes/:id/auto-reply` — `{ enabled, subject, body }` (any reader).
- `PATCH /api/v1/mailboxes/:id/auto-reply` — `{ enabled, subject?, body }`
  (mailbox owner, tenant admin or platform admin). Enabling requires a non-empty
  body; subject is at most 200 chars, body 5000.
- The parser replies at most once per sender per 24 hours, skips automated
  messages, and stores a copy of the reply in Sent.

## Drafts

- `POST /api/v1/mailboxes/:id/drafts` — Create:
  `{ from?, to[]?, cc[]?, bcc[]?, subject?, text?, attachments?, inReplyTo? }`.
- `PATCH /api/v1/mailboxes/:id/drafts/:mailboxMessageId` — Replace the draft's fields
  (including attachments; omitting `attachments` / sending `[]` removes them).
- `inReplyTo` (`<id@example.com>`) is stored on the draft message and restored when
  it is reopened, so sending a reopened reply keeps the threading headers.
- `attachments` uses the same `[{ filename, contentType, data(base64) }]` shape and
  limits as send (max 20, 10 MB total). They are stored in R2, counted toward the
  mailbox quota, returned by `GET /api/v1/messages/:id`, and reloaded into the
  composer when the draft is reopened. Sending the draft uploads them as the real
  attachments and deletes the draft copies.

## Address book

- `GET /api/v1/contacts?q=` — The current user's contacts (max 100, optional filter).
- `POST /api/v1/contacts` — `{ email, name? }` (valid email, duplicate → 400).
- `PATCH /api/v1/contacts/:id` — `{ email?, name? }` (unknown/foreign → 404,
  duplicate email → 400).
- `DELETE /api/v1/contacts/:id` — Removes one of the current user's contacts.

## Workflow integrations (n8n / Zapier / Make)

API tokens and webhooks let a workflow tool react to incoming mail and call the
REST API. See **[workflows.md](./workflows.md)** for the full guide. Summary:

- `GET /api/v1/workflow/tokens` — List tokens (never returns the token or hash).
- `POST /api/v1/workflow/tokens` — `{ name, expiresAt? }`. The plaintext token is
  returned **once**; only its SHA-256 hash is stored. Tenant admin only.
- `DELETE /api/v1/workflow/tokens/:tokenId` — Revoke.
- `- Any endpoint accepts `Authorization: Bearer mvw_…` in place of the session
  cookie. The token acts as its creator (same role and mailbox memberships).
- `GET /api/v1/mailboxes/:id/webhooks` — List webhooks (`hasSecret`, never the secret).
- `POST /api/v1/mailboxes/:id/webhooks` — `{ url, events?, secret?, description? }`.
  `https` required in production; `http` is allowed for local testing.
- `PATCH /api/v1/mailboxes/:id/webhooks/:webhookId` — Update; `enabled:false` pauses.
- `DELETE /api/v1/mailboxes/:id/webhooks/:webhookId` — Remove.
- `POST /api/v1/mailboxes/:id/webhooks/:webhookId/test` — Send one test event now
  (signed like a real one; works while paused). The payload carries `test: true`.
- `GET /api/v1/mailboxes/:id/webhooks/:webhookId/deliveries` — Last 20 attempts.

Webhooks receive a metadata-only POST (`message.received`, `message.sent`,
`message.bounced`, `message.complained`; no body/attachments)
with an optional `X-Mivra-Signature: sha256=<hex>`. A filter that archives or
junks a message suppresses the webhook. After 10 consecutive failures the
webhook disables itself; it never blocks inbound mail.

## Web Push

- `GET /api/v1/push/vapid-public-key` — VAPID public key (unauthenticated by design).
- `POST /api/v1/push/subscriptions` — `{ endpoint, keys: { p256dh, auth } }`.
- `DELETE /api/v1/push/subscriptions` — `{ endpoint }`.
- `GET /api/v1/push/latest` — Newest inbox message across accessible mailboxes
  (used by the service worker when a push wakes it up).
