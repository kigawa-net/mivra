-- Track when a message entered the trash so retention can use the move time
-- rather than the original arrival time. Existing (NULL) rows are never purged
-- automatically; they are stamped the next time they are moved to the trash.
ALTER TABLE mailbox_messages ADD COLUMN trashed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_mailbox_messages_trash ON mailbox_messages (folder, trashed_at);
