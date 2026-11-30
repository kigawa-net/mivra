-- Idempotency ledger for externally imported messages (e.g. IMAP import from Sakura).
-- dedup_key is supplied by the importer (imap:<uidValidity>:<uid>); message_id is messages.id.
CREATE TABLE IF NOT EXISTS import_records (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    mailbox_id TEXT NOT NULL,
    dedup_key TEXT NOT NULL,
    message_id TEXT NOT NULL,
    folder TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    UNIQUE (tenant_id, dedup_key)
);

CREATE INDEX IF NOT EXISTS idx_messages_tenant_message_id_header ON messages (tenant_id, message_id_header);
