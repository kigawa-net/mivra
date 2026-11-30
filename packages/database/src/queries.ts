import type {
  TenantRow,
  UserRow,
  DomainRow,
  MailboxRow,
  ImportRecordRow,
  MailboxMemberRow,
  MessageRow,
  MailboxMessageRow,
  MessageAddressRow,
  AttachmentRow,
  SendJobRow,
  DeliveryEventRow,
} from './schema.js';

/**
 * Type-safe query helper functions for Cloudflare D1 Database operations.
 */

export interface QueryResult<T> {
  results: T[];
  success: boolean;
  error?: string;
}

/**
 * Type definition for the queries object.
 */
export type Queries = {
  findTenantById: (db: D1Database, id: string) => Promise<TenantRow | null>;
  insertTenant: (db: D1Database, tenant: TenantRow) => Promise<void>;
  findUserByOidc: (db: D1Database, oidcIssuer: string, oidcSubject: string) => Promise<UserRow | null>;
  findUserById: (db: D1Database, id: string) => Promise<UserRow | null>;
  /** Fallback lookup for users provisioned before their Keycloak subject was known. */
  findUserByEmail: (db: D1Database, email: string) => Promise<UserRow | null>;
  updateUserOidc: (db: D1Database, userId: string, oidcIssuer: string, oidcSubject: string) => Promise<void>;
  insertUser: (db: D1Database, user: UserRow) => Promise<void>;
  findDomainByName: (db: D1Database, domain: string) => Promise<DomainRow | null>;
  findMailboxByAddress: (db: D1Database, address: string) => Promise<MailboxRow | null>;
  findMailboxById: (db: D1Database, id: string) => Promise<MailboxRow | null>;
  getMailboxesForUser: (db: D1Database, userId: string) => Promise<(MailboxRow & { member_role: MailboxMemberRow['role'] })[]>;
  verifyUserMailboxAccess: (db: D1Database, userId: string, mailboxId: string) => Promise<MailboxMemberRow['role'] | null>;
  listMailboxMessages: (db: D1Database, mailboxId: string, folder: string, limit?: number, beforeCreatedAt?: string) => Promise<(MailboxMessageRow & { subject: string | null; size_bytes: number; parse_status: MessageRow['parse_status'] })[]>;
  getMessageDetails: (db: D1Database, messageId: string) => Promise<{ message: MessageRow; addresses: MessageAddressRow[]; attachments: AttachmentRow[] } | null>;
  insertMessage: (db: D1Database, message: MessageRow) => Promise<void>;
  insertMailboxMessage: (db: D1Database, mailboxMessage: MailboxMessageRow) => Promise<void>;
  updateMessageParseStatus: (db: D1Database, messageId: string, status: MessageRow['parse_status'], subject?: string, sizeBytes?: number) => Promise<void>;
  findSendJobById: (db: D1Database, jobId: string) => Promise<SendJobRow | null>;
  findSendJobByClientRequestId: (db: D1Database, mailboxId: string, clientRequestId: string) => Promise<SendJobRow | null>;
  insertSendJob: (db: D1Database, job: SendJobRow) => Promise<void>;
  updateSendJobStatus: (db: D1Database, jobId: string, status: SendJobRow['status'], sesMessageId?: string | null, errorMessage?: string | null) => Promise<void>;
  insertDeliveryEvent: (db: D1Database, event: DeliveryEventRow) => Promise<void>;
  countMailboxMessages: (db: D1Database, mailboxId: string, folder: string) => Promise<number>;
  updateMailboxMessage: (db: D1Database, mailboxMessageId: string, updates: { is_read?: boolean; is_starred?: boolean; folder?: string; deleted_at?: string | null }) => Promise<void>;
  findMessageById: (db: D1Database, messageId: string, tenantId: string) => Promise<MessageRow | null>;
  findMessageAddresses: (db: D1Database, messageId: string) => Promise<MessageAddressRow[]>;
  findMessageAttachments: (db: D1Database, messageId: string) => Promise<AttachmentRow[]>;
  deleteMessage: (db: D1Database, tenantId: string, messageId: string) => Promise<void>;
  insertMessageAddress: (db: D1Database, address: MessageAddressRow) => Promise<void>;
  insertAttachment: (db: D1Database, attachment: AttachmentRow) => Promise<void>;

  listTenants: (
    db: D1Database,
    limit?: number,
    beforeCreatedAt?: string
  ) => Promise<TenantRow[]>;
  updateTenantStatus: (
    db: D1Database,
    tenantId: string,
    status: 'active' | 'suspended' | 'deleted'
  ) => Promise<void>;

  listUsers: (
    db: D1Database,
    tenantId?: string,
    limit?: number,
    beforeCreatedAt?: string
  ) => Promise<UserRow[]>;
  createUser: (
    db: D1Database,
    user: Omit<UserRow, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<string>;
  updateUserStatus: (
    db: D1Database,
    userId: string,
    status: 'active' | 'suspended' | 'deleted'
  ) => Promise<void>;
  deleteUser: (db: D1Database, userId: string) => Promise<void>;

  listDomains: (
    db: D1Database,
    tenantId: string,
    limit?: number,
    beforeCreatedAt?: string
  ) => Promise<DomainRow[]>;
  createDomain: (
    db: D1Database,
    domain: Omit<DomainRow, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<string>;
  updateDomainStatus: (
    db: D1Database,
    domainId: string,
    status: DomainRow['status']
  ) => Promise<void>;

  listMailboxes: (
    db: D1Database,
    tenantId: string,
    limit?: number,
    beforeCreatedAt?: string
  ) => Promise<MailboxRow[]>;
  updateMailboxStatus: (
    db: D1Database,
    mailboxId: string,
    status: 'active' | 'disabled'
  ) => Promise<void>;

  findImportRecord: (db: D1Database, tenantId: string, dedupKey: string) => Promise<ImportRecordRow | null>;
  /** Statements that atomically store an imported message (run with db.batch). */
  buildImportStatements: (db: D1Database, input: ImportMessageInput) => D1PreparedStatement[];
  /** Statements that undo buildImportStatements (compensation when a later step fails). */
  buildImportRollbackStatements: (db: D1Database, input: ImportMessageInput) => D1PreparedStatement[];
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

export const queries: Queries = {
  // Tenant queries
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
        'INSERT INTO users (id, oidc_issuer, oidc_subject, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        user.id,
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

  // Message & MailboxMessage queries
  async listMailboxMessages(
    db: D1Database,
    mailboxId: string,
    folder: string,
    limit = 50,
    beforeCreatedAt?: string
  ): Promise<
    (MailboxMessageRow & {
      subject: string | null;
      size_bytes: number;
      parse_status: MessageRow['parse_status'];
    })[]
  > {
    let sql = `
      SELECT mm.*, m.subject, m.size_bytes, m.parse_status
      FROM mailbox_messages mm
      INNER JOIN messages m ON m.id = mm.message_id
      WHERE mm.mailbox_id = ? AND mm.folder = ? AND mm.deleted_at IS NULL
    `;
    const params: (string | number)[] = [mailboxId, folder];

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
    await db
      .prepare(
        'INSERT INTO messages (id, tenant_id, r2_raw_key, message_id_header, subject, size_bytes, parse_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        message.id,
        message.tenant_id,
        message.r2_raw_key,
        message.message_id_header,
        message.subject,
        message.size_bytes,
        message.parse_status,
        message.created_at
      )
      .run();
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

  async insertSendJob(db: D1Database, job: SendJobRow): Promise<void> {
    await db
      .prepare(
        'INSERT INTO send_jobs (id, tenant_id, mailbox_id, client_request_id, status, ses_message_id, retry_count, error_message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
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
        job.created_at,
        job.updated_at
      )
      .run();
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

  async updateMailboxMessage(
    db: D1Database,
    mailboxMessageId: string,
    updates: {
      is_read?: boolean;
      is_starred?: boolean;
      folder?: string;
      deleted_at?: string | null;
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
        'SELECT * FROM messages WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL'
      )
      .bind(messageId, tenantId)
      .first<MessageRow>();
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
      .prepare('DELETE FROM messages WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL')
      .bind(messageId, tenantId)
      .run();
  },

  // MessageAddress queries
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

  // Admin: Tenant list
  async listTenants(
    db: D1Database,
    limit = 50,
    beforeCreatedAt?: string
  ): Promise<TenantRow[]> {
    let sql = 'SELECT * FROM tenants';
    const params: (string | number)[] = [];

    if (beforeCreatedAt) {
      sql += ' WHERE created_at < ?';
      params.push(beforeCreatedAt);
    }

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<TenantRow>();
    return res.results;
  },

  async updateTenantStatus(
    db: D1Database,
    tenantId: string,
    status: 'active' | 'suspended' | 'deleted'
  ): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, now, tenantId)
      .run();
  },

  // Admin: User list
  async listUsers(
    db: D1Database,
    tenantId?: string,
    limit = 50,
    beforeCreatedAt?: string
  ): Promise<UserRow[]> {
    let sql = 'SELECT * FROM users';
    const params: (string | number)[] = [];

    if (tenantId) {
      sql += ' WHERE tenant_id = ?';
      params.push(tenantId);
    }

    if (beforeCreatedAt) {
      if (tenantId) {
        sql += ' AND created_at < ?';
      } else {
        sql += ' WHERE created_at < ?';
      }
      params.push(beforeCreatedAt);
    }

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
        'INSERT INTO users (id, oidc_issuer, oidc_subject, email, name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(
        id,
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

  async updateUserStatus(
    db: D1Database,
    userId: string,
    status: 'active' | 'suspended' | 'deleted'
  ): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, now, userId)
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
    tenantId: string,
    limit = 50,
    beforeCreatedAt?: string
  ): Promise<DomainRow[]> {
    let sql = 'SELECT * FROM domains WHERE tenant_id = ?';
    const params: (string | number)[] = [tenantId];

    if (beforeCreatedAt) {
      sql += ' AND created_at < ?';
      params.push(beforeCreatedAt);
    }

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

  async updateDomainStatus(
    db: D1Database,
    domainId: string,
    status: DomainRow['status']
  ): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE domains SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, now, domainId)
      .run();
  },

  // Admin: Mailbox list
  async listMailboxes(
    db: D1Database,
    tenantId: string,
    limit = 50,
    beforeCreatedAt?: string
  ): Promise<MailboxRow[]> {
    let sql = 'SELECT * FROM mailboxes WHERE tenant_id = ?';
    const params: (string | number)[] = [tenantId];

    if (beforeCreatedAt) {
      sql += ' AND created_at < ?';
      params.push(beforeCreatedAt);
    }

    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(limit + 1);

    const res = await db.prepare(sql).bind(...params).all<MailboxRow>();
    return res.results;
  },

  async updateMailboxStatus(
    db: D1Database,
    mailboxId: string,
    status: 'active' | 'disabled'
  ): Promise<void> {
    const now = new Date().toISOString();
    await db
      .prepare('UPDATE mailboxes SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, now, mailboxId)
      .run();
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
};
