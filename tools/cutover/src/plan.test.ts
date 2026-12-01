import { describe, expect, it } from 'vitest';
import { isUuidV7 } from '@mivra/domain';
import type { DnsRecord } from './cloudflare.js';
import {
  buildDmarc, buildSetupSql, extractSpfIncludes, mergeSpf, planMxChange, planRestore, planSpfCleanup,
} from './plan.js';

const rec = (over: Partial<DnsRecord>): DnsRecord => ({ id: 'x', type: 'MX', name: 'kigawa.net', content: '', ttl: 300, ...over });

describe('mergeSpf', () => {
  const current = 'v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp ~all';
  it('adds include before all and keeps freee', () => {
    expect(mergeSpf(current, ['amazonses.com'])).toBe(
      'v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp include:amazonses.com ~all');
  });
  it('is idempotent and case-insensitive', () => {
    const once = mergeSpf(current, ['amazonses.com']);
    expect(mergeSpf(once, ['include:AMAZONSES.com'])).toBe(once);
  });
  it('handles quoted content and a missing all', () => {
    expect(mergeSpf('"v=spf1 mx"', ['amazonses.com'])).toBe('v=spf1 mx include:amazonses.com');
  });
  it('creates a new record when none exists', () => {
    expect(mergeSpf(undefined, ['amazonses.com'])).toBe('v=spf1 include:amazonses.com ~all');
  });
  it('rejects non-SPF input', () => {
    expect(() => mergeSpf('hello', ['a.com'])).toThrow();
  });
});

describe('planMxChange', () => {
  it('removes non-Cloudflare MX and keeps Email Routing ones', () => {
    const sakura = rec({ id: '1', content: 'kigawa.sakura.ne.jp', priority: 0 });
    const cf = rec({ id: '2', content: 'route1.mx.cloudflare.net', priority: 17 });
    const txt = rec({ id: '3', type: 'TXT', content: 'v=spf1 ~all' });
    expect(planMxChange([sakura, cf, txt])).toEqual({ keep: [cf], remove: [sakura] });
  });
});

describe('planRestore / planSpfCleanup', () => {
  it('diffs current vs backup', () => {
    const old = rec({ id: 'a', content: 'kigawa.sakura.ne.jp', priority: 0 });
    const cf = rec({ id: 'b', content: 'route1.mx.cloudflare.net', priority: 17 });
    expect(planRestore([cf], [old])).toEqual({ remove: [cf], create: [old] });
    expect(planRestore([old], [{ ...old, id: 'z' }])).toEqual({ remove: [], create: [] });
  });
  it('removes only newly added SPF when one existed before', () => {
    const before = [rec({ id: '1', type: 'TXT', content: 'v=spf1 mx ~all' })];
    const added = rec({ id: '2', type: 'TXT', content: 'v=spf1 include:_spf.mx.cloudflare.net ~all' });
    expect(planSpfCleanup(before, [...before, added])).toEqual([added]);
    expect(planSpfCleanup([], [added])).toEqual([]);
  });
});

describe('extractSpfIncludes', () => {
  it('extracts include mechanisms and ignores the rest', () => {
    expect(extractSpfIncludes('"v=spf1 mx include:_spf.mx.cloudflare.net include:freee.co.jp ~all"'))
      .toEqual(['include:_spf.mx.cloudflare.net', 'include:freee.co.jp']);
    expect(extractSpfIncludes('v=spf1 ~all')).toEqual([]);
  });
  it('merges the Email Routing include into an existing record', () => {
    const existing = 'v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp ~all';
    const routing = 'v=spf1 include:_spf.mx.cloudflare.net ~all';
    expect(mergeSpf(existing, extractSpfIncludes(routing))).toBe(
      'v=spf1 a:www2160.sakura.ne.jp mx include:freee.co.jp include:_spf.mx.cloudflare.net ~all');
  });
});

describe('buildDmarc', () => {
  it('replaces p and adds rua while keeping other tags', () => {
    expect(buildDmarc('v=DMARC1; p=quarantine; aspf=r; adkim=r', { policy: 'none', rua: 'mailto:postmaster@kigawa.net' }))
      .toBe('v=DMARC1; p=none; aspf=r; adkim=r; rua=mailto:postmaster@kigawa.net');
  });
  it('rejects an invalid policy', () => {
    expect(() => buildDmarc(undefined, { policy: 'bogus' })).toThrow();
  });
});

describe('buildSetupSql', () => {
  const fixed = { tenantId: 't1', domainId: 'd1', mailboxId: 'm1', now: new Date('2026-01-02T03:04:05.000Z') };
  it('generates inserts for tenant, domain, mailbox', () => {
    const { sql } = buildSetupSql({ tenantName: "ki'gawa", domain: 'kigawa.net', mailbox: 'Me@kigawa.net', quotaGb: 10, ...fixed });
    expect(sql).toContain("INSERT INTO tenants (id, name, status, created_at, updated_at) VALUES ('t1', 'ki''gawa', 'active'");
    expect(sql).toContain("INSERT INTO domains (id, tenant_id, domain, status");
    expect(sql).toContain("'m1', 't1', 'd1', 'me@kigawa.net', 10737418240, 0, 'active'");
  });
  it('generates UUIDv7 ids by default', () => {
    const r = buildSetupSql({ tenantName: 'k', domain: 'kigawa.net', mailbox: 'me@kigawa.net' });
    expect([r.tenantId, r.domainId, r.mailboxId].every(isUuidV7)).toBe(true);
  });
  it('rejects a mailbox outside the domain', () => {
    expect(() => buildSetupSql({ tenantName: 'k', domain: 'kigawa.net', mailbox: 'me@evil.com' })).toThrow();
  });
});
