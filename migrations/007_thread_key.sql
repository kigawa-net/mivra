-- Root key used to group a conversation. Set when a message is inserted:
-- the root of the References chain when known, otherwise the message's own Message-ID.
ALTER TABLE messages ADD COLUMN thread_key TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages (tenant_id, thread_key);
