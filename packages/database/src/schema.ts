/**
 * D1 Database schema row types for all 12 tables in Mivra.
 * Column names follow snake_case convention matching SQLite / D1 columns.
 */

export interface TenantRow {
  id: string; // UUIDv7
  name: string;
  status: 'active' | 'suspended' | 'deleted';
  created_at: string;
  updated_at: string;
}

export interface UserRow {
  id: string; // UUIDv7
  tenant_id: string | null; // NULL for platform-wide users (platform_admin)
  oidc_issuer: string;
  oidc_subject: string;
  email: string;
  name: string | null;
  role: 'platform_admin' | 'tenant_admin' | 'mailbox_owner' | 'mailbox_member' | 'viewer';
  status: 'active' | 'suspended' | 'deleted';
  /** Appended by the composer; null when the user has no signature. */
  signature?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DomainRow {
  id: string; // UUIDv7
  tenant_id: string;
  domain: string;
  status: 'pending' | 'verified' | 'failed' | 'disabled';
  verification_token: string | null;
  dkim_verified: number; // 0 or 1
  dmarc_verified: number; // 0 or 1
  created_at: string;
  updated_at: string;
}

export interface MailboxRow {
  id: string; // UUIDv7
  tenant_id: string;
  domain_id: string;
  address: string;
  quota_bytes: number;
  used_bytes: number;
  status: 'active' | 'disabled';
  created_at: string;
  updated_at: string;
}

export interface MailboxMemberRow {
  id: string; // UUIDv7
  mailbox_id: string;
  user_id: string;
  role: 'owner' | 'member' | 'viewer';
  created_at: string;
}

/** Membership joined with the mailbox it points at (admin user detail). */
export interface UserMailboxRow extends MailboxMemberRow {
  address: string;
  mailbox_status: 'active' | 'disabled';
  tenant_id: string;
}

export interface AliasRow {
  id: string; // UUIDv7
  tenant_id: string;
  source_address: string;
  mailbox_id: string;
  created_at: string;
}

/** One platform-admin mutation. Written by the admin Worker after a successful change. */
export interface AuditLogRow {
  id: string; // UUIDv7
  actor_user_id: string;
  actor_email: string;
  action: string;
  target_id: string | null;
  created_at: string;
}

export interface MessageRow {
  id: string; // UUIDv7
  tenant_id: string;
  r2_raw_key: string;
  message_id_header: string | null;
  /** Message-ID this message replies to (threading). */
  in_reply_to?: string | null;
  /** Space-separated References header (threading). */
  references_header?: string | null;
  /** Root Message-ID of the conversation (own Message-ID when it starts one). */
  thread_key?: string | null;
  subject: string | null;
  size_bytes: number;
  parse_status: 'receiving' | 'stored' | 'parsing' | 'ready' | 'parse_failed';
  created_at: string;
}

export interface MailboxMessageRow {
  id: string; // UUIDv7
  mailbox_id: string;
  message_id: string;
  folder: 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive';
  is_read: number; // 0 or 1
  is_starred: number; // 0 or 1
  deleted_at: string | null;
  created_at: string;
  /** When the message last moved into the trash (NULL outside the trash / legacy rows). */
  trashed_at?: string | null;
  /** Future timestamp while the message is snoozed (hidden from its folder). */
  snoozed_until?: string | null;
}

export interface MessageAddressRow {
  id: string; // UUIDv7
  message_id: string;
  type: 'from' | 'to' | 'cc' | 'bcc' | 'reply_to';
  address: string;
  display_name: string | null;
}

export interface AttachmentRow {
  id: string; // UUIDv7
  message_id: string;
  r2_key: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  content_id: string | null;
  is_inline: number; // 0 or 1
  created_at: string;
}

export interface SendJobRow {
  id: string; // UUIDv7
  tenant_id: string;
  mailbox_id: string;
  client_request_id: string | null;
  status: 'draft' | 'queued' | 'sending' | 'accepted_by_ses' | 'retry_wait' | 'failed' | 'unknown';
  ses_message_id: string | null;
  retry_count: number;
  error_message: string | null;
  /** Message row of the Sent-folder copy (used to undo a queued send). */
  sent_message_id?: string | null;
  /** When a scheduled job should be delivered (NULL for normal sends). */
  scheduled_at?: string | null;
  /** Set by the sender cron once the job has been placed on the queue. */
  enqueued_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface MailboxAutoReplyRow {
  mailbox_id: string;
  enabled: number;
  subject: string | null;
  body: string;
  updated_at: string;
}

export interface DeliveryEventRow {
  id: string; // UUIDv7
  send_job_id: string;
  type: 'delivered' | 'bounced' | 'complained' | 'reject' | 'open' | 'click';
  payload_json: string | null;
  occurred_at: string;
  created_at: string;
}

export interface ImportRecordRow {
  id: string; // UUIDv7
  tenant_id: string;
  mailbox_id: string;
  dedup_key: string;
  message_id: string; // messages.id
  folder: MailboxMessageRow['folder'];
  imported_at: string;
}

/** One browser/device Web Push endpoint owned by a user. */
export interface PushSubscriptionRow {
  id: string; // UUIDv7
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export interface ContactRow {
  id: string; // UUIDv7
  owner_user_id: string;
  email: string;
  name: string | null;
  created_at: string;
  updated_at: string;
}

/** A per-mailbox label (Gmail-like tag). */
export interface LabelRow {
  id: string; // UUIDv7
  tenant_id: string;
  mailbox_id: string;
  name: string;
  color: string;
  created_at: string;
}

/**
 * A tenant-scoped API token used by workflow tools (n8n / Zapier / Make).
 * Only the SHA-256 hash is stored; `prefix` is the readable head of the token.
 */
export interface WorkflowTokenRow {
  id: string; // UUIDv7
  tenant_id: string;
  name: string;
  prefix: string;
  token_hash: string;
  created_by: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/** A webhook that receives one POST when mail arrives in a mailbox. */
export interface WorkflowSubscriptionRow {
  id: string; // UUIDv7
  tenant_id: string;
  mailbox_id: string;
  url: string;
  secret: string | null;
  events: string;
  enabled: number; // 0 or 1
  description: string | null;
  failure_count: number;
  last_delivery_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

/** One webhook delivery attempt, retained for debugging. */
export interface WorkflowDeliveryRow {
  id: string; // UUIDv7
  subscription_id: string;
  tenant_id: string;
  event: string;
  status_code: number;
  attempt: number;
  error: string | null;
  duration_ms: number | null;
  created_at: string;
}

/** A simple inbound rule: one "contains" condition plus optional actions. */
export interface MailFilterRow {
  id: string; // UUIDv7
  tenant_id: string;
  mailbox_id: string;
  field: 'from' | 'to' | 'subject';
  value: string;
  label_id: string | null;
  move_to: 'inbox' | 'archive' | 'junk' | null;
  is_starred: number;
  is_read: number;
  enabled: number;
  created_at: string;
}
