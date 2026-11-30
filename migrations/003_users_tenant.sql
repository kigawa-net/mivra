-- Users can belong to a tenant. platform_admin users are platform-wide and keep
-- tenant_id = NULL. Existing rows get NULL, which behaves exactly as before.
--
-- 2026-11-30: the admin API already documented GET /users?tenantId= and the
-- widget/tenant roles imply a tenant scope, but the column was missing, so the
-- filter produced "no such column: tenant_id" (500). Add it for real.
ALTER TABLE users ADD COLUMN tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_tenant ON users (tenant_id);
