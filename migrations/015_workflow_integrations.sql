-- Outbound workflow integrations (n8n / Zapier / Make and any generic webhook)
--
-- A tenant_admin issues an API token scoped to one tenant. Workflow tools send it as
-- `Authorization: Bearer <token>` and never see the plaintext again: only a SHA-256
-- hash is stored, so a D1 dump cannot be replayed.
--
-- Each subscription is a webhook that receives a POST when a message arrives in a
-- mailbox. The payload carries metadata only (no body) so the receiver fetches the
-- body through the REST API with the same token.

CREATE TABLE IF NOT EXISTS workflow_tokens (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    -- First 12 characters of the token, so an admin can tell tokens apart.
    prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_used_at TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_tokens_tenant ON workflow_tokens (tenant_id);
CREATE INDEX IF NOT EXISTS idx_workflow_tokens_hash ON workflow_tokens (token_hash);

CREATE TABLE IF NOT EXISTS workflow_subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    -- Only https in production; http is allowed for local testing.
    url TEXT NOT NULL,
    /* Optional HMAC-SHA256 signing secret. When set, the request carries
       `X-Mivra-Signature: sha256=<hex>`. */
    secret TEXT,
    /* JSON array of event names. Currently only 'message.received'. */
    events TEXT NOT NULL DEFAULT '["message.received"]',
    enabled INTEGER NOT NULL DEFAULT 1,
    description TEXT,
    -- Consecutive delivery failures; the subscription is disabled after 10.
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_delivery_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_subs_mailbox
    ON workflow_subscriptions (mailbox_id, enabled);

-- Delivery log, capped by a sweep. Keeps the last attempts for debugging a webhook.
CREATE TABLE IF NOT EXISTS workflow_deliveries (
    id TEXT PRIMARY KEY,
    subscription_id TEXT NOT NULL REFERENCES workflow_subscriptions(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL,
    event TEXT NOT NULL,
    -- 2xx, 3xx, 4xx, 5xx, or 0 for a network error.
    status_code INTEGER NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_deliveries_sub
    ON workflow_deliveries (subscription_id, created_at DESC);
