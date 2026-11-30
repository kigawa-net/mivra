import { describe, expect, it } from 'vitest';
import { canAccessTenant } from './roles.js';

describe('canAccessTenant', () => {
  it('lets platform_admin cross tenants', () => {
    expect(canAccessTenant('platform_admin', undefined, 'tenant-b')).toBe(true);
    expect(canAccessTenant('platform_admin', 'tenant-a', 'tenant-b')).toBe(true);
  });

  it('requires the tenant claim to match for other roles', () => {
    expect(canAccessTenant('tenant_admin', 'tenant-a', 'tenant-a')).toBe(true);
    expect(canAccessTenant('tenant_admin', 'tenant-a', 'tenant-b')).toBe(false);
    expect(canAccessTenant('mailbox_member', 'tenant-a', 'tenant-b')).toBe(false);
    expect(canAccessTenant('viewer', 'tenant-a', 'tenant-a')).toBe(true);
  });

  it('denies a session without a tenant claim', () => {
    for (const role of ['tenant_admin', 'mailbox_owner', 'mailbox_member', 'viewer'] as const) {
      expect(canAccessTenant(role, undefined, 'tenant-a')).toBe(false);
    }
  });
});
