# SES Events Worker

`POST /api/v1/ses/events` accepts SES Configuration Set events directly, in an SNS
`Notification.Message` JSON string, or in a `{ version, event }` wrapper.
`GET /health` and `GET /api/v1/health` provide health checks.

The worker matches `mail.messageId` to `send_jobs.ses_message_id`. It records
Delivery, Bounce, Complaint, Reject, Open and Click in `delivery_events`, preserving
the original SES payload and event timestamp (mail timestamp for Reject).
Delivery sets `accepted_by_ses` unless the job has failed. Bounce, Complaint and
Reject set `failed`; Open and Click only record an event. The insert and update
commit together using a D1 batch. Existing domain and database types are unchanged.

Unknown event types return 200 with `ignored`. Malformed events return 400;
unmatched message IDs return 503 to allow SNS retries if the sender has not yet
saved the SES message ID. Database failures return 500. SNS retries may produce
duplicate delivery event records; deduplication is not implemented.

Confirm the SNS HTTP subscription separately before sending notifications.
Subscription confirmation and signature/topic ARN verification are not implemented.
Configure authentication or SNS signature/topic verification before production use.
The configured D1 ID is a local placeholder; replace it for deployment.

Run `pnpm typecheck` and `pnpm test` from the workspace root.
