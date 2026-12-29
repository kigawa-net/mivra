# Mivra

Mivra is a modern, high-reliability, multi-domain and multi-tenant webmail platform built on Cloudflare edge infrastructure and Amazon SES.

## Overview & Architecture

- **Web & API Worker (`apps/web`)**: Serves web static assets and REST API endpoints (`/api/v1/*`), with Keycloak OIDC authentication (authorization code + PKCE). Unauthenticated browser requests are redirected to the Keycloak login page; API requests receive JSON 401s.
- **Admin Worker (`apps/admin`)**: Platform-admin operations API (user and mailbox management) with the same Keycloak OIDC flow. The web and admin Workers share `SESSION_SECRET` and the `mivra_session` cookie, so a login on either Worker authenticates requests on both. The Worker also serves the admin SPA (`apps/admin-ui`) at `/`: browser navigations (`Accept: text/html`) get the UI shell, while API clients (`Accept: application/json`) get JSON on the same paths.
- **Receiver Worker (`apps/receiver`)**: Receives incoming emails from Cloudflare Email Routing, validates recipient and mailbox quotas, saves raw MIME `.eml` to Cloudflare R2, and enqueues parsing jobs.
- **Parser Worker (`apps/parser`)**: Consumes incoming mail events from Cloudflare Queues, parses MIME headers and body parts, stores attachments in Cloudflare R2, and commits metadata to Cloudflare D1.
- **Sender Worker (`apps/sender`)**: Consumes outbound mail jobs from Cloudflare Queues and reliably delivers raw MIME messages via Amazon SES API v2.

## Monorepo Structure

```
.
├── apps/
│   ├── admin/        # Platform-admin Worker (user & mailbox management)
│   ├── admin-ui/     # React / Vite admin SPA (served by the admin Worker)
│   ├── web/          # API Worker & generated SPA assets
│   ├── web-ui/       # React / Vite mailbox SPA
│   ├── receiver/     # Email Routing receiver Worker
│   ├── parser/       # MIME parser & queue consumer Worker
│   └── sender/       # Outbound email sender Worker (Amazon SES)
├── packages/
│   ├── api/          # Shared HTTP response, pagination, and error utilities
│   ├── auth/         # Keycloak OIDC authentication & session management
│   ├── database/     # Cloudflare D1 schemas, queries, and migrations
│   ├── domain/       # Domain types, UUIDv7 generation, and domain errors
│   ├── mail/         # Email address parsing and Message-ID generation
│   ├── storage/      # Cloudflare R2 key path builders and storage helpers
│   └── ui/           # Shared UI components (placeholder)
├── migrations/       # Cloudflare D1 SQL schema migrations
└── docs/             # Architecture, API, and Operations documentation
```

## Getting Started

### Prerequisites

- Node.js (>= 22.x)
- pnpm (>= 9.x / 10.x)
- Cloudflare Wrangler CLI

### Installation

```bash
pnpm install
```

### Development & Verification

```bash
# Typecheck all packages and apps
pnpm typecheck

# Run linter
pnpm lint

# Run unit tests
pnpm test

# Build all packages and apps
pnpm build
```

### Mailbox SPA

The React frontend lives in `apps/web-ui`. It uses the existing `/api/v1/*`
endpoints and sends the session cookie with every request. Unauthenticated
requests (API 401) redirect the browser to the Keycloak login page; see the
Authentication section below.

Every response carries `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
and `X-Frame-Options: DENY`. The SPA shell also sends a **report-only** CSP
(inline styles allowed, `img-src 'self' data: https:` so the sandboxed mail iframe
keeps working); it can be enforced once the browser console shows no violations.

The message list shows the From address; the search box (`?q=`) matches the
subject and any address (From/To/Cc/Bcc) across every folder, and every matching
term is highlighted in the list. Terms are ANDed and can be narrowed with
`from:`, `to:`, `cc:`, or `subject:` plus free text (`from:billing subject:請求
四半期`); double quotes keep a phrase together. 詳細検索 adds a
JST date range and a 添付あり filter (`?after=&until=&has_attachment=1`). A ヘッダー情報 section in the reader fetches the raw header block
(`GET /api/v1/messages/:id/headers`) for delivery/authentication debugging.
Attachments are
downloaded from `GET /api/v1/messages/:id/attachments/:attachmentId`; image and
text attachments can also be previewed in place. The reader
has a 印刷 button (print stylesheet hides the app chrome and prints the text body),
a folder picker, and 返信 / 全員に返信 / 転送 buttons that open the composer prefilled (recipients,
`Re:`/`Fwd:` subject and a quoted body); replies also send `In-Reply-To` and
`References` so other clients can thread them; inbound mail keeps those headers in
`messages.in_reply_to` / `references_header`, and every message gets a
`thread_key`; the reader lists the other messages in the same conversation
(`GET /api/v1/messages/:id/thread`). HTML mail can be viewed in a sandboxed
iframe: scripts and remote resources are blocked unless the reader opts into
loading external images, and links open in a new tab (`javascript:`/`data:` URLs
are neutralized). The reader has a 元のメール button that downloads the original
RFC 5322 `.eml` from R2; the `tools/export` CLI pages through a mailbox and saves
every message as `.eml` for archiving or migration. URLs in plain-text bodies are linkified the same way. Inline images (`cid:`) are fetched with the session
cookie and embedded as `data:` URLs (up to 2 MB). The composer supports rich text (bold, italic, underline, lists, quote, links)
and stores the HTML with drafts; the server sanitizes it against an allowlist and
sends a `multipart/alternative` message with a plain-text fallback. Keyboard
shortcuts: `c` compose, `/` search, `j`/`k` next/previous message,
`Cmd/Ctrl+K` command palette, `Cmd/Ctrl+Enter` send, and `?` lists them.
The composer can save drafts (`POST/PATCH
/api/v1/mailboxes/:id/drafts`); clicking a draft in the Drafts folder reopens it
in the composer, and sending it deletes the draft. The composer autosaves about three
seconds after the last edit (manual 下書き保存 also works), and a draft keeps the
`In-Reply-To` target so a reopened reply still threads. Drafts keep their
attachments (up to 10 MB, counted toward the quota): reopening a draft restores
them in the composer, and sending uploads them with the message. In the Sent
folder the reader offers 下書きとして複製, which copies the recipients, subject,
body and attachments into a new draft ready to edit and send again; the copy
drops the threading headers so it goes out as a new message, and Bcc is not
carried over because the Sent copy never records it. Files picked in the composer
are sent as `multipart/mixed` attachments (base64, up to 10 MB in total) and the
sent copy keeps them downloadable. While the tab is visible and no editor is open
the list refreshes every minute; the tab title shows the inbox unread count and a
short toast announces new mail.

On narrow screens the layout adds a fixed bottom bar (受信 / スター / 作成 / 検索 /
予約 / フォルダ) and message rows accept touch swipes: swipe right to star, swipe
left to move to the trash, while vertical scrolling stays native. The folder,
label, and settings sidebar becomes a drawer toggled from フォルダ, so the message
list stays in view on a phone. Escape closes the drawer, the command palette, and
the compose/filter panels; app-wide keyboard shortcuts are ignored while one of
those panels is open. The app is installable as a PWA (manifest, icons, standalone
display). Its service worker caches the app shell and static assets so a reload
while offline still opens the UI; API responses are never cached because mail must
not outlive the session, so actions show the normal network error instead. Inter
and Noto Sans JP are self-hosted as variable fonts (Fontsource, unicode-range
subsets) so the typography no longer depends on the reader's OS and the UI still
renders offline. Both themes pass axe-core's WCAG 2 A/AA checks on the inbox,
reader, label/filter settings, and the mobile drawer (no violations at the time of
writing).

Labels are per mailbox (`GET/POST /api/v1/mailboxes/:id/labels`, `PATCH
.../labels/:labelId` to rename/recolor, `DELETE .../labels/:labelId`; owners and
tenant admins manage them). A message
carries any number of labels through `PUT .../messages/:messageId/labels` with
`{ labelIds }`, and the message list accepts `?label=<id>` to show one label across
folders. Filters are simple inbound rules (`GET/POST .../filters`, `PATCH
.../filters/:filterId`, `DELETE .../filters/:filterId`): a `from` / `to` /
`subject` value containing a string adds a label, moves the message to `inbox` /
`archive` / `junk`, marks it starred and/or read when it arrives. Rules can be
edited or disabled (`{ enabled: false }`) without recreating them. They are
evaluated by the parser once the MIME metadata is stored and do not apply
retroactively.

The mailbox owner can enable a vacation auto-reply (`GET/PATCH
/api/v1/mailboxes/:id/auto-reply`): the parser queues one reply per sender per 24
hours, skips automated mail (`Auto-Submitted`, `Precedence: bulk`, `List-Id`, …)
and keeps a copy in Sent.

Message actions in the list (mark read/unread, star, move to trash) — also
available as star and read/unread buttons in the reader header — call
`PATCH /api/v1/mailboxes/:id/messages/:mailboxMessageId` with `is_read`,
`is_starred` or `folder` (the reader offers a folder picker per message). Ticking the checkboxes selects messages for bulk
`PATCH /api/v1/mailboxes/:id/messages` (`{ ids, is_read }`); the selection can
also be starred/unstarred, moved to the trash, or permanently deleted from the
trash in one action. The 未読のみ
toggle adds `?unread=1` to the list. A スターのみ toggle adds `?starred=1`, and
rows with non-inline attachments show a paperclip and their count
(`attachment_count`). Unread counts per folder come from
`GET /api/v1/mailboxes/:id/counts` and are shown as badges in the sidebar;
`POST /api/v1/mailboxes/:id/read-all` marks a whole folder read. The composer
suggests recipients from the tenant's mail history
(`GET /api/v1/mailboxes/:id/contacts?q=`, merging the user's address book with
that history). The reader can add the sender to the address book with one click (the button is hidden when the address is already a contact). The address book is managed through
`GET/POST /api/v1/contacts`, `PATCH/DELETE /api/v1/contacts/:id` (personal, per user). Aliases usable
as the sender come from `GET /api/v1/mailboxes/:id/aliases`; the composer lets
you pick the From (`mailbox.address` or one of its aliases), and the composed
`From` header uses the sender's profile name when one is set. `POST
/api/v1/messages/send` accepts the same `from` (drafts also store `from`, and a
send from a draft without `from` keeps the draft's From). A raw MIME `send`
must also carry a From that belongs to the mailbox. Sends are limited to 100 per
mailbox in a rolling hour (`429` beyond that). A send may carry `scheduledAt`
(ISO date-time, at least 30 seconds and at most one year ahead): the job is
stored with `scheduled_at` and the sender Worker's per-minute cron enqueues it
when due; the Sent copy is created when the send is scheduled. A scheduled send
can be cancelled with the same `POST /api/v1/messages/send/:sendJobId/cancel`
endpoint until it is delivered. `GET /api/v1/mailboxes/:id/scheduled` lists the
upcoming sends (subject, recipients, time) and the sidebar's 送信予約 panel
cancels them. An immediate send is queued with a 10-second
delay so the receipt screen can offer 送信取消 (`POST
/api/v1/messages/send/:sendJobId/cancel`), which removes the Sent copy and the
queued job before delivery. A disabled mailbox or a suspended
tenant cannot send (403), and the receiver rejects inbound mail for them; a
mailbox at or over its quota also refuses to send (403). The sidebar turns the
usage bar red and shows a warning from 90%, and an alert when it is full. A
successful send also stores a copy in the mailbox's Sent folder (best effort; a
copy failure never fails the send) and keeps its generated `Message-ID` for
threading. `DELETE` on the same path permanently removes
a message that is already in the trash: when no other mailbox references it, the
R2 objects (raw, body text/HTML, attachments) are deleted too. `POST
/api/v1/mailboxes/:id/trash/empty` purges up to 100 trashed messages per call and
returns `{ deleted, remaining }` (the UI repeats the call until the trash is empty).
Snoozing (`PATCH /api/v1/mailboxes/:id/messages/:mailboxMessageId` with
`snoozed_until`) hides a message from its folder until that time; the virtual
`folder=snoozed` lists the upcoming snoozes, and the per-folder counts include a
`snoozed` entry. Moving a message cancels its snooze.

```bash
# Generate apps/web/public/index.html and hashed assets
pnpm -F web-ui build

# Run the Worker with the built SPA at http://localhost:8787
pnpm -F mivra-web dev

# Optional: run Vite separately for frontend development (API proxy to :8787)
pnpm -F web-ui dev

# Deploy using the existing environment configuration
pnpm -F mivra-web exec wrangler deploy --env staging
```

### Authentication (web & admin)

Both Workers share the same Keycloak OIDC flow (`packages/auth`), `SESSION_SECRET`,
and the `mivra_session` cookie, so a login on either Worker authenticates requests on both:

- `GET /auth/login` starts the authorization code + PKCE flow (state in a short-lived
  encrypted cookie; unauthenticated browser requests are redirected here, API clients
  receive JSON 401s).
- `GET /auth/callback` exchanges the code, matches the user in the database by
  `oidc_issuer` + `oidc_subject`, and sets the session cookie. Users must be
  pre-registered; the web Worker accepts any `active` user.
- `POST /auth/logout` clears the cookie and redirects to login with `prompt=login`
  to prevent silent SSO re-login.
- The session carries the user's `tenant_id` (NULL for `platform_admin`). Every
  non-platform role is confined to its tenant: messages, mailboxes and sends from
  another tenant are rejected with 403, and a session without a tenant claim is
  denied (re-login picks the claim up). A `tenant_admin` sees every mailbox of
  their tenant in `GET /api/v1/mailboxes`; other roles see their memberships.
- The admin Worker additionally requires the `platform_admin` realm role
  (`POST /users` is how users are created).

### Admin Worker

The admin Worker (`apps/admin`) is a JSON API for platform operations. All routes
require an authenticated `platform_admin` session:

- Tenants: `GET/POST /tenants`, `PATCH /tenants/:id` (`name`, `status`)
- Users: `GET/POST /users`, `PATCH/DELETE /users/:id` (filter with `?tenantId=`;
  `tenant_id` is required on create unless the role is `platform_admin`;
  `PATCH` accepts `status`, `role`, `tenant_id` and `name`)
- Domains: `GET/POST /domains?tenantId=`, `PATCH /domains/:id`, `DELETE /domains/:id`
  (`POST` generates a `verification_token` when omitted; `PATCH` accepts `status`,
  `verification_token`, `dkim_verified`, `dmarc_verified`; `DELETE` returns 409 while
  the domain still has mailboxes)
- Mailboxes: `GET/POST /mailboxes?tenantId=`, `PATCH /mailboxes/:id` (`status`, `quota_bytes`),
  `DELETE /mailboxes/:id` (409 while it has messages or aliases),
  `GET/POST /mailboxes/:id/members`, `DELETE /mailboxes/:id/members/:userId`
  (`POST /mailboxes` requires `tenant_id` + `address` and the address domain must
  be registered to that tenant; `quota_bytes` defaults to 10 GiB)
- Aliases: `GET/POST /aliases?tenantId=`, `DELETE /aliases/:id`
  (`POST /aliases` requires `tenant_id`, `source_address` and `mailbox_id`; the
  source domain must be registered to the tenant and the address must not already
  be a mailbox)
- Audit log: `GET /audit` — durable record of admin mutations (actor, action,
  target, time). Filters: `?action=` (prefix), `?actor=` (substring of the email),
  `?targetId=` (exact). Written automatically; an audit failure never fails the request.
  A daily cron (`scheduled()`) prunes rows older than `AUDIT_RETENTION_DAYS` (default 180).
- Dashboard: `GET /stats` — platform-wide counts (tenants, users, suspended users,
  domains, mailboxes, messages) for the admin dashboard.
- Maintenance: `POST /maintenance/r2-sweep` — deletes R2 objects under `tenants/`
  whose message / send-job row no longer exists (bounded; objects newer than 24 h
  are never touched). The same sweep runs daily after the audit prune
  (`R2_SWEEP_MIN_AGE_HOURS`, `R2_SWEEP_MAX_OBJECTS` override the defaults).
- Maintenance: `POST /maintenance/trash-purge` — deletes trash placements older
  than `TRASH_RETENTION_DAYS` (default 30; 0 disables) and frees messages/R2 objects
  no other mailbox references. Runs daily with the same cron.

The admin SPA has a メンテナンス page that runs both maintenance endpoints manually
(with a confirmation dialog) and shows the result counts. Manual runs are recorded
in the audit log as `maintenance.r2_sweep` / `maintenance.trash_purge` with the
platform admin as the actor.

List endpoints use cursor pagination (`?limit=&before_cursor=`) and return
`{ items, nextCursor, hasMore }`. `GET /health` is unauthenticated and probes D1 (`database: ok|error`,
status 503 when the probe fails).

```bash
# Run the admin Worker locally
pnpm -F mivra-admin dev

# Deploy
pnpm -F mivra-admin exec wrangler deploy --env production
```

Wrangler builds the SPA automatically before dev/deploy, including direct CLI
invocations from `apps/web`. Generated `apps/web/public` files are ignored by Git.
The Worker serves the shell at `/` and `/mailboxes/*`, static files at `/assets/*`,
and preserves JSON responses for `/health` and `/api/*` (including API 404s).
The UI supports mailbox/folder browsing, older messages, plain-text message bodies,
attachment metadata, and sending email through the existing queue API. Attachment
downloads use `GET /api/v1/messages/:id/attachments/:attachmentId`. A send
confirmation means the job was queued, not that delivery has completed.

## Documentation

- [API specification](./docs/api/README.md)
- [Workflow integrations (n8n / Zapier / Make)](./docs/api/workflows.md)
- [Operations & runbook](./docs/operations/README.md)
- [Backup & restore](./docs/operations/backup-restore.md)
- [Backup CLI](./tools/backup/README.md)
- [Mailbox export CLI](./tools/export/README.md)

### Archived (not offered)

Commercial hosting is **not offered**. The business and legal documents below are
kept as a record of the evaluation and are not current terms of service:

- [Business plan (HTML)](./docs/business/plan.html) / [PDF](./docs/business/plan.pdf)
- [Hosting one-pager](./docs/business/hosting-onepager.md)
- [Low-effort hosting plan](./docs/business/low-effort-plan.md)
- [Legal drafts: terms of service, privacy policy, SLA](./docs/legal/README.md)
- [Modern positioning & roadmap](./docs/business/modern-positioning.md)

## License

Mivra is free software licensed under the **GNU Affero General Public License v3.0
or later** (AGPL-3.0-or-later). See [LICENSE](./LICENSE) for the full text.

Copyright (C) 2026 kigawa-net

Because Mivra is offered as a network service, section 13 of the AGPL applies:
if you run a modified version for remote users, you must offer them the
Corresponding Source of your version. Running an unmodified copy requires no
additional action.
