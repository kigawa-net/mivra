import type {
  TenantRow,
  UserRow,
  DomainRow,
  MailboxRow,
  ImportRecordRow,
  MailboxMemberRow,
  UserMailboxRow,
  AliasRow,
  AuditLogRow,
  ContactRow,
  MessageRow,
  MailboxMessageRow,
  MessageAddressRow,
  AttachmentRow,
  SendJobRow,
  DeliveryEventRow,
  PushSubscriptionRow,
  MailboxAutoReplyRow,
  LabelRow,
  MailFilterRow,
  WorkflowTokenRow,
  WorkflowSubscriptionRow,
  WorkflowDeliveryRow,
} from './schema.js';

/**
 * Type-safe query helper functions for Cloudflare D1 Database operations.
 */

/** Escapes LIKE wildcards so a search for `%` or `_` is matched literally. */
function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

export interface QueryResult<T> {
  results: T[];
  success: boolean;
  error?: string;
}

/**
 * Type definition for the queries object.
 */
export type Queries = {
  ping: (db: D1Database) => Promise<void>;
  findTenantById: (db: D1Database, id: string) => Promise<TenantRow | null>;
  insertTenant: (db: D1Database, tenant: TenantRow) => Promise<void>;
  findUserByOidc: (db: D1Database, oidcIssuer: string, oidcSubject: string) => Promise<UserRow | null>;
  findUserById: (db: D1Database, id: string) => Promise<UserRow | null>;
  /** Fallback lookup for users provisioned before their Keycloak subject was known. */
  findUserByEmail: (db: D1Database, email: string) => Promise<UserRow | null>;
  updateUserOidc: (db: D1Database, userId: string, oidcIssuer: string, oidcSubject: string) => Promise<void>;
  insertUser: (db: D1Database, user: UserRow) => Promise<void>;
  findDomainByName: (db: D1Database, domain: string) => Promise<DomainRow | null>;
  findDomainById: (db: D1Database, id: string) => Promise<DomainRow | null>;
  countMailboxesForDomain: (db: D1Database, domainId: string) => Promise<number>;
  deleteDomain: (db: D1Database, id: string) => Promise<void>;
  findMailboxByAddress: (db: D1Database, address: string) => Promise<MailboxRow | null>;
  findMailboxById: (db: D1Database, id: string) => Promise<MailboxRow | null>;
  getMailboxAutoReply: (db: D1Database, mailboxId: string) => Promise<MailboxAutoReplyRow | null>;
  upsertMailboxAutoReply: (db: D1Database, row: MailboxAutoReplyRow) => Promise<void>;
  hasRecentAutoReply: (db: D1Database, mailboxId: string, recipient: string, since: string) => Promise<boolean>;
  recordAutoReply: (db: D1Database, mailboxId: string, recipient: string, sentAt: string) => Promise<void>;
  getMailboxesForUser: (db: D1Database, userId: string) => Promise<(MailboxRow & { member_role: MailboxMemberRow['role'] })[]>;
  getMailboxesForTenantUser: (
    db: D1Database,
    tenantId: string,
    userId: string
  ) => Promise<(MailboxRow & { member_role: MailboxMemberRow['role'] | null })[]>;
  verifyUserMailboxAccess: (db: D1Database, userId: string, mailboxId: string) => Promise<MailboxMemberRow['role'] | null>;
  insertMailbox: (db: D1Database, mailbox: MailboxRow) => Promise<void>;
  deleteMailbox: (db: D1Database, id: string) => Promise<void>;
  countMailboxMessagesByMailbox: (db: D1Database, mailboxId: string) => Promise<number>;
  countAliasesForMailbox: (db: D1Database, mailboxId: string) => Promise<number>;
  listMailboxMembers: (db: D1Database, mailboxId: string) => Promise<(MailboxMemberRow & { email: string; name: string | null })[]>;
  listUserMailboxes: (db: D1Database, userId: string) => Promise<UserMailboxRow[]>;
  findMailboxMember: (db: D1Database, mailboxId: string, userId: string) => Promise<MailboxMemberRow | null>;
  insertMailboxMember: (db: D1Database, member: MailboxMemberRow) => Promise<void>;
  deleteMailboxMember: (db: D1Database, mailboxId: string, userId: string) => Promise<void>;
  listAliases: (
    db: D1Database,
    tenantId: string,
    limit?: number,
    beforeCreatedAt?: string,
    search?: string
  ) => Promise<(AliasRow & { mailbox_address: string })[]>;
  listAliasesForMailbox: (db: D1Database, mailboxId: string) => Promise<AliasRow[]>;
  insertAlias: (db: D1Database, alias: AliasRow) => Promise<void>;
  deleteAlias: (db: D1Database, id: string) => Promise<void>;

  getAdminStats: (db: D1Database) => Promise<{
    tenants: number;
    users: number;
    domains: number;
    mailboxes: number;
    messages: number;
    suspendedUsers: number;
  }>;
  listContacts: (db: D1Database, ownerUserId: string, query?: string, limit?: number) => Promise<ContactRow[]>;
  findContactByEmail: (db: D1Database, ownerUserId: string, email: string) => Promise<ContactRow | null>;
  findContactById: (db: D1Database, id: string, ownerUserId: string) => Promise<ContactRow | null>;
  insertContact: (db: D1Database, contact: ContactRow) => Promise<void>;
  updateContact: (db: D1Database, id: string, ownerUserId: string, updates: { email?: string; name?: string | null }) => Promise<void>;
  deleteContact: (db: D1Database, id: string, ownerUserId: string) => Promise<void>;
  listLabels: (db: D1Database, mailboxId: string, tenantId: string) => Promise<(LabelRow & { message_count: number })[]>;
  findLabel: (db: D1Database, mailboxId: string, id: string, tenantId: string) => Promise<LabelRow | null>;
  insertLabel: (db: D1Database, label: LabelRow) => Promise<void>;
  updateLabel: (
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: { name?: string; color?: string }
  ) => Promise<void>;
  deleteLabel: (db: D1Database, mailboxId: string, id: string, tenantId: string) => Promise<void>;
  listMessageLabels: (db: D1Database, mailboxMessageId: string) => Promise<LabelRow[]>;
  setMessageLabels: (db: D1Database, mailboxMessageId: string, labelIds: string[], now: string) => Promise<void>;
  addMessageLabel: (db: D1Database, mailboxMessageId: string, labelId: string, now: string) => Promise<void>;
  listMailFilters: (db: D1Database, mailboxId: string, tenantId: string) => Promise<MailFilterRow[]>;
  listEnabledMailFilters: (db: D1Database, mailboxId: string) => Promise<MailFilterRow[]>;
  insertMailFilter: (db: D1Database, filter: MailFilterRow) => Promise<void>;
  updateMailFilter: (
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: {
      field?: MailFilterRow['field'];
      value?: string;
      label_id?: string | null;
      move_to?: MailFilterRow['move_to'];
      is_starred?: number;
      is_read?: number;
      enabled?: number;
    }
  ) => Promise<void>;
  deleteMailFilter: (db: D1Database, mailboxId: string, id: string, tenantId: string) => Promise<void>;
  insertWorkflowToken: (db: D1Database, token: WorkflowTokenRow) => Promise<void>;
  findWorkflowTokenByHash: (db: D1Database, tokenHash: string) => Promise<WorkflowTokenRow | null>;
  listWorkflowTokens: (db: D1Database, tenantId: string) => Promise<WorkflowTokenRow[]>;
  deleteWorkflowToken: (db: D1Database, tenantId: string, id: string) => Promise<void>;
  touchWorkflowToken: (db: D1Database, id: string, usedAt: string) => Promise<void>;
  listWorkflowSubscriptions: (
    db: D1Database,
    mailboxId: string,
    tenantId: string
  ) => Promise<WorkflowSubscriptionRow[]>;
  findWorkflowSubscription: (
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string
  ) => Promise<WorkflowSubscriptionRow | null>;
  listEnabledWorkflowSubscriptionsForMailbox: (
    db: D1Database,
    mailboxId: string
  ) => Promise<WorkflowSubscriptionRow[]>;
  insertWorkflowSubscription: (db: D1Database, row: WorkflowSubscriptionRow) => Promise<void>;
  updateWorkflowSubscription: (
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: {
      url?: string;
      secret?: string | null;
      events?: string;
      enabled?: number;
      description?: string | null;
    }
  ) => Promise<void>;
  deleteWorkflowSubscription: (db: D1Database, mailboxId: string, id: string, tenantId: string) => Promise<void>;
  recordWorkflowDelivery: (db: D1Database, row: WorkflowDeliveryRow) => Promise<void>;
  resetWorkflowSubscriptionFailure: (db: D1Database, id: string, deliveredAt: string) => Promise<void>;
  markWorkflowSubscriptionFailure: (
    db: D1Database,
    id: string,
    error: string,
    attemptedAt: string,
    disableAt: number
  ) => Promise<void>;
  listWorkflowDeliveries: (
    db: D1Database,
    subscriptionId: string,
    limit?: number
  ) => Promise<WorkflowDeliveryRow[]>;
  insertAuditLog: (db: D1Database, entry: AuditLogRow) => Promise<void>;
  deleteAuditLogBefore: (db: D1Database, cutoff: string) => Promise<void>;
  listAuditLog: (
    db: D1Database,
    limit?: number,
    beforeCreatedAt?: string,
    filters?: { action?: string; actor?: string; targetId?: string; from?: string; to?: string }
  ) => Promise<AuditLogRow[]>;
  listMailboxMessages: (db: D1Database, mailboxId: string, options: ListMailboxMessagesOptions) => Promise<(MailboxMessageRow & { subject: string | null; size_bytes: number; parse_status: MessageRow['parse_status']; from_address: string | null; attachment_count: number; label_ids: string | null })[]>;
  getMessageDetails: (db: D1Database, messageId: string) => Promise<{ message: MessageRow; addresses: MessageAddressRow[]; attachments: AttachmentRow[] } | null>;
  insertMessage: (db: D1Database, message: MessageRow) => Promise<void>;
  listThreadMessages: (
    db: D1Database,
    tenantId: string,
    threadKey: string
  ) => Promise<{ id: string; subject: string | null; created_at: string; from_address: string | null }[]>;
  insertMailboxMessage: (db: D1Database, mailboxMessage: MailboxMessageRow) => Promise<void>;
  updateMessageParseStatus: (db: D1Database, messageId: string, status: MessageRow['parse_status'], subject?: string, sizeBytes?: number) => Promise<void>;
  findSendJobById: (db: D1Database, jobId: string) => Promise<SendJobRow | null>;
  setSendJobSentMessage: (db: D1Database, jobId: string, messageId: string) => Promise<void>;
  deleteSendJob: (db: D1Database, jobId: string) => Promise<void>;
  sendJobExists: (db: D1Database, jobId: string) => Promise<boolean>;
  findSendJobByClientRequestId: (db: D1Database, mailboxId: string, clientRequestId: string) => Promise<SendJobRow | null>;
  insertSendJob: (db: D1Database, job: SendJobRow) => Promise<void>;
  countSendJobsSince: (db: D1Database, mailboxId: string, since: string) => Promise<number>;
  listDueScheduledSendJobs: (db: D1Database, now: string, limit?: number) => Promise<SendJobRow[]>;
  claimScheduledSendJob: (db: D1Database, jobId: string, now: string) => Promise<boolean>;
  releaseScheduledSendJob: (db: D1Database, jobId: string) => Promise<void>;
  listScheduledSendJobs: (
    db: D1Database,
    mailboxId: string,
    tenantId: string,
    limit?: number
  ) => Promise<{ id: string; scheduled_at: string; subject: string | null; recipients: string | null }[]>;
  countScheduledSendJobs: (db: D1Database, mailboxId: string, tenantId: string) => Promise<number>;
  getSendJobMessageContext: (
    db: D1Database,
    messageId: string | null
  ) => Promise<{ subject: string | null; to: string[] }>;
  updateSendJobStatus: (db: D1Database, jobId: string, status: SendJobRow['status'], sesMessageId?: string | null, errorMessage?: string | null) => Promise<void>;
  insertDeliveryEvent: (db: D1Database, event: DeliveryEventRow) => Promise<void>;
  countMailboxMessages: (db: D1Database, mailboxId: string, folder: string) => Promise<number>;
  updateMailboxMessage: (db: D1Database, mailboxMessageId: string, updates: { is_read?: boolean; is_starred?: boolean; folder?: string; deleted_at?: string | null; snoozed_until?: string | null }) => Promise<void>;
  findMailboxMessage: (db: D1Database, mailboxId: string, id: string) => Promise<MailboxMessageRow | null>;
  findMailboxMessageByMessage: (db: D1Database, mailboxId: string, messageId: string) => Promise<MailboxMessageRow | null>;
  deleteMailboxMessage: (db: D1Database, id: string) => Promise<void>;
  countMailboxMessagesForMessage: (db: D1Database, messageId: string) => Promise<number>;
  decrementMailboxUsedBytes: (db: D1Database, mailboxId: string, bytes: number) => Promise<void>;
  incrementMailboxUsedBytes: (db: D1Database, mailboxId: string, bytes: number) => Promise<void>;
  listTrashMessages: (db: D1Database, mailboxId: string, limit?: number) => Promise<(MailboxMessageRow & { size_bytes: number })[]>;
  listExpiredTrash: (
    db: D1Database,
    cutoff: string,
    limit?: number
  ) => Promise<{ id: string; mailbox_id: string; message_id: string; tenant_id: string; size_bytes: number }[]>;
  countTrashMessages: (db: D1Database, mailboxId: string) => Promise<number>;
  countUnreadByFolder: (db: D1Database, mailboxId: string) => Promise<{ folder: string; count: number }[]>;
  markFolderRead: (db: D1Database, mailboxId: string, folder: string) => Promise<void>;
  markMessagesRead: (db: D1Database, mailboxId: string, mailboxMessageIds: string[], isRead: boolean) => Promise<number>;
  findMessageById: (db: D1Database, messageId: string, tenantId: string) => Promise<MessageRow | null>;
  messageExists: (db: D1Database, messageId: string) => Promise<boolean>;
  findMessageAddresses: (db: D1Database, messageId: string) => Promise<MessageAddressRow[]>;
  findMessageAttachments: (db: D1Database, messageId: string) => Promise<AttachmentRow[]>;
  deleteMessage: (db: D1Database, tenantId: string, messageId: string) => Promise<void>;
  insertMessageAddress: (db: D1Database, address: MessageAddressRow) => Promise<void>;
  searchContacts: (db: D1Database, tenantId: string, query: string, limit?: number) => Promise<{ address: string; display_name: string | null }[]>;
  deleteMessageAddresses: (db: D1Database, messageId: string) => Promise<void>;
  updateMessageSubjectAndSize: (db: D1Database, messageId: string, subject: string | null, sizeBytes: number, inReplyTo?: string | null) => Promise<void>;
  insertAttachment: (db: D1Database, attachment: AttachmentRow) => Promise<void>;
  deleteAttachmentsForMessage: (db: D1Database, messageId: string) => Promise<void>;

  listTenants: (
    db: D1Database,
    limit?: number,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ) => Promise<TenantRow[]>;
  updateTenant: (
    db: D1Database,
    tenantId: string,
    updates: { name?: string; status?: 'active' | 'suspended' | 'deleted' }
  ) => Promise<void>;

  // users.tenant_id は platform_admin では NULL。tenantId で絞り込める。
  listUsers: (
    db: D1Database,
    tenantId?: string,
    limit?: number,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ) => Promise<UserRow[]>;
  createUser: (
    db: D1Database,
    user: Omit<UserRow, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<string>;
  updateUser: (
    db: D1Database,
    userId: string,
    updates: {
      name?: string | null;
      role?: UserRow['role'];
      tenant_id?: string | null;
      status?: UserRow['status'];
    }
  ) => Promise<void>;
  deleteUser: (db: D1Database, userId: string) => Promise<void>;
  updateUserSignature: (db: D1Database, userId: string, signature: string | null) => Promise<void>;

  listDomains: (
    db: D1Database,
    tenantId?: string,
    limit?: number,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ) => Promise<DomainRow[]>;
  createDomain: (
    db: D1Database,
    domain: Omit<DomainRow, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<string>;
  updateDomain: (
    db: D1Database,
    domainId: string,
    updates: {
      status?: DomainRow['status'];
      verification_token?: string | null;
      dkim_verified?: 0 | 1;
      dmarc_verified?: 0 | 1;
    }
  ) => Promise<void>;

  listMailboxes: (
    db: D1Database,
    tenantId?: string,
    limit?: number,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ) => Promise<MailboxRow[]>;
  updateMailbox: (
    db: D1Database,
    mailboxId: string,
    updates: { status?: 'active' | 'disabled'; quota_bytes?: number }
  ) => Promise<void>;

  findImportRecord: (db: D1Database, tenantId: string, dedupKey: string) => Promise<ImportRecordRow | null>;
  /** Statements that atomically store an imported message (run with db.batch). */
  buildImportStatements: (db: D1Database, input: ImportMessageInput) => D1PreparedStatement[];
  /** Statements that undo buildImportStatements (compensation when a later step fails). */
  buildImportRollbackStatements: (db: D1Database, input: ImportMessageInput) => D1PreparedStatement[];

  upsertPushSubscription: (db: D1Database, sub: PushSubscriptionRow) => Promise<void>;
  listPushSubscriptionsForUser: (db: D1Database, userId: string) => Promise<PushSubscriptionRow[]>;
  deletePushSubscription: (db: D1Database, userId: string, endpoint: string) => Promise<void>;
  deletePushSubscriptionByEndpoint: (db: D1Database, endpoint: string) => Promise<void>;
  /** Subscriptions of members of a mailbox plus tenant_admins of its tenant. */
  listPushSubscriptionsForMailbox: (db: D1Database, mailboxId: string) => Promise<PushSubscriptionRow[]>;
  /** Newest inbox placement across the given mailboxes (for the push service worker). */
  findLatestInboxInMailboxes: (
    db: D1Database,
    mailboxIds: string[]
  ) => Promise<{
    mailbox_id: string;
    mailbox_address: string;
    mailbox_message_id: string;
    message_id: string;
    subject: string | null;
    from_address: string | null;
    created_at: string;
  } | null>;
};

export interface ImportMessageInput {
  messageId: string;
  mailboxMessageId: string;
  importRecordId: string;
  tenantId: string;
  mailboxId: string;
  r2RawKey: string;
  sizeBytes: number;
  folder: ImportRecordRow['folder'];
  isRead: 0 | 1;
  isStarred: 0 | 1;
  receivedAt: string;
  dedupKey: string;
  importedAt: string;
}

export interface MailboxSearchTerm {
  /** `any` matches the subject and every address (From/To/Cc/Bcc). */
  field: 'any' | 'from' | 'to' | 'cc' | 'subject';
  value: string;
}

export interface ListMailboxMessagesOptions {
  folder: string;
  limit?: number;
  /** Pagination cursor: return placements older than this timestamp. */
  beforeCreatedAt?: string;
  /** Free-text search of the subject and From address/display name. */
  search?: string;
  /** Structured search terms (ANDed). Takes precedence over `search`. */
  searchTerms?: MailboxSearchTerm[];
  /** Only messages carrying this label (spans folders like a search). */
  labelId?: string;
  unreadOnly?: boolean;
  starredOnly?: boolean;
  /** Only messages that have at least one non-inline attachment. */
  hasAttachmentOnly?: boolean;
  /** Inclusive ISO lower bound on the mailbox placement time. */
  after?: string;
  /** Exclusive ISO upper bound on the mailbox placement time. */
  until?: string;
}

/**
 * Unread and snoozed counts for one mailbox in a single pass.
 *
 * Parameters: (now, now, mailboxId). Exported so the SQL can be exercised against
 * a real SQLite engine in tests.
 *
 * Why one statement: the UI polls this every minute, and each statement here scans
 * the mailbox's rows. Two statements meant two scans per poll, and a browser tab
 * left open read ~5M rows a day — all of D1's free-tier allowance (2027-01-01).
 *
 * Only rows that can contribute (unread or snoozed) are selected so the partial
 * index `idx_mailbox_messages_counts` covers the whole query. A mailbox with
 * thousands of read messages otherwise scanned all of them on every poll.
 */
export const FOLDER_COUNTS_SQL = `SELECT folder,
       SUM(CASE WHEN is_read = 0 AND (snoozed_until IS NULL OR snoozed_until <= ?) THEN 1 ELSE 0 END) AS unread,
       SUM(CASE WHEN folder != 'trash' AND snoozed_until IS NOT NULL AND snoozed_until > ? THEN 1 ELSE 0 END) AS snoozed
     FROM mailbox_messages
     WHERE mailbox_id = ? AND deleted_at IS NULL
       AND (is_read = 0 OR snoozed_until IS NOT NULL)
     GROUP BY folder`;

export const queries: Queries = {
  // Tenant queries
  async ping(db: D1Database): Promise<void> {
    await db.prepare('SELECT 1 as ok').first<{ ok: number }>();
  },

  async findTenantById(db: D1Database, id: string): Promise<TenantRow | null> {
    return await db.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first<TenantRow>();
  },

  async insertTenant(db: D1Database, tenant: TenantRow): Promise<void> {
    await db
      .prepare('INSERT INTO tenants (id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(tenant.id, tenant.name, tenant.status, tenant.created_at, tenant.updated_at)
      .run();
  },

  // User queries
  async findUserByOidc(db: D1Database, oidcIssuer: string, oidcSubject: string): Promise<UserRow | null> {
    return await db
      .prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?')
      .bind(oidcIssuer, oidcSubject)
      .first<UserRow>();
  },

  async findUserById(db: D1Database, id: string): Promise<UserRow | null> {
    return await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  },

  async findUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
    return await db
      .prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)')
      .bind(email)
      .first<UserRow>();
  },

  async updateUserOidc(db: D1Database, userId: string, oidcIssuer: string, oidcSubject: string): Promise<void> {
    await db
      .prepare('UPDATE users SET oidc_issuer = ?, oidc_subject = ?, updated_at = ? WHERE id = ?')
      .bind(oidcIssuer, oidcSubject, new Date().toISOString(), userId)
      .run();
  },

  async insertUser(db: D1Database, user: UserRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO users (id, tenant_id, oidc_issuer, oidc_subject, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        user.id,
        user.tenant_id ?? null,
        user.oidc_issuer,
        user.oidc_subject,
        user.email,
        user.name,
        user.role,
        user.status,
        user.created_at,
        user.updated_at
      )
      .run();
  },

  // Domain queries
  async findDomainByName(db: D1Database, domain: string): Promise<DomainRow | null> {
    return await db.prepare('SELECT * FROM domains WHERE domain = ?').bind(domain).first<DomainRow>();
  },

  async findDomainById(db: D1Database, id: string): Promise<DomainRow | null> {
    return await db.prepare('SELECT * FROM domains WHERE id = ?').bind(id).first<DomainRow>();
  },

  async countMailboxesForDomain(db: D1Database, domainId: string): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM mailboxes WHERE domain_id = ?')
      .bind(domainId)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async deleteDomain(db: D1Database, id: string): Promise<void> {
    await db.prepare('DELETE FROM domains WHERE id = ?').bind(id).run();
  },

  // Mailbox queries
  async findMailboxByAddress(db: D1Database, address: string): Promise<MailboxRow | null> {
    const direct = await db.prepare('SELECT * FROM mailboxes WHERE address = ?').bind(address).first<MailboxRow>();
    if (direct) return direct;

    // Check alias
    const alias = await db
      .prepare(
        `SELECT m.* FROM mailboxes m
         INNER JOIN aliases a ON a.mailbox_id = m.id
         WHERE a.source_address = ?`
      )
      .bind(address)
      .first<MailboxRow>();

    return alias ?? null;
  },

  async findMailboxById(db: D1Database, id: string): Promise<MailboxRow | null> {
    return await db.prepare('SELECT * FROM mailboxes WHERE id = ?').bind(id).first<MailboxRow>();
  },

  async getMailboxAutoReply(db: D1Database, mailboxId: string): Promise<MailboxAutoReplyRow | null> {
    return await db.prepare('SELECT * FROM mailbox_auto_replies WHERE mailbox_id = ?')
      .bind(mailboxId)
      .first<MailboxAutoReplyRow>();
  },

  async upsertMailboxAutoReply(db: D1Database, row: MailboxAutoReplyRow): Promise<void> {
    await db.prepare(
      `INSERT INTO mailbox_auto_replies (mailbox_id, enabled, subject, body, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(mailbox_id) DO UPDATE SET
         enabled = excluded.enabled,
         subject = excluded.subject,
         body = excluded.body,
         updated_at = excluded.updated_at`
    ).bind(row.mailbox_id, row.enabled, row.subject, row.body, row.updated_at).run();
  },

  async hasRecentAutoReply(db: D1Database, mailboxId: string, recipient: string, since: string): Promise<boolean> {
    const row = await db.prepare(
      'SELECT 1 AS present FROM auto_reply_log WHERE mailbox_id = ? AND recipient = ? AND last_sent_at >= ? LIMIT 1'
    ).bind(mailboxId, recipient, since).first<{ present: number }>();
    return Boolean(row);
  },

  async recordAutoReply(db: D1Database, mailboxId: string, recipient: string, sentAt: string): Promise<void> {
    await db.prepare(
      `INSERT INTO auto_reply_log (mailbox_id, recipient, last_sent_at)
       VALUES (?, ?, ?)
       ON CONFLICT(mailbox_id, recipient) DO UPDATE SET last_sent_at = excluded.last_sent_at`
    ).bind(mailboxId, recipient, sentAt).run();
  },

  async getMailboxesForUser(
    db: D1Database,
    userId: string
  ): Promise<(MailboxRow & { member_role: MailboxMemberRow['role'] })[]> {
    const res = await db
      .prepare(
        `SELECT m.*, mm.role as member_role
         FROM mailboxes m
         INNER JOIN mailbox_members mm ON mm.mailbox_id = m.id
         WHERE mm.user_id = ? AND m.status = 'active'`
      )
      .bind(userId)
      .all<MailboxRow & { member_role: MailboxMemberRow['role'] }>();

    return res.results;
  },

  // Tenant admins manage every mailbox of their tenant, whether or not they are a member.
  async getMailboxesForTenantUser(
    db: D1Database,
    tenantId: string,
    userId: string
  ): Promise<(MailboxRow & { member_role: MailboxMemberRow['role'] | null })[]> {
    const res = await db
      .prepare(
        `SELECT m.*, mm.role as member_role
         FROM mailboxes m
         LEFT JOIN mailbox_members mm ON mm.mailbox_id = m.id AND mm.user_id = ?
         WHERE m.tenant_id = ? AND m.status = 'active'
         ORDER BY m.address ASC`
      )
      .bind(userId, tenantId)
      .all<MailboxRow & { member_role: MailboxMemberRow['role'] | null }>();

    return res.results;
  },

  async verifyUserMailboxAccess(
    db: D1Database,
    userId: string,
    mailboxId: string
  ): Promise<MailboxMemberRow['role'] | null> {
    const res = await db
      .prepare('SELECT role FROM mailbox_members WHERE user_id = ? AND mailbox_id = ?')
      .bind(userId, mailboxId)
      .first<{ role: MailboxMemberRow['role'] }>();

    return res ? res.role : null;
  },

  async insertMailbox(db: D1Database, mailbox: MailboxRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO mailboxes (id, tenant_id, domain_id, address, quota_bytes, used_bytes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        mailbox.id,
        mailbox.tenant_id,
        mailbox.domain_id,
        mailbox.address,
        mailbox.quota_bytes,
        mailbox.used_bytes,
        mailbox.status,
        mailbox.created_at,
        mailbox.updated_at
      )
      .run();
  },

  async deleteMailbox(db: D1Database, id: string): Promise<void> {
    await db.prepare('DELETE FROM mailboxes WHERE id = ?').bind(id).run();
  },

  async countMailboxMessagesByMailbox(db: D1Database, mailboxId: string): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM mailbox_messages WHERE mailbox_id = ?')
      .bind(mailboxId)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async countAliasesForMailbox(db: D1Database, mailboxId: string): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM aliases WHERE mailbox_id = ?')
      .bind(mailboxId)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async listMailboxMembers(
    db: D1Database,
    mailboxId: string
  ): Promise<(MailboxMemberRow & { email: string; name: string | null })[]> {
    const res = await db
      .prepare(
        `SELECT mm.*, u.email, u.name
         FROM mailbox_members mm
         INNER JOIN users u ON u.id = mm.user_id
         WHERE mm.mailbox_id = ?
         ORDER BY mm.created_at ASC`
      )
      .bind(mailboxId)
      .all<MailboxMemberRow & { email: string; name: string | null }>();
    return res.results;
  },

  async findMailboxMember(db: D1Database, mailboxId: string, userId: string): Promise<MailboxMemberRow | null> {
    return await db
      .prepare('SELECT * FROM mailbox_members WHERE mailbox_id = ? AND user_id = ?')
      .bind(mailboxId, userId)
      .first<MailboxMemberRow>();
  },

  async listUserMailboxes(db: D1Database, userId: string): Promise<UserMailboxRow[]> {
    const res = await db
      .prepare(
        `SELECT mm.*, m.address, m.status AS mailbox_status, m.tenant_id
         FROM mailbox_members mm
         INNER JOIN mailboxes m ON m.id = mm.mailbox_id
         WHERE mm.user_id = ?
         ORDER BY m.address ASC`
      )
      .bind(userId)
      .all<UserMailboxRow>();
    return res.results;
  },

  async insertMailboxMember(db: D1Database, member: MailboxMemberRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO mailbox_members (id, mailbox_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(member.id, member.mailbox_id, member.user_id, member.role, member.created_at)
      .run();
  },

  async deleteMailboxMember(db: D1Database, mailboxId: string, userId: string): Promise<void> {
    await db
      .prepare('DELETE FROM mailbox_members WHERE mailbox_id = ? AND user_id = ?')
      .bind(mailboxId, userId)
      .run();
  },

  // Alias queries
  async listAliases(
    db: D1Database,
    tenantId: string,
    limit = 50,
    beforeCreatedAt?: string,
    search?: string
  ): Promise<(AliasRow & { mailbox_address: string })[]> {
    let sql = `
      SELECT a.*, m.address AS mailbox_address
      FROM aliases a
      INNER JOIN mailboxes m ON m.id = a.mailbox_id
      WHERE a.tenant_id = ?
    `;
    const params: (string | number)[] = [tenantId];
    if (search) {
      sql += " AND a.source_address LIKE ? ESCAPE '\\'";
      params.push(likePattern(search));
    }
    if (beforeCreatedAt) {
      sql += ' AND a.created_at < ?';
      params.push(beforeCreatedAt);
    }
    sql += ' ORDER BY a.created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<AliasRow & { mailbox_address: string }>();
    return res.results;
  },

  async listAliasesForMailbox(db: D1Database, mailboxId: string): Promise<AliasRow[]> {
    const res = await db
      .prepare('SELECT * FROM aliases WHERE mailbox_id = ? ORDER BY source_address ASC')
      .bind(mailboxId)
      .all<AliasRow>();
    return res.results;
  },

  async insertAlias(db: D1Database, alias: AliasRow): Promise<void> {
    await db
      .prepare('INSERT INTO aliases (id, tenant_id, source_address, mailbox_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(alias.id, alias.tenant_id, alias.source_address, alias.mailbox_id, alias.created_at)
      .run();
  },

  async deleteAlias(db: D1Database, id: string): Promise<void> {
    await db.prepare('DELETE FROM aliases WHERE id = ?').bind(id).run();
  },

  // Admin: platform-wide counts for the dashboard
  async getAdminStats(db: D1Database): Promise<{
    tenants: number;
    users: number;
    domains: number;
    mailboxes: number;
    messages: number;
    suspendedUsers: number;
  }> {
    const row = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM tenants) AS tenants,
           (SELECT COUNT(*) FROM users) AS users,
           (SELECT COUNT(*) FROM users WHERE status != 'active') AS suspendedUsers,
           (SELECT COUNT(*) FROM domains) AS domains,
           (SELECT COUNT(*) FROM mailboxes) AS mailboxes,
           (SELECT COUNT(*) FROM messages) AS messages`
      )
      .first<{ tenants: number; users: number; suspendedUsers: number; domains: number; mailboxes: number; messages: number }>();
    return row ?? { tenants: 0, users: 0, domains: 0, mailboxes: 0, messages: 0, suspendedUsers: 0 };
  },

  // Personal contacts (address book)
  async listContacts(db: D1Database, ownerUserId: string, query?: string, limit = 100): Promise<ContactRow[]> {
    let sql = 'SELECT * FROM contacts WHERE owner_user_id = ?';
    const params: (string | number)[] = [ownerUserId];
    if (query) {
      sql += ' AND (email LIKE ? OR name LIKE ?)';
      params.push(`%${query}%`, `%${query}%`);
    }
    sql += ' ORDER BY email ASC LIMIT ?';
    params.push(limit);
    const res = await db.prepare(sql).bind(...params).all<ContactRow>();
    return res.results;
  },

  async findContactByEmail(db: D1Database, ownerUserId: string, email: string): Promise<ContactRow | null> {
    return await db
      .prepare('SELECT * FROM contacts WHERE owner_user_id = ? AND email = ?')
      .bind(ownerUserId, email)
      .first<ContactRow>();
  },

  async findContactById(db: D1Database, id: string, ownerUserId: string): Promise<ContactRow | null> {
    return await db
      .prepare('SELECT * FROM contacts WHERE id = ? AND owner_user_id = ?')
      .bind(id, ownerUserId)
      .first<ContactRow>();
  },

  async insertContact(db: D1Database, contact: ContactRow): Promise<void> {
    await db
      .prepare('INSERT INTO contacts (id, owner_user_id, email, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(contact.id, contact.owner_user_id, contact.email, contact.name, contact.created_at, contact.updated_at)
      .run();
  },

  async updateContact(
    db: D1Database,
    id: string,
    ownerUserId: string,
    updates: { email?: string; name?: string | null }
  ): Promise<void> {
    const sets: string[] = [];
    const params: (string | null)[] = [];
    if (updates.email !== undefined) {
      sets.push('email = ?');
      params.push(updates.email);
    }
    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(id, ownerUserId);
    await db.prepare(`UPDATE contacts SET ${sets.join(', ')} WHERE id = ? AND owner_user_id = ?`).bind(...params).run();
  },

  async deleteContact(db: D1Database, id: string, ownerUserId: string): Promise<void> {
    await db.prepare('DELETE FROM contacts WHERE id = ? AND owner_user_id = ?').bind(id, ownerUserId).run();
  },

  // Labels & simple inbound filters
  async listLabels(db: D1Database, mailboxId: string, tenantId: string) {
    const res = await db
      .prepare(
        `SELECT l.*,
           (SELECT COUNT(*) FROM mailbox_message_labels ml
            INNER JOIN mailbox_messages mm ON mm.id = ml.mailbox_message_id
            WHERE ml.label_id = l.id AND mm.deleted_at IS NULL AND mm.folder != 'trash') AS message_count
         FROM labels l
         WHERE l.mailbox_id = ? AND l.tenant_id = ?
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .bind(mailboxId, tenantId)
      .all<LabelRow & { message_count: number }>();
    return res.results;
  },

  async findLabel(db: D1Database, mailboxId: string, id: string, tenantId: string): Promise<LabelRow | null> {
    return await db
      .prepare('SELECT * FROM labels WHERE id = ? AND mailbox_id = ? AND tenant_id = ?')
      .bind(id, mailboxId, tenantId)
      .first<LabelRow>();
  },

  async insertLabel(db: D1Database, label: LabelRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO labels (id, tenant_id, mailbox_id, name, color, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind(label.id, label.tenant_id, label.mailbox_id, label.name, label.color, label.created_at)
      .run();
  },

  async deleteLabel(db: D1Database, mailboxId: string, id: string, tenantId: string): Promise<void> {
    await db
      .prepare('DELETE FROM labels WHERE id = ? AND mailbox_id = ? AND tenant_id = ?')
      .bind(id, mailboxId, tenantId)
      .run();
  },

  async updateLabel(
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: { name?: string; color?: string }
  ): Promise<void> {
    const sets: string[] = [];
    const params: string[] = [];
    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.color !== undefined) {
      sets.push('color = ?');
      params.push(updates.color);
    }
    if (sets.length === 0) return;
    params.push(id, mailboxId, tenantId);
    await db
      .prepare(`UPDATE labels SET ${sets.join(', ')} WHERE id = ? AND mailbox_id = ? AND tenant_id = ?`)
      .bind(...params)
      .run();
  },

  async listMessageLabels(db: D1Database, mailboxMessageId: string): Promise<LabelRow[]> {
    const res = await db
      .prepare(
        `SELECT l.* FROM labels l
         INNER JOIN mailbox_message_labels ml ON ml.label_id = l.id
         WHERE ml.mailbox_message_id = ?
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .bind(mailboxMessageId)
      .all<LabelRow>();
    return res.results;
  },

  async setMessageLabels(db: D1Database, mailboxMessageId: string, labelIds: string[], now: string): Promise<void> {
    // Replace the set atomically enough for a single user action. Labels are
    // validated by the caller against the mailbox before reaching here.
    await db.prepare('DELETE FROM mailbox_message_labels WHERE mailbox_message_id = ?').bind(mailboxMessageId).run();
    for (const labelId of labelIds) {
      await db
        .prepare(
          'INSERT OR IGNORE INTO mailbox_message_labels (mailbox_message_id, label_id, created_at) VALUES (?, ?, ?)'
        )
        .bind(mailboxMessageId, labelId, now)
        .run();
    }
  },

  async addMessageLabel(db: D1Database, mailboxMessageId: string, labelId: string, now: string): Promise<void> {
    await db
      .prepare(
        'INSERT OR IGNORE INTO mailbox_message_labels (mailbox_message_id, label_id, created_at) VALUES (?, ?, ?)'
      )
      .bind(mailboxMessageId, labelId, now)
      .run();
  },

  async listMailFilters(db: D1Database, mailboxId: string, tenantId: string): Promise<MailFilterRow[]> {
    const res = await db
      .prepare('SELECT * FROM mail_filters WHERE mailbox_id = ? AND tenant_id = ? ORDER BY created_at ASC')
      .bind(mailboxId, tenantId)
      .all<MailFilterRow>();
    return res.results;
  },

  async listEnabledMailFilters(db: D1Database, mailboxId: string): Promise<MailFilterRow[]> {
    const res = await db
      .prepare('SELECT * FROM mail_filters WHERE mailbox_id = ? AND enabled = 1 ORDER BY created_at ASC')
      .bind(mailboxId)
      .all<MailFilterRow>();
    return res.results;
  },

  async insertMailFilter(db: D1Database, filter: MailFilterRow): Promise<void> {
    await db
      .prepare(
        `INSERT INTO mail_filters
         (id, tenant_id, mailbox_id, field, value, label_id, move_to, is_starred, is_read, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        filter.id,
        filter.tenant_id,
        filter.mailbox_id,
        filter.field,
        filter.value,
        filter.label_id,
        filter.move_to,
        filter.is_starred,
        filter.is_read,
        filter.enabled,
        filter.created_at
      )
      .run();
  },

  async deleteMailFilter(db: D1Database, mailboxId: string, id: string, tenantId: string): Promise<void> {
    await db
      .prepare('DELETE FROM mail_filters WHERE id = ? AND mailbox_id = ? AND tenant_id = ?')
      .bind(id, mailboxId, tenantId)
      .run();
  },

  // Workflow integration queries (n8n / Zapier / Make).

  async insertWorkflowToken(db: D1Database, token: WorkflowTokenRow): Promise<void> {
    await db
      .prepare(
        `INSERT INTO workflow_tokens
           (id, tenant_id, name, prefix, token_hash, created_by, last_used_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        token.id, token.tenant_id, token.name, token.prefix, token.token_hash,
        token.created_by, token.last_used_at, token.expires_at, token.created_at
      )
      .run();
  },

  async findWorkflowTokenByHash(db: D1Database, tokenHash: string): Promise<WorkflowTokenRow | null> {
    return await db
      .prepare('SELECT * FROM workflow_tokens WHERE token_hash = ?')
      .bind(tokenHash)
      .first<WorkflowTokenRow>();
  },

  async listWorkflowTokens(db: D1Database, tenantId: string): Promise<WorkflowTokenRow[]> {
    const res = await db
      .prepare('SELECT * FROM workflow_tokens WHERE tenant_id = ? ORDER BY created_at DESC')
      .bind(tenantId)
      .all<WorkflowTokenRow>();
    return res.results;
  },

  async deleteWorkflowToken(db: D1Database, tenantId: string, id: string): Promise<void> {
    await db
      .prepare('DELETE FROM workflow_tokens WHERE id = ? AND tenant_id = ?')
      .bind(id, tenantId)
      .run();
  },

  async touchWorkflowToken(db: D1Database, id: string, usedAt: string): Promise<void> {
    await db
      .prepare('UPDATE workflow_tokens SET last_used_at = ? WHERE id = ?')
      .bind(usedAt, id)
      .run();
  },

  async listWorkflowSubscriptions(
    db: D1Database,
    mailboxId: string,
    tenantId: string
  ): Promise<WorkflowSubscriptionRow[]> {
    const res = await db
      .prepare(
        'SELECT * FROM workflow_subscriptions WHERE mailbox_id = ? AND tenant_id = ? ORDER BY created_at DESC'
      )
      .bind(mailboxId, tenantId)
      .all<WorkflowSubscriptionRow>();
    return res.results;
  },

  async findWorkflowSubscription(
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string
  ): Promise<WorkflowSubscriptionRow | null> {
    return await db
      .prepare(
        'SELECT * FROM workflow_subscriptions WHERE id = ? AND mailbox_id = ? AND tenant_id = ?'
      )
      .bind(id, mailboxId, tenantId)
      .first<WorkflowSubscriptionRow>();
  },

  async listEnabledWorkflowSubscriptionsForMailbox(
    db: D1Database,
    mailboxId: string
  ): Promise<WorkflowSubscriptionRow[]> {
    const res = await db
      .prepare('SELECT * FROM workflow_subscriptions WHERE mailbox_id = ? AND enabled = 1')
      .bind(mailboxId)
      .all<WorkflowSubscriptionRow>();
    return res.results;
  },

  async insertWorkflowSubscription(db: D1Database, row: WorkflowSubscriptionRow): Promise<void> {
    await db
      .prepare(
        `INSERT INTO workflow_subscriptions
           (id, tenant_id, mailbox_id, url, secret, events, enabled, description,
            failure_count, last_delivery_at, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.id, row.tenant_id, row.mailbox_id, row.url, row.secret, row.events, row.enabled,
        row.description, row.failure_count, row.last_delivery_at, row.last_error,
        row.created_at, row.updated_at
      )
      .run();
  },

  async updateWorkflowSubscription(
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: {
      url?: string;
      secret?: string | null;
      events?: string;
      enabled?: number;
      description?: string | null;
    }
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (updates.url !== undefined) { sets.push('url = ?'); values.push(updates.url); }
    if (updates.secret !== undefined) { sets.push('secret = ?'); values.push(updates.secret); }
    if (updates.events !== undefined) { sets.push('events = ?'); values.push(updates.events); }
    if (updates.enabled !== undefined) { sets.push('enabled = ?'); values.push(updates.enabled); }
    if (updates.description !== undefined) { sets.push('description = ?'); values.push(updates.description); }
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    values.push(new Date().toISOString(), id, mailboxId, tenantId);
    await db
      .prepare(`UPDATE workflow_subscriptions SET ${sets.join(', ')} WHERE id = ? AND mailbox_id = ? AND tenant_id = ?`)
      .bind(...values)
      .run();
  },

  async deleteWorkflowSubscription(
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string
  ): Promise<void> {
    await db
      .prepare('DELETE FROM workflow_subscriptions WHERE id = ? AND mailbox_id = ? AND tenant_id = ?')
      .bind(id, mailboxId, tenantId)
      .run();
  },

  async recordWorkflowDelivery(db: D1Database, row: WorkflowDeliveryRow): Promise<void> {
    await db
      .prepare(
        `INSERT INTO workflow_deliveries
           (id, subscription_id, tenant_id, event, status_code, attempt, error, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.id, row.subscription_id, row.tenant_id, row.event, row.status_code,
        row.attempt, row.error, row.duration_ms, row.created_at
      )
      .run();
  },

  async resetWorkflowSubscriptionFailure(db: D1Database, id: string, deliveredAt: string): Promise<void> {
    await db
      .prepare(
        `UPDATE workflow_subscriptions
           SET failure_count = 0, last_delivery_at = ?, last_error = NULL, updated_at = ?
         WHERE id = ?`
      )
      .bind(deliveredAt, deliveredAt, id)
      .run();
  },

  async markWorkflowSubscriptionFailure(
    db: D1Database,
    id: string,
    error: string,
    attemptedAt: string,
    disableAt: number
  ): Promise<void> {
    // Disable itself once the failure streak reaches the caller's threshold, so a
    // dead endpoint stops costing invocations (and stops hiding real mail events).
    await db
      .prepare(
        `UPDATE workflow_subscriptions
           SET failure_count = failure_count + 1,
               last_error = ?,
               last_delivery_at = ?,
               enabled = CASE WHEN failure_count + 1 >= ? THEN 0 ELSE enabled END,
               updated_at = ?
         WHERE id = ?`
      )
      .bind(error, attemptedAt, disableAt, attemptedAt, id)
      .run();
  },

  async listWorkflowDeliveries(
    db: D1Database,
    subscriptionId: string,
    limit = 20
  ): Promise<WorkflowDeliveryRow[]> {
    const res = await db
      .prepare(
        'SELECT * FROM workflow_deliveries WHERE subscription_id = ? ORDER BY created_at DESC LIMIT ?'
      )
      .bind(subscriptionId, limit)
      .all<WorkflowDeliveryRow>();
    return res.results;
  },

  async updateMailFilter(
    db: D1Database,
    mailboxId: string,
    id: string,
    tenantId: string,
    updates: {
      field?: MailFilterRow['field'];
      value?: string;
      label_id?: string | null;
      move_to?: MailFilterRow['move_to'];
      is_starred?: number;
      is_read?: number;
      enabled?: number;
    }
  ): Promise<void> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    for (const [column, value] of Object.entries(updates)) {
      if (value === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(value as string | number | null);
    }
    if (sets.length === 0) return;
    params.push(id, mailboxId, tenantId);
    await db
      .prepare(`UPDATE mail_filters SET ${sets.join(', ')} WHERE id = ? AND mailbox_id = ? AND tenant_id = ?`)
      .bind(...params)
      .run();
  },

  // Admin audit log
  async insertAuditLog(db: D1Database, entry: AuditLogRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO admin_audit_log (id, actor_user_id, actor_email, action, target_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind(entry.id, entry.actor_user_id, entry.actor_email, entry.action, entry.target_id, entry.created_at)
      .run();
  },

  async deleteAuditLogBefore(db: D1Database, cutoff: string): Promise<void> {
    await db.prepare('DELETE FROM admin_audit_log WHERE created_at < ?').bind(cutoff).run();
  },

  async listAuditLog(
    db: D1Database,
    limit = 50,
    beforeCreatedAt?: string,
    filters: { action?: string; actor?: string; targetId?: string; from?: string; to?: string } = {}
  ): Promise<AuditLogRow[]> {
    let sql = 'SELECT * FROM admin_audit_log';
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (beforeCreatedAt) {
      conditions.push('created_at < ?');
      params.push(beforeCreatedAt);
    }
    if (filters.action) {
      // Prefix match so "user." selects every user.* action.
      conditions.push('action LIKE ?');
      params.push(`${filters.action}%`);
    }
    if (filters.actor) {
      conditions.push('actor_email LIKE ?');
      params.push(`%${filters.actor}%`);
    }
    if (filters.targetId) {
      conditions.push('target_id = ?');
      params.push(filters.targetId);
    }
    if (filters.from) {
      conditions.push('created_at >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      conditions.push('created_at <= ?');
      params.push(filters.to);
    }
    if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;
    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);
    const res = await db.prepare(sql).bind(...params).all<AuditLogRow>();
    return res.results;
  },

  // Message & MailboxMessage queries
  async listMailboxMessages(
    db: D1Database,
    mailboxId: string,
    options: ListMailboxMessagesOptions
  ): Promise<
    (MailboxMessageRow & {
      subject: string | null;
      size_bytes: number;
      parse_status: MessageRow['parse_status'];
      from_address: string | null;
      attachment_count: number;
      label_ids: string | null;
    })[]
  > {
    const {
      folder,
      limit = 50,
      beforeCreatedAt,
      search,
      searchTerms,
      labelId,
      unreadOnly = false,
      starredOnly = false,
      hasAttachmentOnly = false,
      after,
      until,
    } = options;
    const now = new Date().toISOString();
    // A search spans every folder of the mailbox; otherwise the folder narrows the list.
    const conditions = ['mm.mailbox_id = ?', 'mm.deleted_at IS NULL'];
    const params: (string | number)[] = [mailboxId];
    const terms = searchTerms ?? (search ? [{ field: 'any' as const, value: search }] : []);
    for (const term of terms) {
      const like = likePattern(term.value);
      if (term.field === 'subject') {
        conditions.push("m.subject LIKE ? ESCAPE '\\'");
        params.push(like);
        continue;
      }
      const types = term.field === 'any'
        ? ['from', 'to', 'cc', 'bcc', 'reply_to']
        : [term.field];
      const placeholders = types.map(() => '?').join(', ');
      const addressMatch = `EXISTS (
        SELECT 1 FROM message_addresses ma
        WHERE ma.message_id = m.id AND ma.type IN (${placeholders})
          AND (ma.address LIKE ? ESCAPE '\\' OR ma.display_name LIKE ? ESCAPE '\\')
      )`;
      if (term.field === 'any') {
        // Free text matches the subject or any address field, so either is enough.
        conditions.push(`(m.subject LIKE ? ESCAPE '\\' OR ${addressMatch})`);
        params.push(like, ...types, like, like);
      } else {
        conditions.push(addressMatch);
        params.push(...types, like, like);
      }
    }
    const hasSearch = terms.length > 0;
    if (labelId) {
      // A label is a cross-folder view, so it does not narrow by folder.
      conditions.push(`EXISTS (
        SELECT 1 FROM mailbox_message_labels ml
        WHERE ml.mailbox_message_id = mm.id AND ml.label_id = ?
      )`);
      params.push(labelId);
    }
    if (!hasSearch && !labelId) {
      if (folder === 'snoozed') {
        // Virtual folder: messages whose snooze has not expired yet, whatever their folder.
        conditions.push("mm.folder != 'trash'");
      } else {
        conditions.push('mm.folder = ?');
        params.push(folder);
      }
    }
    // Snoozed messages stay hidden from their folder until the timestamp passes.
    if (folder === 'snoozed' && !hasSearch) {
      conditions.push('mm.snoozed_until IS NOT NULL', 'mm.snoozed_until > ?');
      params.push(now);
    } else {
      conditions.push('(mm.snoozed_until IS NULL OR mm.snoozed_until <= ?)');
      params.push(now);
    }
    if (unreadOnly) {
      conditions.push('mm.is_read = 0');
    }
    if (starredOnly) {
      conditions.push('mm.is_starred = 1');
    }
    if (hasAttachmentOnly) {
      conditions.push(`EXISTS (
        SELECT 1 FROM attachments att
        WHERE att.message_id = m.id AND att.is_inline = 0
      )`);
    }
    if (after) {
      conditions.push('mm.created_at >= ?');
      params.push(after);
    }
    if (until) {
      conditions.push('mm.created_at < ?');
      params.push(until);
    }

    let sql = `
      SELECT mm.*, m.subject, m.size_bytes, m.parse_status,
        (SELECT ma.address FROM message_addresses ma
         WHERE ma.message_id = m.id AND ma.type = 'from'
         LIMIT 1) AS from_address,
        (SELECT COUNT(*) FROM attachments att
         WHERE att.message_id = m.id AND att.is_inline = 0) AS attachment_count,
        (SELECT GROUP_CONCAT(ml.label_id) FROM mailbox_message_labels ml
         WHERE ml.mailbox_message_id = mm.id) AS label_ids
      FROM mailbox_messages mm
      INNER JOIN messages m ON m.id = mm.message_id
      WHERE ${conditions.join(' AND ')}
    `;

    if (beforeCreatedAt) {
      sql += ' AND mm.created_at < ?';
      params.push(beforeCreatedAt);
    }

    sql += ' ORDER BY mm.created_at DESC LIMIT ?';
    params.push(limit);

    const res = await db
      .prepare(sql)
      .bind(...params)
      .all<
        MailboxMessageRow & {
          subject: string | null;
          size_bytes: number;
          parse_status: MessageRow['parse_status'];
          from_address: string | null;
          attachment_count: number;
          label_ids: string | null;
        }
      >();

    return res.results;
  },

  async getMessageDetails(
    db: D1Database,
    messageId: string
  ): Promise<{
    message: MessageRow;
    addresses: MessageAddressRow[];
    attachments: AttachmentRow[];
  } | null> {
    const message = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(messageId).first<MessageRow>();
    if (!message) return null;

    const [addrRes, attachRes] = await Promise.all([
      db.prepare('SELECT * FROM message_addresses WHERE message_id = ?').bind(messageId).all<MessageAddressRow>(),
      db.prepare('SELECT * FROM attachments WHERE message_id = ?').bind(messageId).all<AttachmentRow>(),
    ]);

    return {
      message,
      addresses: addrRes.results,
      attachments: attachRes.results,
    };
  },

  async insertMessage(db: D1Database, message: MessageRow): Promise<void> {
    // Join an existing conversation when we know the parent, otherwise start a new one.
    let threadKey = message.thread_key ?? null;
    if (!threadKey && message.in_reply_to) {
      const parent = await db
        .prepare('SELECT thread_key FROM messages WHERE tenant_id = ? AND message_id_header = ? LIMIT 1')
        .bind(message.tenant_id, message.in_reply_to)
        .first<{ thread_key: string | null }>();
      threadKey = parent?.thread_key ?? null;
    }
    threadKey = threadKey ?? message.message_id_header ?? message.id;

    await db
      .prepare(
        'INSERT INTO messages (id, tenant_id, r2_raw_key, message_id_header, in_reply_to, references_header, thread_key, subject, size_bytes, parse_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        message.id,
        message.tenant_id,
        message.r2_raw_key,
        message.message_id_header,
        message.in_reply_to ?? null,
        message.references_header ?? null,
        threadKey,
        message.subject,
        message.size_bytes,
        message.parse_status,
        message.created_at
      )
      .run();
  },

  async listThreadMessages(
    db: D1Database,
    tenantId: string,
    threadKey: string
  ): Promise<{ id: string; subject: string | null; created_at: string; from_address: string | null }[]> {
    const res = await db
      .prepare(
        `SELECT m.id, m.subject, m.created_at,
           (SELECT ma.address FROM message_addresses ma
            WHERE ma.message_id = m.id AND ma.type = 'from' LIMIT 1) AS from_address
         FROM messages m
         WHERE m.tenant_id = ? AND m.thread_key = ?
         ORDER BY m.created_at ASC
         LIMIT 50`
      )
      .bind(tenantId, threadKey)
      .all<{ id: string; subject: string | null; created_at: string; from_address: string | null }>();
    return res.results;
  },

  async insertMailboxMessage(db: D1Database, mailboxMessage: MailboxMessageRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO mailbox_messages (id, mailbox_id, message_id, folder, is_read, is_starred, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        mailboxMessage.id,
        mailboxMessage.mailbox_id,
        mailboxMessage.message_id,
        mailboxMessage.folder,
        mailboxMessage.is_read,
        mailboxMessage.is_starred,
        mailboxMessage.deleted_at,
        mailboxMessage.created_at
      )
      .run();
  },

  async updateMessageParseStatus(
    db: D1Database,
    messageId: string,
    status: MessageRow['parse_status'],
    subject?: string,
    sizeBytes?: number
  ): Promise<void> {
    if (subject !== undefined && sizeBytes !== undefined) {
      await db
        .prepare('UPDATE messages SET parse_status = ?, subject = ?, size_bytes = ? WHERE id = ?')
        .bind(status, subject, sizeBytes, messageId)
        .run();
    } else {
      await db.prepare('UPDATE messages SET parse_status = ? WHERE id = ?').bind(status, messageId).run();
    }
  },

  // Send Job queries
  async findSendJobById(db: D1Database, jobId: string): Promise<SendJobRow | null> {
    return await db.prepare('SELECT * FROM send_jobs WHERE id = ?').bind(jobId).first<SendJobRow>();
  },

  async setSendJobSentMessage(db: D1Database, jobId: string, messageId: string): Promise<void> {
    await db.prepare('UPDATE send_jobs SET sent_message_id = ?, updated_at = ? WHERE id = ?')
      .bind(messageId, new Date().toISOString(), jobId)
      .run();
  },

  async deleteSendJob(db: D1Database, jobId: string): Promise<void> {
    await db.prepare('DELETE FROM send_jobs WHERE id = ?').bind(jobId).run();
  },

  async sendJobExists(db: D1Database, jobId: string): Promise<boolean> {
    const row = await db.prepare('SELECT 1 AS present FROM send_jobs WHERE id = ? LIMIT 1').bind(jobId).first<{ present: number }>();
    return Boolean(row);
  },

  async findSendJobByClientRequestId(
    db: D1Database,
    mailboxId: string,
    clientRequestId: string
  ): Promise<SendJobRow | null> {
    return await db
      .prepare('SELECT * FROM send_jobs WHERE mailbox_id = ? AND client_request_id = ?')
      .bind(mailboxId, clientRequestId)
      .first<SendJobRow>();
  },

  async countSendJobsSince(db: D1Database, mailboxId: string, since: string): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM send_jobs WHERE mailbox_id = ? AND created_at >= ?')
      .bind(mailboxId, since)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async insertSendJob(db: D1Database, job: SendJobRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO send_jobs (id, tenant_id, mailbox_id, client_request_id, status, ses_message_id, retry_count, error_message, scheduled_at, enqueued_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        job.id,
        job.tenant_id,
        job.mailbox_id,
        job.client_request_id,
        job.status,
        job.ses_message_id,
        job.retry_count,
        job.error_message,
        job.scheduled_at ?? null,
        job.enqueued_at ?? null,
        job.created_at,
        job.updated_at
      )
      .run();
  },

  async listDueScheduledSendJobs(db: D1Database, now: string, limit = 50): Promise<SendJobRow[]> {
    const res = await db
      .prepare(
        `SELECT * FROM send_jobs
         WHERE status = 'queued' AND scheduled_at IS NOT NULL AND scheduled_at <= ? AND enqueued_at IS NULL
         ORDER BY scheduled_at ASC
         LIMIT ?`
      )
      .bind(now, limit)
      .all<SendJobRow>();
    return res.results;
  },

  /** Atomically claim a due job so overlapping cron runs enqueue it once. */
  async claimScheduledSendJob(db: D1Database, jobId: string, now: string): Promise<boolean> {
    const result = await db
      .prepare(
        "UPDATE send_jobs SET enqueued_at = ?, updated_at = ? WHERE id = ? AND status = 'queued' AND enqueued_at IS NULL"
      )
      .bind(now, now, jobId)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  },

  async releaseScheduledSendJob(db: D1Database, jobId: string): Promise<void> {
    await db
      .prepare('UPDATE send_jobs SET enqueued_at = NULL WHERE id = ?')
      .bind(jobId)
      .run();
  },

  async listScheduledSendJobs(db: D1Database, mailboxId: string, tenantId: string, limit = 50) {
    const res = await db
      .prepare(
        `SELECT sj.id, sj.scheduled_at, m.subject,
           (SELECT GROUP_CONCAT(ma.address, ', ') FROM message_addresses ma
            WHERE ma.message_id = sj.sent_message_id AND ma.type = 'to') AS recipients
         FROM send_jobs sj
         LEFT JOIN messages m ON m.id = sj.sent_message_id
         WHERE sj.mailbox_id = ? AND sj.tenant_id = ? AND sj.status = 'queued'
           AND sj.scheduled_at IS NOT NULL AND sj.enqueued_at IS NULL
         ORDER BY sj.scheduled_at ASC
         LIMIT ?`
      )
      .bind(mailboxId, tenantId, limit)
      .all<{ id: string; scheduled_at: string; subject: string | null; recipients: string | null }>();
    return res.results;
  },

  async countScheduledSendJobs(db: D1Database, mailboxId: string, tenantId: string): Promise<number> {
    const row = await db
      .prepare(
        `SELECT COUNT(*) as count FROM send_jobs
         WHERE mailbox_id = ? AND tenant_id = ? AND status = 'queued'
           AND scheduled_at IS NOT NULL AND enqueued_at IS NULL`
      )
      .bind(mailboxId, tenantId)
      .first<{ count: number }>();
    return row?.count ?? 0;
  },

  /**
   * Subject and recipients of a send's Sent-folder copy, for webhook payloads.
   * A send with no linked copy returns empty metadata instead of failing: the
   * event must still be delivered without it.
   */
  async getSendJobMessageContext(
    db: D1Database,
    messageId: string | null
  ): Promise<{ subject: string | null; to: string[] }> {
    if (!messageId) return { subject: null, to: [] };
    const row = await db
      .prepare(
        `SELECT m.subject AS subject,
           COALESCE((
             SELECT json_group_array(ma.address)
             FROM message_addresses ma
             WHERE ma.message_id = m.id AND ma.type = 'to'
           ), '[]') AS recipients_json
         FROM messages m WHERE m.id = ?`
      )
      .bind(messageId)
      .first<{ subject: string | null; recipients_json: string }>();
    if (!row) return { subject: null, to: [] };
    let to: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.recipients_json);
      if (Array.isArray(parsed)) to = parsed.filter((item): item is string => typeof item === 'string');
    } catch {
      to = [];
    }
    return { subject: row.subject, to };
  },

  async updateSendJobStatus(
    db: D1Database,
    jobId: string,
    status: SendJobRow['status'],
    sesMessageId?: string | null,
    errorMessage?: string | null
  ): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare(
        'UPDATE send_jobs SET status = ?, ses_message_id = COALESCE(?, ses_message_id), error_message = ?, updated_at = ? WHERE id = ?'
      )
      .bind(status, sesMessageId ?? null, errorMessage ?? null, now, jobId)
      .run();
  },

  // Delivery Event queries
  async insertDeliveryEvent(db: D1Database, event: DeliveryEventRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO delivery_events (id, send_job_id, type, payload_json, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .bind(event.id, event.send_job_id, event.type, event.payload_json, event.occurred_at, event.created_at)
      .run();
  },

  // MailboxMessage queries (additional)
  async countMailboxMessages(
    db: D1Database,
    mailboxId: string,
    folder: string
  ): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM mailbox_messages WHERE mailbox_id = ? AND folder = ? AND deleted_at IS NULL')
      .bind(mailboxId, folder)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async findMailboxMessage(db: D1Database, mailboxId: string, id: string): Promise<MailboxMessageRow | null> {
    return await db
      .prepare('SELECT * FROM mailbox_messages WHERE id = ? AND mailbox_id = ?')
      .bind(id, mailboxId)
      .first<MailboxMessageRow>();
  },

  async findMailboxMessageByMessage(db: D1Database, mailboxId: string, messageId: string): Promise<MailboxMessageRow | null> {
    return await db
      .prepare('SELECT * FROM mailbox_messages WHERE mailbox_id = ? AND message_id = ? LIMIT 1')
      .bind(mailboxId, messageId)
      .first<MailboxMessageRow>();
  },

  async deleteMailboxMessage(db: D1Database, id: string): Promise<void> {
    await db.prepare('DELETE FROM mailbox_messages WHERE id = ?').bind(id).run();
  },

  async countMailboxMessagesForMessage(db: D1Database, messageId: string): Promise<number> {
    const res = await db
      .prepare('SELECT COUNT(*) as count FROM mailbox_messages WHERE message_id = ?')
      .bind(messageId)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async listTrashMessages(
    db: D1Database,
    mailboxId: string,
    limit = 100
  ): Promise<(MailboxMessageRow & { size_bytes: number })[]> {
    const res = await db
      .prepare(
        `SELECT mm.*, m.size_bytes
         FROM mailbox_messages mm
         INNER JOIN messages m ON m.id = mm.message_id
         WHERE mm.mailbox_id = ? AND mm.folder = 'trash'
         ORDER BY mm.created_at ASC
         LIMIT ?`
      )
      .bind(mailboxId, limit)
      .all<MailboxMessageRow & { size_bytes: number }>();
    return res.results;
  },

  async listExpiredTrash(
    db: D1Database,
    cutoff: string,
    limit = 200
  ): Promise<{ id: string; mailbox_id: string; message_id: string; tenant_id: string; size_bytes: number }[]> {
    const res = await db
      .prepare(
        `SELECT mm.id, mm.mailbox_id, mm.message_id, mb.tenant_id, m.size_bytes
         FROM mailbox_messages mm
         INNER JOIN mailboxes mb ON mb.id = mm.mailbox_id
         INNER JOIN messages m ON m.id = mm.message_id
         WHERE mm.folder = 'trash' AND mm.trashed_at IS NOT NULL AND mm.trashed_at < ?
         ORDER BY mm.trashed_at ASC
         LIMIT ?`
      )
      .bind(cutoff, limit)
      .all<{ id: string; mailbox_id: string; message_id: string; tenant_id: string; size_bytes: number }>();
    return res.results;
  },

  async markFolderRead(db: D1Database, mailboxId: string, folder: string): Promise<void> {
    await db
      .prepare("UPDATE mailbox_messages SET is_read = 1 WHERE mailbox_id = ? AND folder = ? AND is_read = 0 AND deleted_at IS NULL")
      .bind(mailboxId, folder)
      .run();
  },

  async markMessagesRead(db: D1Database, mailboxId: string, mailboxMessageIds: string[], isRead: boolean): Promise<number> {
    const placeholders = mailboxMessageIds.map(() => '?').join(',');
    const result = await db
      .prepare(`UPDATE mailbox_messages SET is_read = ? WHERE mailbox_id = ? AND id IN (${placeholders}) AND deleted_at IS NULL`)
      .bind(isRead ? 1 : 0, mailboxId, ...mailboxMessageIds)
      .run();
    return result.meta.changes ?? 0;
  },

  async countUnreadByFolder(db: D1Database, mailboxId: string): Promise<{ folder: string; count: number }[]> {
    const now = new Date().toISOString();
    const res = await db
      .prepare(FOLDER_COUNTS_SQL)
      .bind(now, now, mailboxId)
      .all<{ folder: string; unread: number; snoozed: number }>();
    const rows: { folder: string; count: number }[] = [];
    let snoozed = 0;
    for (const row of res.results) {
      // Folders without unread mail are omitted, as the caller treats a missing key as 0.
      if (row.unread > 0) rows.push({ folder: row.folder, count: row.unread });
      snoozed += row.snoozed;
    }
    if (snoozed > 0) rows.push({ folder: 'snoozed', count: snoozed });
    return rows;
  },

  async countTrashMessages(db: D1Database, mailboxId: string): Promise<number> {
    const res = await db
      .prepare("SELECT COUNT(*) as count FROM mailbox_messages WHERE mailbox_id = ? AND folder = 'trash'")
      .bind(mailboxId)
      .first<{ count: number }>();
    return res?.count ?? 0;
  },

  async incrementMailboxUsedBytes(db: D1Database, mailboxId: string, bytes: number): Promise<void> {
    if (bytes <= 0) return;
    await db
      .prepare('UPDATE mailboxes SET used_bytes = used_bytes + ?, updated_at = ? WHERE id = ?')
      .bind(bytes, new Date().toISOString(), mailboxId)
      .run();
  },

  async decrementMailboxUsedBytes(db: D1Database, mailboxId: string, bytes: number): Promise<void> {
    if (bytes <= 0) return;
    await db
      .prepare('UPDATE mailboxes SET used_bytes = MAX(used_bytes - ?, 0), updated_at = ? WHERE id = ?')
      .bind(bytes, new Date().toISOString(), mailboxId)
      .run();
  },

  async updateMailboxMessage(
    db: D1Database,
    mailboxMessageId: string,
    updates: {
      is_read?: boolean;
      is_starred?: boolean;
      folder?: string;
      deleted_at?: string | null;
      snoozed_until?: string | null;
    }
  ): Promise<void> {
    const updatesClause: string[] = [];
    const bindParams: (string | number | null)[] = [];

    if (updates.is_read !== undefined) {
      updatesClause.push('is_read = ?');
      bindParams.push(updates.is_read ? 1 : 0);
    }
    if (updates.is_starred !== undefined) {
      updatesClause.push('is_starred = ?');
      bindParams.push(updates.is_starred ? 1 : 0);
    }
    if (updates.folder !== undefined) {
      updatesClause.push('folder = ?');
      bindParams.push(updates.folder);
      // A move cancels any snooze.
      updatesClause.push('snoozed_until = NULL');
      // Retention starts when a message enters the trash; leaving it clears the stamp.
      if (updates.folder === 'trash') {
        updatesClause.push('trashed_at = COALESCE(trashed_at, ?)');
        bindParams.push(new Date().toISOString());
      } else {
        updatesClause.push('trashed_at = NULL');
      }
    }
    if (updates.snoozed_until !== undefined) {
      updatesClause.push('snoozed_until = ?');
      bindParams.push(updates.snoozed_until);
    }
    if (updates.deleted_at !== undefined) {
      updatesClause.push('deleted_at = ?');
      bindParams.push(updates.deleted_at);
    }

    if (updatesClause.length === 0) {
      return;
    }

    const sql = `UPDATE mailbox_messages SET ${updatesClause.join(', ')} WHERE id = ?`;
    bindParams.push(mailboxMessageId);

    await db.prepare(sql).bind(...bindParams).run();
  },

  // Message queries (additional)
  async findMessageById(
    db: D1Database,
    messageId: string,
    tenantId: string
  ): Promise<MessageRow | null> {
    return await db
      .prepare(
        // messages has no deleted_at column (only mailbox_messages does).
        'SELECT * FROM messages WHERE id = ? AND tenant_id = ?'
      )
      .bind(messageId, tenantId)
      .first<MessageRow>();
  },

  async messageExists(db: D1Database, messageId: string): Promise<boolean> {
    const row = await db.prepare('SELECT 1 AS present FROM messages WHERE id = ? LIMIT 1').bind(messageId).first<{ present: number }>();
    return Boolean(row);
  },

  async findMessageAddresses(
    db: D1Database,
    messageId: string
  ): Promise<MessageAddressRow[]> {
    const result = await db.prepare('SELECT * FROM message_addresses WHERE message_id = ?').bind(messageId).all<MessageAddressRow>();
    return result.results;
  },

  async findMessageAttachments(
    db: D1Database,
    messageId: string
  ): Promise<AttachmentRow[]> {
    const result = await db.prepare('SELECT * FROM attachments WHERE message_id = ?').bind(messageId).all<AttachmentRow>();
    return result.results;
  },

  async deleteMessage(
    db: D1Database,
    tenantId: string,
    messageId: string
  ): Promise<void> {
    await db
      .prepare('DELETE FROM messages WHERE id = ? AND tenant_id = ?')
      .bind(messageId, tenantId)
      .run();
  },

  // MessageAddress queries
  async searchContacts(
    db: D1Database,
    tenantId: string,
    query: string,
    limit = 20
  ): Promise<{ address: string; display_name: string | null }[]> {
    const res = await db
      .prepare(
        `SELECT DISTINCT ma.address, ma.display_name
         FROM message_addresses ma
         INNER JOIN messages m ON m.id = ma.message_id
         WHERE m.tenant_id = ? AND ma.type IN ('from', 'to', 'cc')
           AND (ma.address LIKE ? OR ma.display_name LIKE ?)
         ORDER BY ma.address
         LIMIT ?`
      )
      .bind(tenantId, `%${query}%`, `%${query}%`, limit)
      .all<{ address: string; display_name: string | null }>();
    return res.results;
  },

  async deleteMessageAddresses(db: D1Database, messageId: string): Promise<void> {
    await db.prepare('DELETE FROM message_addresses WHERE message_id = ?').bind(messageId).run();
  },

  async updateMessageSubjectAndSize(
    db: D1Database,
    messageId: string,
    subject: string | null,
    sizeBytes: number,
    inReplyTo?: string | null
  ): Promise<void> {
    if (inReplyTo === undefined) {
      await db
        .prepare('UPDATE messages SET subject = ?, size_bytes = ? WHERE id = ?')
        .bind(subject, sizeBytes, messageId)
        .run();
      return;
    }
    await db
      .prepare('UPDATE messages SET subject = ?, size_bytes = ?, in_reply_to = ? WHERE id = ?')
      .bind(subject, sizeBytes, inReplyTo, messageId)
      .run();
  },

  async insertMessageAddress(db: D1Database, address: MessageAddressRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO message_addresses (id, message_id, type, address, display_name) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(
        address.id,
        address.message_id,
        address.type,
        address.address,
        address.display_name
      )
      .run();
  },

  // Attachment queries
  async insertAttachment(db: D1Database, attachment: AttachmentRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO attachments (id, message_id, r2_key, filename, content_type, size_bytes, content_id, is_inline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        attachment.id,
        attachment.message_id,
        attachment.r2_key,
        attachment.filename,
        attachment.content_type,
        attachment.size_bytes,
        attachment.content_id,
        attachment.is_inline,
        attachment.created_at
      )
      .run();
  },

  async deleteAttachmentsForMessage(db: D1Database, messageId: string): Promise<void> {
    await db.prepare('DELETE FROM attachments WHERE message_id = ?').bind(messageId).run();
  },

  // Admin: Tenant list
  async listTenants(
    db: D1Database,
    limit = 50,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ): Promise<TenantRow[]> {
    let sql = 'SELECT * FROM tenants';
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (search) {
      conditions.push("(name LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')");
      params.push(likePattern(search), likePattern(search));
    }
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (beforeCreatedAt) {
      conditions.push('created_at < ?');
      params.push(beforeCreatedAt);
    }
    if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<TenantRow>();
    return res.results;
  },

  async updateTenant(
    db: D1Database,
    tenantId: string,
    updates: { name?: string; status?: 'active' | 'suspended' | 'deleted' }
  ): Promise<void> {
    const sets: string[] = [];
    const params: string[] = [];
    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.status !== undefined) {
      sets.push('status = ?');
      params.push(updates.status);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(tenantId);
    await db.prepare(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  },

  // Admin: User list
  async listUsers(
    db: D1Database,
    tenantId?: string,
    limit = 50,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ): Promise<UserRow[]> {
    let sql = 'SELECT * FROM users';
    const params: (string | number)[] = [];

    const conditions: string[] = [];
    if (tenantId) {
      conditions.push('tenant_id = ?');
      params.push(tenantId);
    }
    if (search) {
      conditions.push("(email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\')");
      params.push(likePattern(search), likePattern(search), likePattern(search));
    }
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (beforeCreatedAt) {
      conditions.push('created_at < ?');
      params.push(beforeCreatedAt);
    }
    if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<UserRow>();
    return res.results;
  },

  async createUser(
    db: D1Database,
    user: Omit<UserRow, 'id' | 'created_at' | 'updated_at'>
  ): Promise<string> {
    const { generateUuidV7 } = await import('@mivra/domain');
    const now = new Date().toISOString();
    const id = generateUuidV7();
    await db
      .prepare(
        'INSERT INTO users (id, tenant_id, oidc_issuer, oidc_subject, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        id,
        user.tenant_id ?? null,
        user.oidc_issuer,
        user.oidc_subject,
        user.email,
        user.name ?? null,
        user.role,
        user.status,
        now,
        now
      )
      .run();
    return id;
  },

  async updateUser(
    db: D1Database,
    userId: string,
    updates: {
      name?: string | null;
      role?: UserRow['role'];
      tenant_id?: string | null;
      status?: UserRow['status'];
    }
  ): Promise<void> {
    const sets: string[] = [];
    const params: (string | null)[] = [];
    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.role !== undefined) {
      sets.push('role = ?');
      params.push(updates.role);
    }
    if (updates.tenant_id !== undefined) {
      sets.push('tenant_id = ?');
      params.push(updates.tenant_id);
    }
    if (updates.status !== undefined) {
      sets.push('status = ?');
      params.push(updates.status);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(userId);
    await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  },

  async updateUserSignature(db: D1Database, userId: string, signature: string | null): Promise<void> {
    await db
      .prepare('UPDATE users SET signature = ?, updated_at = ? WHERE id = ?')
      .bind(signature, new Date().toISOString(), userId)
      .run();
  },

  async deleteUser(db: D1Database, userId: string): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ? AND status != 'deleted'")
      .bind('deleted', now, userId)
      .run();
  },

  // Admin: Domain list
  async listDomains(
    db: D1Database,
    tenantId?: string,
    limit = 50,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ): Promise<DomainRow[]> {
    let sql = 'SELECT * FROM domains';
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (tenantId) {
      conditions.push('tenant_id = ?');
      params.push(tenantId);
    }
    if (search) {
      conditions.push("domain LIKE ? ESCAPE '\\'");
      params.push(likePattern(search));
    }
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (beforeCreatedAt) {
      conditions.push('created_at < ?');
      params.push(beforeCreatedAt);
    }
    if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<DomainRow>();
    return res.results;
  },

  async createDomain(
    db: D1Database,
    domain: Omit<DomainRow, 'id' | 'created_at' | 'updated_at'>
  ): Promise<string> {
    const { generateUuidV7 } = await import('@mivra/domain');
    const now = new Date().toISOString();
    const id = generateUuidV7();
    await db
      .prepare(
        'INSERT INTO domains (id, tenant_id, domain, status, verification_token, dkim_verified, dmarc_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        id,
        domain.tenant_id,
        domain.domain,
        domain.status,
        domain.verification_token ?? null,
        domain.dkim_verified,
        domain.dmarc_verified,
        now,
        now
      )
      .run();
    return id;
  },

  async updateDomain(
    db: D1Database,
    domainId: string,
    updates: {
      status?: DomainRow['status'];
      verification_token?: string | null;
      dkim_verified?: 0 | 1;
      dmarc_verified?: 0 | 1;
    }
  ): Promise<void> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (updates.status !== undefined) {
      sets.push('status = ?');
      params.push(updates.status);
    }
    if (updates.verification_token !== undefined) {
      sets.push('verification_token = ?');
      params.push(updates.verification_token);
    }
    if (updates.dkim_verified !== undefined) {
      sets.push('dkim_verified = ?');
      params.push(updates.dkim_verified);
    }
    if (updates.dmarc_verified !== undefined) {
      sets.push('dmarc_verified = ?');
      params.push(updates.dmarc_verified);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(domainId);
    await db.prepare(`UPDATE domains SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  },

  // Admin: Mailbox list
  async listMailboxes(
    db: D1Database,
    tenantId?: string,
    limit = 50,
    beforeCreatedAt?: string,
    search?: string,
    status?: string
  ): Promise<MailboxRow[]> {
    let sql = 'SELECT * FROM mailboxes';
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (tenantId) {
      conditions.push('tenant_id = ?');
      params.push(tenantId);
    }
    if (search) {
      conditions.push("address LIKE ? ESCAPE '\\'");
      params.push(likePattern(search));
    }
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    if (beforeCreatedAt) {
      conditions.push('created_at < ?');
      params.push(beforeCreatedAt);
    }
    if (conditions.length) sql += ` WHERE ${conditions.join(' AND ')}`;

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<MailboxRow>();
    return res.results;
  },

  async updateMailbox(
    db: D1Database,
    mailboxId: string,
    updates: { status?: 'active' | 'disabled'; quota_bytes?: number }
  ): Promise<void> {
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (updates.status !== undefined) {
      sets.push('status = ?');
      params.push(updates.status);
    }
    if (updates.quota_bytes !== undefined) {
      sets.push('quota_bytes = ?');
      params.push(updates.quota_bytes);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(mailboxId);
    await db.prepare(`UPDATE mailboxes SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  },

  // Import queries
  async findImportRecord(db: D1Database, tenantId: string, dedupKey: string): Promise<ImportRecordRow | null> {
    return await db
      .prepare('SELECT * FROM import_records WHERE tenant_id = ? AND dedup_key = ?')
      .bind(tenantId, dedupKey)
      .first<ImportRecordRow>();
  },

  buildImportStatements(db: D1Database, i: ImportMessageInput): D1PreparedStatement[] {
    return [
      db
        .prepare(
          'INSERT INTO messages (id, tenant_id, r2_raw_key, message_id_header, subject, size_bytes, parse_status, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)'
        )
        .bind(i.messageId, i.tenantId, i.r2RawKey, i.sizeBytes, 'stored', i.receivedAt),
      db
        .prepare(
          'INSERT INTO mailbox_messages (id, mailbox_id, message_id, folder, is_read, is_starred, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)'
        )
        .bind(i.mailboxMessageId, i.mailboxId, i.messageId, i.folder, i.isRead, i.isStarred, i.receivedAt),
      db
        .prepare('UPDATE mailboxes SET used_bytes = used_bytes + ?, updated_at = ? WHERE id = ?')
        .bind(i.sizeBytes, i.importedAt, i.mailboxId),
      db
        .prepare(
          'INSERT INTO import_records (id, tenant_id, mailbox_id, dedup_key, message_id, folder, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(i.importRecordId, i.tenantId, i.mailboxId, i.dedupKey, i.messageId, i.folder, i.importedAt),
    ];
  },

  buildImportRollbackStatements(db: D1Database, i: ImportMessageInput): D1PreparedStatement[] {
    return [
      db.prepare('DELETE FROM import_records WHERE id = ?').bind(i.importRecordId),
      db.prepare('UPDATE mailboxes SET used_bytes = MAX(used_bytes - ?, 0), updated_at = ? WHERE id = ?').bind(i.sizeBytes, i.importedAt, i.mailboxId),
      db.prepare('DELETE FROM mailbox_messages WHERE id = ?').bind(i.mailboxMessageId),
      db.prepare('DELETE FROM messages WHERE id = ?').bind(i.messageId),
    ];
  },

  // Push subscription queries
  async upsertPushSubscription(db: D1Database, sub: PushSubscriptionRow): Promise<void> {
    await db
      .prepare(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh,
           auth = excluded.auth, created_at = excluded.created_at`
      )
      .bind(sub.id, sub.user_id, sub.endpoint, sub.p256dh, sub.auth, sub.created_at)
      .run();
  },

  async listPushSubscriptionsForUser(db: D1Database, userId: string): Promise<PushSubscriptionRow[]> {
    const res = await db
      .prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<PushSubscriptionRow>();
    return res.results;
  },

  async deletePushSubscription(db: D1Database, userId: string, endpoint: string): Promise<void> {
    await db
      .prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .bind(userId, endpoint)
      .run();
  },

  async deletePushSubscriptionByEndpoint(db: D1Database, endpoint: string): Promise<void> {
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  },

  async listPushSubscriptionsForMailbox(db: D1Database, mailboxId: string): Promise<PushSubscriptionRow[]> {
    const res = await db
      .prepare(
        `SELECT ps.* FROM push_subscriptions ps
         INNER JOIN users u ON u.id = ps.user_id AND u.status = 'active'
         LEFT JOIN mailbox_members mm ON mm.user_id = u.id AND mm.mailbox_id = ?
         INNER JOIN mailboxes mb ON mb.id = ?
         WHERE mm.user_id IS NOT NULL
            OR (u.role = 'tenant_admin' AND u.tenant_id = mb.tenant_id)`
      )
      .bind(mailboxId, mailboxId)
      .all<PushSubscriptionRow>();
    return res.results;
  },

  async findLatestInboxInMailboxes(
    db: D1Database,
    mailboxIds: string[]
  ): Promise<{
    mailbox_id: string;
    mailbox_address: string;
    mailbox_message_id: string;
    message_id: string;
    subject: string | null;
    from_address: string | null;
    created_at: string;
  } | null> {
    if (mailboxIds.length === 0) return null;
    const placeholders = mailboxIds.map(() => '?').join(', ');
    return await db
      .prepare(
        `SELECT mb.id AS mailbox_id, mb.address AS mailbox_address,
                mm.id AS mailbox_message_id, m.id AS message_id, m.subject,
                (SELECT address FROM message_addresses
                  WHERE message_id = m.id AND type = 'from' LIMIT 1) AS from_address,
                mm.created_at
         FROM mailbox_messages mm
         INNER JOIN messages m ON m.id = mm.message_id
         INNER JOIN mailboxes mb ON mb.id = mm.mailbox_id
         WHERE mm.mailbox_id IN (${placeholders}) AND mm.folder = 'inbox'
         ORDER BY mm.created_at DESC LIMIT 1`
      )
      .bind(...mailboxIds)
      .first<{
        mailbox_id: string;
        mailbox_address: string;
        mailbox_message_id: string;
        message_id: string;
        subject: string | null;
        from_address: string | null;
        created_at: string;
      }>();
  },
};
