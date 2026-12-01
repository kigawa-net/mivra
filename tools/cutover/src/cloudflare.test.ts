import { describe, expect, it, vi } from 'vitest';
import {
  CloudflareApiError, createDnsRecord, createEmailRoutingDns, deleteDnsRecord, disableCatchAll, enableEmailRouting,
  getEmailRoutingDns, listDnsRecords, resolveZoneId, setCatchAllWorker, updateDnsRecord,
} from './cloudflare.js';

const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result }), { status: 200 });
function setup(result: unknown = {}) {
  const fetchImpl = vi.fn().mockResolvedValue(ok(result));
  return { fetchImpl, client: { token: 'secret-token', fetchImpl: fetchImpl as unknown as typeof fetch } };
}
const call = (f: ReturnType<typeof setup>['fetchImpl']) => {
  const [url, init] = f.mock.calls[0];
  return { url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers };
};
const BASE = 'https://api.cloudflare.com/client/v4';

describe('cloudflare client', () => {
  it('resolves zone id with bearer auth', async () => {
    const { fetchImpl, client } = setup([{ id: 'z1', name: 'kigawa.net' }]);
    expect(await resolveZoneId(client, 'kigawa.net')).toBe('z1');
    const c = call(fetchImpl);
    expect(c.url).toBe(`${BASE}/zones?name=kigawa.net`);
    expect(c.method).toBe('GET');
    expect(c.headers.Authorization).toBe('Bearer secret-token');
  });

  it('throws when the zone is missing', async () => {
    const { client } = setup([]);
    await expect(resolveZoneId(client, 'nope.example')).rejects.toThrow(/zone not found/);
  });

  it('lists with filters', async () => {
    const { fetchImpl, client } = setup([]);
    await listDnsRecords(client, 'z1', { type: 'TXT', name: '_dmarc.kigawa.net' });
    expect(call(fetchImpl).url).toBe(`${BASE}/zones/z1/dns_records?type=TXT&name=_dmarc.kigawa.net&per_page=100`);
  });

  it('create / update / delete DNS records', async () => {
    const rec = { type: 'TXT', name: 'kigawa.net', content: 'v=spf1 ~all', ttl: 300 };
    let s = setup(); await createDnsRecord(s.client, 'z1', rec);
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/dns_records`, method: 'POST', body: rec });
    s = setup(); await updateDnsRecord(s.client, 'z1', 'r1', rec);
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/dns_records/r1`, method: 'PUT', body: rec });
    s = setup(); await deleteDnsRecord(s.client, 'z1', 'r1');
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/dns_records/r1`, method: 'DELETE' });
  });

  it('email routing enable / dns', async () => {
    let s = setup(); await enableEmailRouting(s.client, 'z1');
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/email/routing/enable`, method: 'POST' });
    s = setup(); await createEmailRoutingDns(s.client, 'z1');
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/email/routing/dns`, method: 'POST' });
    s = setup({ record: [{ type: 'MX' }], errors: [] });
    expect(await getEmailRoutingDns(s.client, 'z1')).toEqual({ records: [{ type: 'MX' }], errors: [] });
    expect(call(s.fetchImpl)).toMatchObject({ url: `${BASE}/zones/z1/email/routing/dns`, method: 'GET' });
  });

  it('sets and disables the catch-all rule', async () => {
    let s = setup(); await setCatchAllWorker(s.client, 'z1', 'mivra-receiver-production');
    expect(call(s.fetchImpl)).toMatchObject({
      url: `${BASE}/zones/z1/email/routing/rules/catch_all`, method: 'PUT',
      body: { actions: [{ type: 'worker', value: ['mivra-receiver-production'] }], enabled: true, matchers: [{ type: 'all' }] },
    });
    s = setup(); await disableCatchAll(s.client, 'z1');
    expect(call(s.fetchImpl).body).toMatchObject({ enabled: false, matchers: [{ type: 'all' }] });
  });

  it('includes status and body in errors, never the token', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"errors":[{"message":"denied"}]}', { status: 403 }));
    const err = await resolveZoneId({ token: 'secret-token', fetchImpl: fetchImpl as unknown as typeof fetch }, 'a.b')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudflareApiError);
    expect((err as Error).message).toContain('403');
    expect((err as Error).message).toContain('denied');
    expect((err as Error).message).not.toContain('secret-token');
  });

  it('treats success:false as failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"success":false,"errors":[]}', { status: 200 }));
    await expect(resolveZoneId({ token: 't', fetchImpl: fetchImpl as unknown as typeof fetch }, 'a.b')).rejects.toThrow(CloudflareApiError);
  });
});
