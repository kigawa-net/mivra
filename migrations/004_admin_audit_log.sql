-- Durable audit trail for platform-admin mutations (POST/PATCH/DELETE on the admin API).
-- The Worker also logs JSON to Workers observability, but that is short-lived; this keeps
-- who changed what for later review.

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT NOT NULL,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_id TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_log (created_at DESC);
