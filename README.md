# Mivra

Mivra is a modern, high-reliability, multi-domain and multi-tenant webmail platform built on Cloudflare edge infrastructure and Amazon SES.

## Overview & Architecture

- **Web & API Worker (`apps/web`)**: Serves web static assets and REST API endpoints (`/api/v1/*`), with Keycloak OIDC authentication.
- **Receiver Worker (`apps/receiver`)**: Receives incoming emails from Cloudflare Email Routing, validates recipient and mailbox quotas, saves raw MIME `.eml` to Cloudflare R2, and enqueues parsing jobs.
- **Parser Worker (`apps/parser`)**: Consumes incoming mail events from Cloudflare Queues, parses MIME headers and body parts, stores attachments in Cloudflare R2, and commits metadata to Cloudflare D1.
- **Sender Worker (`apps/sender`)**: Consumes outbound mail jobs from Cloudflare Queues and reliably delivers raw MIME messages via Amazon SES API v2.

## Monorepo Structure

```
.
├── apps/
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
endpoints and sends the session cookie with every request. An existing authenticated
session is required; this integration does not add a login or callback endpoint.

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

Wrangler builds the SPA automatically before dev/deploy, including direct CLI
invocations from `apps/web`. Generated `apps/web/public` files are ignored by Git.
The Worker serves the shell at `/` and `/mailboxes/*`, static files at `/assets/*`,
and preserves JSON responses for `/health` and `/api/*` (including API 404s).
The UI supports mailbox/folder browsing, older messages, plain-text message bodies,
attachment metadata, and sending email through the existing queue API. Attachments
cannot be downloaded through the current API. A send confirmation means the job
was queued, not that delivery has completed.
