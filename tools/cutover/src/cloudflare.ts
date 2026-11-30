const DEFAULT_BASE_URL = 'https://api.cloudflare.com/client/v4';

export interface CloudflareClient {
  token: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface DnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
  priority?: number;
  comment?: string | null;
}

/** Fields accepted when creating/updating a record (no id). */
export type DnsRecordInput = Omit<DnsRecord, 'id'>;

export interface DnsRecordFilter {
  type?: string;
  name?: string;
  content?: string;
}

export interface EmailRoutingSettings {
  enabled?: boolean;
  status?: string;
  name?: string;
  [key: string]: unknown;
}

export interface EmailRoutingDns {
  records: Array<Record<string, unknown>>;
  errors: Array<Record<string, unknown>>;
}

export interface CatchAllRule {
  enabled?: boolean;
  actions?: Array<{ type: string; value?: string[] }>;
  matchers?: Array<{ type: string }>;
  [key: string]: unknown;
}

/** Thrown for any non-2xx response or `success: false` envelope. Never contains the token. */
export class CloudflareApiError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Cloudflare API ${method} ${path} failed: HTTP ${status}: ${body}`);
    this.name = 'CloudflareApiError';
  }
}

interface Envelope<T> {
  success?: boolean;
  result?: T;
}

async function request<T>(
  client: CloudflareClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const fetchImpl = client.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${client.token}`,
    Accept: 'application/json',
  };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetchImpl(`${client.baseUrl ?? DEFAULT_BASE_URL}${path}`, init);
  const text = await response.text();
  if (!response.ok) throw new CloudflareApiError(method, path, response.status, text);
  let parsed: Envelope<T>;
  try {
    parsed = JSON.parse(text) as Envelope<T>;
  } catch {
    throw new CloudflareApiError(method, path, response.status, text);
  }
  if (parsed.success === false) throw new CloudflareApiError(method, path, response.status, text);
  return parsed.result as T;
}

export async function resolveZoneId(client: CloudflareClient, domain: string): Promise<string> {
  const zones = await request<Array<{ id: string; name: string }>>(
    client, 'GET', `/zones?name=${encodeURIComponent(domain)}`,
  );
  const zone = zones.find((z) => z.name === domain);
  if (!zone) throw new Error(`Cloudflare zone not found for domain: ${domain}`);
  return zone.id;
}

export function listDnsRecords(
  client: CloudflareClient, zoneId: string, filter: DnsRecordFilter = {},
): Promise<DnsRecord[]> {
  const query = new URLSearchParams();
  if (filter.type) query.set('type', filter.type);
  if (filter.name) query.set('name', filter.name);
  if (filter.content) query.set('content', filter.content);
  query.set('per_page', '100');
  return request<DnsRecord[]>(client, 'GET', `/zones/${zoneId}/dns_records?${query.toString()}`);
}

export function createDnsRecord(client: CloudflareClient, zoneId: string, record: DnsRecordInput): Promise<DnsRecord> {
  return request<DnsRecord>(client, 'POST', `/zones/${zoneId}/dns_records`, record);
}

export function updateDnsRecord(
  client: CloudflareClient, zoneId: string, recordId: string, record: DnsRecordInput,
): Promise<DnsRecord> {
  return request<DnsRecord>(client, 'PUT', `/zones/${zoneId}/dns_records/${recordId}`, record);
}

export async function deleteDnsRecord(client: CloudflareClient, zoneId: string, recordId: string): Promise<void> {
  await request<unknown>(client, 'DELETE', `/zones/${zoneId}/dns_records/${recordId}`);
}

export function getEmailRouting(client: CloudflareClient, zoneId: string): Promise<EmailRoutingSettings> {
  return request<EmailRoutingSettings>(client, 'GET', `/zones/${zoneId}/email/routing`);
}

export function enableEmailRouting(client: CloudflareClient, zoneId: string): Promise<EmailRoutingSettings> {
  return request<EmailRoutingSettings>(client, 'POST', `/zones/${zoneId}/email/routing/enable`, {});
}

/** GET: current DNS requirements/status of Email Routing. */
export async function getEmailRoutingDns(client: CloudflareClient, zoneId: string): Promise<EmailRoutingDns> {
  const result = await request<unknown>(client, 'GET', `/zones/${zoneId}/email/routing/dns`);
  return normalizeEmailRoutingDns(result);
}

/** POST: creates the MX/SPF records Email Routing needs. */
export async function createEmailRoutingDns(client: CloudflareClient, zoneId: string): Promise<EmailRoutingDns> {
  const result = await request<unknown>(client, 'POST', `/zones/${zoneId}/email/routing/dns`, {});
  return normalizeEmailRoutingDns(result);
}

function normalizeEmailRoutingDns(result: unknown): EmailRoutingDns {
  if (Array.isArray(result)) return { records: result as EmailRoutingDns['records'], errors: [] };
  const obj = (result ?? {}) as { record?: unknown; records?: unknown; errors?: unknown };
  const records = Array.isArray(obj.record) ? obj.record : Array.isArray(obj.records) ? obj.records : [];
  const errors = Array.isArray(obj.errors) ? obj.errors : [];
  return { records: records as EmailRoutingDns['records'], errors: errors as EmailRoutingDns['errors'] };
}

export function getCatchAll(client: CloudflareClient, zoneId: string): Promise<CatchAllRule> {
  return request<CatchAllRule>(client, 'GET', `/zones/${zoneId}/email/routing/rules/catch_all`);
}

export function setCatchAllWorker(client: CloudflareClient, zoneId: string, worker: string): Promise<CatchAllRule> {
  return request<CatchAllRule>(client, 'PUT', `/zones/${zoneId}/email/routing/rules/catch_all`, {
    actions: [{ type: 'worker', value: [worker] }],
    enabled: true,
    matchers: [{ type: 'all' }],
  });
}

/** Disables catch-all (Cloudflare then applies its default behaviour: drop). */
export function disableCatchAll(client: CloudflareClient, zoneId: string): Promise<CatchAllRule> {
  return request<CatchAllRule>(client, 'PUT', `/zones/${zoneId}/email/routing/rules/catch_all`, {
    actions: [{ type: 'drop' }],
    enabled: false,
    matchers: [{ type: 'all' }],
  });
}
