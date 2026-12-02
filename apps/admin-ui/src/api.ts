export interface Page<T> { items: T[]; nextCursor: string | null; hasMore: boolean }
export type Status = 'active' | 'suspended' | 'deleted';
export interface Tenant { id: string; name: string; status: Status; created_at: string }
export interface User { id: string; tenant_id: string | null; email: string; name: string | null; role: string; status: Status; created_at: string }
export interface Domain { id: string; tenant_id: string; domain: string; status: 'pending' | 'verified' | 'failed' | 'disabled'; verification_token: string | null; dkim_verified: number; dmarc_verified: number; created_at: string }
export interface Mailbox { id: string; tenant_id: string; address: string; quota_bytes: number; used_bytes: number; status: 'active' | 'disabled'; created_at: string }
export interface MailboxMember { id: string; mailbox_id: string; user_id: string; role: 'owner' | 'member' | 'viewer'; created_at: string; email: string; name: string | null }
export interface UserMailbox { id: string; mailbox_id: string; user_id: string; role: 'owner' | 'member' | 'viewer'; created_at: string; address: string; mailbox_status: 'active' | 'disabled'; tenant_id: string }
export interface Alias { id: string; tenant_id: string; source_address: string; mailbox_id: string; created_at: string; mailbox_address: string }
export interface AuditLogEntry { id: string; actor_user_id: string; actor_email: string; action: string; target_id: string | null; created_at: string }
export interface Stats { tenants: number; users: number; suspendedUsers: number; domains: number; mailboxes: number; messages: number }
export interface R2SweepResult { scanned: number; deleted: number; kept: number; ignored: number; failed: number }
export interface TrashPurgeResult { retentionDays: number; deleted: number; messagesDeleted: number }

export const ROLES = ['platform_admin', 'tenant_admin', 'mailbox_owner', 'mailbox_member', 'viewer'] as const;

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function loginRedirectUrl(location: { pathname: string; search: string }): string {
  return `/auth/login?${new URLSearchParams({ returnTo: `${location.pathname}${location.search}` })}`;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) {
    window.location.assign(loginRedirectUrl(window.location));
    throw new ApiError(401, 'ログインが必要です');
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data === 'object' && data !== null && 'error' in data ? String((data as { error: unknown }).error) : `エラー (${response.status})`;
    throw new ApiError(response.status, message);
  }
  return data as T;
}

export function listPath(base: string, params: Record<string, string | undefined>, cursor?: string | null): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  if (cursor) query.set('before_cursor', cursor);
  const text = query.toString();
  return text ? `${base}?${text}` : base;
}
