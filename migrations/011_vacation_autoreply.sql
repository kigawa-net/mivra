-- Per-mailbox vacation auto-reply settings and a per-sender throttle.
CREATE TABLE IF NOT EXISTS mailbox_auto_replies (
    mailbox_id TEXT PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 0,
    subject TEXT,
    body TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auto_reply_log (
    mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL,
    last_sent_at TEXT NOT NULL,
    PRIMARY KEY (mailbox_id, recipient)
);
