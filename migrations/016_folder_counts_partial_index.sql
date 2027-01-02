-- Partial cover index for unread/snoozed folder counts (FOLDER_COUNTS_SQL).
-- The UI polls counts every minute; a mailbox with thousands of read messages
-- scanned every row per poll. The query only selects unread or snoozed rows,
-- so index just those.
CREATE INDEX IF NOT EXISTS idx_mailbox_messages_counts
    ON mailbox_messages (mailbox_id, folder, is_read, snoozed_until, deleted_at)
    WHERE deleted_at IS NULL AND (is_read = 0 OR snoozed_until IS NOT NULL);
