import { generateUuidV7 } from '@mivra/domain';
import type { DnsRecord } from './cloudflare.js';

const ALL_MECHANISM = /^[+\-~?]?all$/i;

/** TXT contents may come back wrapped in double quotes. */
export function unquote(content: string): string {
  const trimmed = content.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}

export function isSpfRecord(content: string): boolean {
  return /^v=spf1(\s|$)/i.test(unquote(content));
}

/** include: mechanisms in an SPF record, e.g. ["include:_spf.mx.cloudflare.net"]. */
export function extractSpfIncludes(content: string): string[] {
  return unquote(content).split(/\s+/).filter((token) => /^include:/i.test(token));
}

/**
 * Adds `include:` mechanisms to an existing SPF record, keeping every existing
 * mechanism (e.g. include:freee.co.jp) and its order. New includes are placed
 * before the terminating `all`. Without an existing record a new one is built.
 */
export function mergeSpf(existing: string | undefined | null, includes: string[]): string {
  const wanted = includes.map((i) => (i.startsWith('include:') ? i : `include:${i}`));
  const tokens = existing && existing.trim() !== '' ? unquote(existing).split(/\s+/) : ['v=spf1', '~all'];
  if (tokens[0]?.toLowerCase() !== 'v=spf1') throw new Error(`Not an SPF record: ${existing}`);
  const present = new Set(tokens.map((t) => t.toLowerCase()));
  const additions: string[] = [];
  for (const include of wanted) {
    const key = include.toLowerCase();
    if (!present.has(key)) {
      present.add(key);
      additions.push(include);
    }
  }
  const allIndex = tokens.findIndex((t, i) => i > 0 && ALL_MECHANISM.test(t));
  if (allIndex === -1) return [...tokens, ...additions].join(' ');
  return [...tokens.slice(0, allIndex), ...additions, ...tokens.slice(allIndex)].join(' ');
}

export interface MxPlan {
  keep: DnsRecord[];
  remove: DnsRecord[];
}

export function isCloudflareMx(content: string): boolean {
  return /\.mx\.cloudflare\.net\.?$/i.test(content.trim());
}

/** Existing MX records that are not Cloudflare Email Routing ones are slated for deletion. */
export function planMxChange(records: DnsRecord[]): MxPlan {
  const mx = records.filter((r) => r.type.toUpperCase() === 'MX');
  return {
    keep: mx.filter((r) => isCloudflareMx(r.content)),
    remove: mx.filter((r) => !isCloudflareMx(r.content)),
  };
}

export interface SetupSqlInput {
  tenantName: string;
  domain: string;
  mailbox: string;
  quotaGb?: number;
  tenantId?: string;
  domainId?: string;
  mailboxId?: string;
  now?: Date;
}

export interface SetupSql {
  tenantId: string;
  domainId: string;
  mailboxId: string;
  sql: string;
}

export function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildSetupSql(input: SetupSqlInput): SetupSql {
  const quotaGb = input.quotaGb ?? 10;
  if (!(quotaGb > 0) || !Number.isFinite(quotaGb)) throw new Error('quotaGb must be a positive number');
  const domain = input.domain.toLowerCase();
  const mailbox = input.mailbox.toLowerCase();
  if (!mailbox.endsWith(`@${domain}`)) throw new Error(`Mailbox ${mailbox} does not belong to domain ${domain}`);
  const tenantId = input.tenantId ?? generateUuidV7();
  const domainId = input.domainId ?? generateUuidV7();
  const mailboxId = input.mailboxId ?? generateUuidV7();
  const ts = sqlString((input.now ?? new Date()).toISOString());
  const quotaBytes = Math.round(quotaGb * 1024 ** 3);
  const sql = [
    `INSERT INTO tenants (id, name, status, created_at, updated_at) VALUES (${sqlString(tenantId)}, ${sqlString(input.tenantName)}, 'active', ${ts}, ${ts});`,
    `INSERT INTO domains (id, tenant_id, domain, status, dkim_verified, dmarc_verified, created_at, updated_at) VALUES (${sqlString(domainId)}, ${sqlString(tenantId)}, ${sqlString(domain)}, 'verified', 0, 0, ${ts}, ${ts});`,
    `INSERT INTO mailboxes (id, tenant_id, domain_id, address, quota_bytes, used_bytes, status, created_at, updated_at) VALUES (${sqlString(mailboxId)}, ${sqlString(tenantId)}, ${sqlString(domainId)}, ${sqlString(mailbox)}, ${quotaBytes}, 0, 'active', ${ts}, ${ts});`,
  ].join('\n') + '\n';
  return { tenantId, domainId, mailboxId, sql };
}

/** Builds a DMARC record, keeping unrelated existing tags (pct, aspf, adkim, ...) and replacing p / rua. */
export function buildDmarc(existing: string | undefined | null, opts: { policy: string; rua?: string }): string {
  if (!['none', 'quarantine', 'reject'].includes(opts.policy)) throw new Error(`Invalid DMARC policy: ${opts.policy}`);
  const tags = new Map<string, string>();
  if (existing && existing.trim() !== '') {
    for (const part of unquote(existing).split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      tags.set(part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim());
    }
  }
  tags.delete('v');
  tags.set('p', opts.policy);
  if (opts.rua) tags.set('rua', opts.rua);
  return ['v=DMARC1', ...[...tags].map(([k, v]) => `${k}=${v}`)].join('; ');
}

export function recordKey(r: Pick<DnsRecord, 'type' | 'name' | 'content' | 'priority'>): string {
  return [r.type.toUpperCase(), r.name.toLowerCase(), unquote(r.content), r.priority ?? ''].join('|');
}

export interface RestorePlan {
  remove: DnsRecord[];
  create: DnsRecord[];
}

/** Diff between current records and the backed-up ones (same category). */
export function planRestore(current: DnsRecord[], backup: DnsRecord[]): RestorePlan {
  const currentKeys = new Set(current.map(recordKey));
  const backupKeys = new Set(backup.map(recordKey));
  return {
    remove: current.filter((r) => !backupKeys.has(recordKey(r))),
    create: backup.filter((r) => !currentKeys.has(recordKey(r))),
  };
}

/**
 * Email Routing's DNS setup may add its own SPF TXT, producing two SPF records (invalid, and it would
 * break include:freee.co.jp). Returns the SPF records that did not exist before, to be removed — but
 * only when an SPF record existed before (otherwise the new one is the only one and is kept).
 */
export function planSpfCleanup(before: DnsRecord[], after: DnsRecord[]): DnsRecord[] {
  if (before.length === 0) return [];
  const beforeIds = new Set(before.map((r) => r.id));
  return after.filter((r) => !beforeIds.has(r.id));
}
