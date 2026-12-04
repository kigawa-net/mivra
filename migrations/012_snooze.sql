-- Snooze: hide a message from its folder until the timestamp passes.
-- The message keeps its folder; list queries exclude future snoozes and the
-- virtual "snoozed" folder shows them.
ALTER TABLE mailbox_messages ADD COLUMN snoozed_until TEXT;

CREATE INDEX IF NOT EXISTS idx_mailbox_messages_snooze
    ON mailbox_messages (mailbox_id, snoozed_until);
