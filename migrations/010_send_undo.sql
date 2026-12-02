-- Link the Sent-folder copy to its send job so an undo can remove it again.
ALTER TABLE send_jobs ADD COLUMN sent_message_id TEXT;
