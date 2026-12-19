-- Scheduled send: a queued job with a future scheduled_at is picked up by the
-- sender worker's cron and only then enqueued to the send queue.
ALTER TABLE send_jobs ADD COLUMN scheduled_at TEXT;
ALTER TABLE send_jobs ADD COLUMN enqueued_at TEXT;

CREATE INDEX IF NOT EXISTS idx_send_jobs_scheduled
    ON send_jobs (status, scheduled_at);
