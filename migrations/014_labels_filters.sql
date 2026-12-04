-- Labels and simple inbound filters (Phase 3)
-- Labels are per mailbox. A message placement (mailbox_messages row) can carry
-- any number of labels, and a filter adds them automatically when mail arrives.

CREATE TABLE IF NOT EXISTS labels (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#4f7cff',
    created_at TEXT NOT NULL,
    UNIQUE (mailbox_id, name)
);

CREATE INDEX IF NOT EXISTS idx_labels_mailbox ON labels (mailbox_id);

CREATE TABLE IF NOT EXISTS mailbox_message_labels (
    mailbox_message_id TEXT NOT NULL REFERENCES mailbox_messages(id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (mailbox_message_id, label_id)
);

CREATE INDEX IF NOT EXISTS idx_mml_label ON mailbox_message_labels (label_id);

-- field/operator are intentionally small: simple "contains" rules only.
CREATE TABLE IF NOT EXISTS mail_filters (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    field TEXT NOT NULL CHECK (field IN ('from', 'to', 'subject')),
    value TEXT NOT NULL,
    label_id TEXT REFERENCES labels(id) ON DELETE SET NULL,
    move_to TEXT CHECK (move_to IN ('inbox', 'archive', 'junk')),
    is_starred INTEGER NOT NULL DEFAULT 0,
    is_read INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mail_filters_mailbox ON mail_filters (mailbox_id, enabled);
