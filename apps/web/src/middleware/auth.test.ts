import { afterEach, describe, expect, it, vi } from 'vitest';
import { queries } from '@mivra/database';
import { createSessionToken } from '@mivra/auth';
import { generateToken, generateTokenWithHash } from '@mivra/workflow';
import { requireAuth, isWorkflowSession } from './auth.js';

afterEach(() => vi.restoreAllMocks());

const cookieName = 'mivra_session';
const secret = 'test-session-secret-key-1234567890';

const activeTenant = {
  id: 'tenant-a', name: 'Acme', status: 'active' as const,
  created_at: '', updated_at: '',
};

describe('requireAuth', () => {
  it('still accepts a valid session cookie when tokens are enabled', async () => {
    const cookie = await createSessionToken(
      { userId: 'u-1', email: 'a@example.com', role: 'mailbox_owner', tenantId: 'tenant-a' },
      secret
    );
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Cookie: `${cookieName}=${cookie}` },
    });
    const session = await requireAuth(request, cookieName, secret, {
      db: {} as D1Database, allowWorkflowToken: true,
    });
    expect(session.userId).toBe('u-1');
    expect(isWorkflowSession(session)).toBe(false);
  });

  it('rejects a request with neither cookie nor token', async () => {
    const request = new Request('https://mail.example.com/api/v1/me');
    await expect(
      requireAuth(request, cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true })
    ).rejects.toThrow(/Session cookie/);
  });

  it('ignores a bearer token when the caller does not opt in', async () => {
    const token = generateToken();
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    await expect(requireAuth(request, cookieName, secret)).rejects.toThrow(/Session cookie/);
  });

  it('borrows the issuer identity from a known workflow token', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-1', last_used_at: null,
      expires_at: null, created_at: '',
    });
    vi.spyOn(queries, 'findTenantById').mockResolvedValue(activeTenant);
    vi.spyOn(queries, 'findUserById').mockResolvedValue({
      id: 'user-1', tenant_id: 'tenant-a', oidc_issuer: 'iss', oidc_subject: 'sub',
      email: 'admin@example.com', name: 'Admin', role: 'tenant_admin', status: 'active',
      created_at: '', updated_at: '',
    });
    const touch = vi.spyOn(queries, 'touchWorkflowToken').mockResolvedValue(undefined);

    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${generated.token}` },
    });
    const session = await requireAuth(request, cookieName, secret, {
      db: {} as D1Database, allowWorkflowToken: true,
    });

    expect(session.role).toBe('tenant_admin');
    expect(session.tenantId).toBe('tenant-a');
    expect(session.userId).toBe('user-1');
    expect(session.email).toBe('admin@example.com');
    expect(isWorkflowSession(session)).toBe(true);
    expect(touch).toHaveBeenCalledWith(expect.anything(), 'tok-1', expect.any(String));
  });

  it('does not grant more than the issuer has (a viewer stays a viewer)', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-2', last_used_at: null,
      expires_at: null, created_at: '',
    });
    vi.spyOn(queries, 'findTenantById').mockResolvedValue(activeTenant);
    vi.spyOn(queries, 'findUserById').mockResolvedValue({
      id: 'user-2', tenant_id: 'tenant-a', oidc_issuer: 'iss', oidc_subject: 'sub',
      email: 'viewer@example.com', name: null, role: 'viewer', status: 'active',
      created_at: '', updated_at: '',
    });
    vi.spyOn(queries, 'touchWorkflowToken').mockResolvedValue(undefined);

    const session = await requireAuth(
      new Request('https://mail.example.com/api/v1/me', {
        headers: { Authorization: `Bearer ${generated.token}` },
      }),
      cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true }
    );
    expect(session.role).toBe('viewer');
  });

  it('rejects a token whose owner was deactivated', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-1', last_used_at: null,
      expires_at: null, created_at: '',
    });
    vi.spyOn(queries, 'findTenantById').mockResolvedValue(activeTenant);
    vi.spyOn(queries, 'findUserById').mockResolvedValue({
      id: 'user-1', tenant_id: 'tenant-a', oidc_issuer: 'iss', oidc_subject: 'sub',
      email: 'admin@example.com', name: null, role: 'tenant_admin', status: 'deleted',
      created_at: '', updated_at: '',
    });
    await expect(
      requireAuth(
        new Request('https://mail.example.com/api/v1/me', {
          headers: { Authorization: `Bearer ${generated.token}` },
        }),
        cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true }
      )
    ).rejects.toThrow(/no longer active/);
  });

  it('rejects an unknown token', async () => {
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue(null);
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${generateToken()}` },
    });
    await expect(
      requireAuth(request, cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true })
    ).rejects.toThrow(/invalid/);
  });

  it('rejects an expired token', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-1', last_used_at: null,
      expires_at: new Date(Date.now() - 1000).toISOString(), created_at: '',
    });
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${generated.token}` },
    });
    await expect(
      requireAuth(request, cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true })
    ).rejects.toThrow(/expired/);
  });

  it('rejects a token whose tenant is suspended', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-1', last_used_at: null,
      expires_at: null, created_at: '',
    });
    vi.spyOn(queries, 'findTenantById').mockResolvedValue({ ...activeTenant, status: 'suspended' });
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${generated.token}` },
    });
    await expect(
      requireAuth(request, cookieName, secret, { db: {} as D1Database, allowWorkflowToken: true })
    ).rejects.toThrow(/suspended/);
  });

  it('never fails a request just because usage stamping failed', async () => {
    const generated = await generateTokenWithHash();
    vi.spyOn(queries, 'findWorkflowTokenByHash').mockResolvedValue({
      id: 'tok-1', tenant_id: 'tenant-a', name: 'n8n', prefix: generated.prefix,
      token_hash: generated.hash, created_by: 'user-1', last_used_at: null,
      expires_at: null, created_at: '',
    });
    vi.spyOn(queries, 'findTenantById').mockResolvedValue(activeTenant);
    vi.spyOn(queries, 'findUserById').mockResolvedValue({
      id: 'user-1', tenant_id: 'tenant-a', oidc_issuer: 'iss', oidc_subject: 'sub',
      email: 'admin@example.com', name: null, role: 'tenant_admin', status: 'active',
      created_at: '', updated_at: '',
    });
    vi.spyOn(queries, 'touchWorkflowToken').mockRejectedValue(new Error('d1 busy'));
    const request = new Request('https://mail.example.com/api/v1/me', {
      headers: { Authorization: `Bearer ${generated.token}` },
    });
    const session = await requireAuth(request, cookieName, secret, {
      db: {} as D1Database, allowWorkflowToken: true,
    });
    expect(session.tenantId).toBe('tenant-a');
  });
});
