export interface User { id: string; email: string; name: string | null; role: string; signature?: string | null }
export interface Mailbox { id: string; address: string; member_role: 'owner' | 'member' | 'viewer' | null; used_bytes: number; quota_bytes: number }
export interface Mail { id: string; message_id: string; subject: string | null; is_read: number; is_starred: number; from_address: string | null; created_at: string; attachment_count?: number; snoozed_until?: string | null; label_ids?: string | null }
export interface MailboxAlias { id: string; source_address: string; created_at: string }
export interface Label { id: string; name: string; color: string; message_count?: number }
export interface MailFilter { id: string; field: 'from' | 'to' | 'subject'; value: string; label_id: string | null; move_to: 'inbox' | 'archive' | 'junk' | null; is_starred: number; is_read: number; enabled: number; created_at: string }
export interface ScheduledSend { id: string; scheduled_at: string; subject: string | null; recipients: string | null }
export interface Page<T> { items: T[]; hasMore: boolean; nextCursor: string | null }
export interface MessageDetails {
  message: { id: string; subject: string | null; created_at: string; message_id_header: string | null; thread_key?: string | null; in_reply_to?: string | null };
  addresses: { id: string; type: string; address: string; display_name: string | null }[];
  attachments: { id: string; filename: string; size_bytes: number; content_type?: string; content_id: string | null; is_inline: number }[];
}
export interface Contact { id: string; email: string; name: string | null }
export interface SendAttachment { filename: string; contentType: string; data: string }
export interface SendMail { mailboxId: string; from?: string; to: string[]; cc: string[]; bcc?: string[]; subject: string; text: string; html?: string; scheduledAt?: string; clientRequestId: string; draftMailboxMessageId?: string; inReplyTo?: string; attachments?: SendAttachment[] }
export interface AutoReplySettings { enabled: boolean; subject: string; body: string }
export interface WorkflowToken {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}
/** The plaintext token is returned once, at creation time. */
export interface WorkflowTokenCreated extends WorkflowToken {
  token: string;
}
export interface WorkflowWebhook {
  id: string;
  mailboxId: string;
  url: string;
  events: string[];
  enabled: boolean;
  hasSecret: boolean;
  description: string | null;
  failureCount: number;
  lastDeliveryAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface WorkflowDelivery {
  id: string;
  event: string;
  statusCode: number;
  attempt: number;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
}
/** Result of the manual "send a test" action. */
export interface WorkflowTestResult {
  ok: boolean;
  statusCode: number;
  error: string | null;
  durationMs: number;
  recorded: boolean;
  note: string;
  /** Event the test payload carried (the subscription's first event). */
  event?: string;
}
export interface DraftMail { from?: string; to: string[]; cc: string[]; bcc?: string[]; subject: string; text: string; html?: string; attachments?: SendAttachment[]; inReplyTo?: string | null }
export interface PushKeys { p256dh: string; auth: string }
export interface LatestPushMessage {
  mailbox_id: string;
  mailbox_address: string;
  mailbox_message_id: string;
  message_id: string;
  subject: string | null;
  from_address: string | null;
  created_at: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1${path}`, { ...init, credentials: 'include' });
  if (response.status === 401) window.dispatchEvent(new Event('mivra:unauthorized'));
  const result = await response.json() as { success: boolean; data: T; error?: { message: string } };
  if (!response.ok || !result.success) throw new ApiError(response.status, result.error?.message ?? 'リクエストに失敗しました。');
  return result.data;
}

export const api = {
  me: () => request<User>('/me'),
  mailboxes: (signal?: AbortSignal) => request<Mailbox[]>('/mailboxes', { signal }),
  aliases: (mailboxId: string, signal?: AbortSignal) => request<MailboxAlias[]>(`/mailboxes/${encodeURIComponent(mailboxId)}/aliases`, { signal }),
  updateMe: (signature: string | null) => request<{ signature: string | null }>('/me', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature }),
  }),
  contacts: (signal?: AbortSignal) => request<Contact[]>('/contacts', { signal }),
  addContact: (email: string, name: string | null) => request<{ id: string }>('/contacts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }),
  }),
  updateContact: (id: string, patch: { email?: string; name?: string | null }) =>
    request<{ id: string }>(`/contacts/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }),
  deleteContact: (id: string) => request<{ id: string }>(`/contacts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  suggestContacts: (id: string, q: string, signal?: AbortSignal) =>
    request<{ address: string; display_name: string | null }[]>(`/mailboxes/${encodeURIComponent(id)}/contacts?q=${encodeURIComponent(q)}`, { signal }),
  counts: (id: string, signal?: AbortSignal) => request<Record<string, number>>(`/mailboxes/${encodeURIComponent(id)}/counts`, { signal }),
  scheduled: (id: string, signal?: AbortSignal) => request<{ items: ScheduledSend[] }>(`/mailboxes/${encodeURIComponent(id)}/scheduled`, { signal }),
  labels: (id: string, signal?: AbortSignal) => request<{ items: Label[] }>(`/mailboxes/${encodeURIComponent(id)}/labels`, { signal }),
  createLabel: (id: string, name: string, color: string) => request<Label>(`/mailboxes/${encodeURIComponent(id)}/labels`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, color }),
  }),
  deleteLabel: (id: string, labelId: string) =>
    request<{ id: string }>(`/mailboxes/${encodeURIComponent(id)}/labels/${encodeURIComponent(labelId)}`, { method: 'DELETE' }),
  updateLabel: (id: string, labelId: string, patch: { name?: string; color?: string }) =>
    request<{ id: string; name?: string; color?: string }>(`/mailboxes/${encodeURIComponent(id)}/labels/${encodeURIComponent(labelId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }),
  setMessageLabels: (id: string, messageRowId: string, labelIds: string[]) =>
    request<{ id: string; labelIds: string[] }>(`/mailboxes/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageRowId)}/labels`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelIds }),
    }),
  filters: (id: string, signal?: AbortSignal) => request<{ items: MailFilter[] }>(`/mailboxes/${encodeURIComponent(id)}/filters`, { signal }),
  createFilter: (id: string, filter: Pick<MailFilter, 'field' | 'value' | 'label_id' | 'move_to' | 'is_starred' | 'is_read'>) =>
    request<{ id: string }>(`/mailboxes/${encodeURIComponent(id)}/filters`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(filter),
    }),
  updateFilter: (id: string, filterId: string, patch: {
    field?: MailFilter['field'];
    value?: string;
    label_id?: string | null;
    move_to?: MailFilter['move_to'];
    is_starred?: number;
    is_read?: number;
    enabled?: number;
  }) => request<{ id: string }>(`/mailboxes/${encodeURIComponent(id)}/filters/${encodeURIComponent(filterId)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }),
  deleteFilter: (id: string, filterId: string) =>
    request<{ id: string }>(`/mailboxes/${encodeURIComponent(id)}/filters/${encodeURIComponent(filterId)}`, { method: 'DELETE' }),

  // Workflow integrations (n8n / Zapier / Make).
  workflowTokens: (signal?: AbortSignal) => request<{ items: WorkflowToken[] }>('/workflow/tokens', { signal }),
  createWorkflowToken: (name: string) => request<WorkflowTokenCreated>('/workflow/tokens', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  }),
  deleteWorkflowToken: (tokenId: string) =>
    request<{ id: string; deleted: boolean }>(`/workflow/tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' }),
  webhooks: (id: string, signal?: AbortSignal) =>
    request<{ items: WorkflowWebhook[] }>(`/mailboxes/${encodeURIComponent(id)}/webhooks`, { signal }),
  createWebhook: (id: string, body: { url: string; events?: string[]; secret?: string | null; description?: string | null }) =>
    request<WorkflowWebhook>(`/mailboxes/${encodeURIComponent(id)}/webhooks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  updateWebhook: (id: string, webhookId: string, patch: { url?: string; events?: string[]; secret?: string | null; enabled?: boolean; description?: string | null }) =>
    request<WorkflowWebhook>(`/mailboxes/${encodeURIComponent(id)}/webhooks/${encodeURIComponent(webhookId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }),
  deleteWebhook: (id: string, webhookId: string) =>
    request<{ id: string; deleted: boolean }>(`/mailboxes/${encodeURIComponent(id)}/webhooks/${encodeURIComponent(webhookId)}`, { method: 'DELETE' }),
  testWebhook: (id: string, webhookId: string) =>
    request<WorkflowTestResult>(`/mailboxes/${encodeURIComponent(id)}/webhooks/${encodeURIComponent(webhookId)}/test`, { method: 'POST' }),
  webhookDeliveries: (id: string, webhookId: string, signal?: AbortSignal) =>
    request<{ items: WorkflowDelivery[] }>(`/mailboxes/${encodeURIComponent(id)}/webhooks/${encodeURIComponent(webhookId)}/deliveries`, { signal }),
  readAll: (id: string, folder: string) => request<{ folder: string }>(`/mailboxes/${encodeURIComponent(id)}/read-all`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder }),
  }),
  messages: (id: string, folder: string, options: {
    before?: string;
    signal?: AbortSignal;
    q?: string;
    label?: string;
    unreadOnly?: boolean;
    starredOnly?: boolean;
    hasAttachmentOnly?: boolean;
    after?: string;
    until?: string;
  } = {}) => {
    const params = new URLSearchParams({ folder, limit: '50' });
    // The current API's `before` parameter expects the last row's timestamp.
    if (options.before) params.set('before', options.before);
    // A non-empty q searches every folder by subject.
    if (options.q) params.set('q', options.q);
    if (options.label) params.set('label', options.label);
    if (options.unreadOnly) params.set('unread', '1');
    if (options.starredOnly) params.set('starred', '1');
    if (options.hasAttachmentOnly) params.set('has_attachment', '1');
    if (options.after) params.set('after', options.after);
    if (options.until) params.set('until', options.until);
    return request<Page<Mail>>(`/mailboxes/${encodeURIComponent(id)}/messages?${params}`, { signal: options.signal });
  },
  thread: (id: string, signal?: AbortSignal) =>
    request<{ id: string; subject: string | null; created_at: string; from_address: string | null }[]>(`/messages/${encodeURIComponent(id)}/thread`, { signal }),
  details: (id: string, signal?: AbortSignal) => request<MessageDetails>(`/messages/${encodeURIComponent(id)}`, { signal }),
  body: (id: string, format: 'text' | 'html' = 'text', signal?: AbortSignal) =>
    request<{ content: string }>(`/messages/${encodeURIComponent(id)}/body?format=${format}`, { signal }),
  headers: (id: string, signal?: AbortSignal) =>
    request<{ headers: string }>(`/messages/${encodeURIComponent(id)}/headers`, { signal }),
  attachment: async (messageId: string, attachmentId: string): Promise<Blob> => {
    const response = await fetch(`/api/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`, { credentials: 'include' });
    if (response.status === 401) window.dispatchEvent(new Event('mivra:unauthorized'));
    if (!response.ok) throw new ApiError(response.status, '添付ファイルを取得できませんでした。');
    return response.blob();
  },
  emptyTrash: (mailboxId: string) =>
    request<{ deleted: number; remaining: number }>(`/mailboxes/${encodeURIComponent(mailboxId)}/trash/empty`, { method: 'POST' }),
  deleteMessage: (mailboxId: string, id: string) =>
    request<{ id: string }>(`/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateMessage: (mailboxId: string, id: string, patch: { is_read?: number; is_starred?: number; folder?: string; snoozed_until?: string | null }) =>
    request<{ id: string }>(`/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }),
  bulkUpdateRead: (mailboxId: string, ids: string[], isRead: boolean) =>
    request<{ updated: number }>(`/mailboxes/${encodeURIComponent(mailboxId)}/messages`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, is_read: isRead ? 1 : 0 }),
    }),
  autoReply: (mailboxId: string, signal?: AbortSignal) =>
    request<AutoReplySettings>(`/mailboxes/${encodeURIComponent(mailboxId)}/auto-reply`, { signal }),
  updateAutoReply: (mailboxId: string, settings: AutoReplySettings) =>
    request<AutoReplySettings>(`/mailboxes/${encodeURIComponent(mailboxId)}/auto-reply`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
    }),
  createDraft: (mailboxId: string, draft: DraftMail) =>
    request<{ id: string; mailboxMessageId: string }>(`/mailboxes/${encodeURIComponent(mailboxId)}/drafts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
    }),
  updateDraft: (mailboxId: string, mailboxMessageId: string, draft: DraftMail) =>
    request<{ id: string; mailboxMessageId: string }>(`/mailboxes/${encodeURIComponent(mailboxId)}/drafts/${encodeURIComponent(mailboxMessageId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
    }),
  send: (mail: SendMail) => request<{ sendJobId: string; status: string; undoSeconds?: number; scheduledAt?: string }>('/messages/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mail),
  }),
  cancelSend: (sendJobId: string) => request<{ sendJobId: string; cancelled: boolean }>(`/messages/send/${encodeURIComponent(sendJobId)}/cancel`, {
    method: 'POST',
  }),
  vapidPublicKey: () => request<{ publicKey: string | null }>('/push/vapid-public-key'),
  subscribePush: (endpoint: string, keys: PushKeys) => request<{ id: string }>('/push/subscriptions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint, keys }),
  }),
  unsubscribePush: (endpoint: string) => request<{ deleted: boolean }>('/push/subscriptions', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint }),
  }),
  latestPush: () => request<{ latest: LatestPushMessage | null }>('/push/latest'),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
};
