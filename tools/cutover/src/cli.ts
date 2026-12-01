import { parseArgs } from 'node:util';
import {
  createDnsRecord, createEmailRoutingDns, deleteDnsRecord, disableCatchAll, enableEmailRouting, getCatchAll,
  getEmailRouting, getEmailRoutingDns, listDnsRecords, resolveZoneId, setCatchAllWorker, updateDnsRecord,
  type CloudflareClient, type DnsRecord,
} from './cloudflare.js';
import {
  buildDmarc, buildSetupSql, extractSpfIncludes, isSpfRecord, mergeSpf, planMxChange, planRestore, planSpfCleanup,
} from './plan.js';
import { backupPath, loadBackup, saveBackup, type Backup } from './state.js';

const USAGE = `Usage: pnpm --filter mivra-cutover start -- <command> [options]

Commands (dry-run unless --apply is given):
  check                --domain <d> --worker <name>
  apply-email-routing  --domain <d> --worker <name> [--apply]
  update-spf           --domain <d> --include <host> [--include <host>...] [--apply]
  update-dmarc         --domain <d> --policy none|quarantine|reject [--rua mailto:...] [--apply]
  setup                --tenant-name <n> --domain <d> --mailbox <addr> [--quota-gb 10]
                       [--tenant-id <uuid>] [--domain-id <uuid>]   (prints SQL only; D1 is not touched)
  rollback             --domain <d> --backup <file> [--apply]

The Cloudflare API token is read from CLOUDFLARE_API_TOKEN.`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function need(value: string | undefined, name: string): string {
  if (!value) fail(`--${name} is required`);
  return value;
}

function show(r: DnsRecord): string {
  return `${r.type} ${r.name} ${r.priority !== undefined ? `${r.priority} ` : ''}${r.content} (ttl=${r.ttl}, id=${r.id})`;
}

function printRecords(title: string, records: DnsRecord[]): void {
  console.log(`${title}:`);
  if (records.length === 0) console.log('  (none)');
  for (const r of records) console.log(`  ${show(r)}`);
}

async function fetchDnsState(client: CloudflareClient, zoneId: string, domain: string) {
  const mx = await listDnsRecords(client, zoneId, { type: 'MX', name: domain });
  const txt = await listDnsRecords(client, zoneId, { type: 'TXT', name: domain });
  const dmarc = await listDnsRecords(client, zoneId, { type: 'TXT', name: `_dmarc.${domain}` });
  return { mx, spf: txt.filter((r) => isSpfRecord(r.content)), dmarc };
}

async function tryCatchAll(client: CloudflareClient, zoneId: string) {
  try {
    return await getCatchAll(client, zoneId);
  } catch (error) {
    console.error(`(catch-all unavailable: ${(error as Error).message})`);
    return null;
  }
}

async function snapshot(client: CloudflareClient, zoneId: string, domain: string): Promise<Backup> {
  const state = await fetchDnsState(client, zoneId, domain);
  return {
    version: 1, domain, zoneId, createdAt: new Date().toISOString(), ...state,
    catchAll: await tryCatchAll(client, zoneId),
  };
}

async function backupBeforeChange(client: CloudflareClient, zoneId: string, domain: string): Promise<Backup> {
  const backup = await snapshot(client, zoneId, domain);
  const file = backupPath(domain);
  await saveBackup(file, backup);
  console.log(`Backup saved: ${file}`);
  return backup;
}

function banner(apply: boolean): void {
  console.log(apply ? '== APPLY: changes will be made ==' : '== DRY RUN: no changes (use --apply) ==');
}

async function printOverview(client: CloudflareClient, zoneId: string, domain: string): Promise<void> {
  const { mx, spf, dmarc } = await fetchDnsState(client, zoneId, domain);
  printRecords('MX', mx);
  printRecords('SPF', spf);
  printRecords('DMARC', dmarc);
  console.log('Email Routing settings:', JSON.stringify(await getEmailRouting(client, zoneId).catch((e: Error) => e.message)));
  console.log('Email Routing DNS:', JSON.stringify(await getEmailRoutingDns(client, zoneId).catch((e: Error) => e.message)));
  console.log('Catch-all:', JSON.stringify(await tryCatchAll(client, zoneId)));
}

async function cmdCheck(client: CloudflareClient, domain: string, worker: string): Promise<void> {
  const zoneId = await resolveZoneId(client, domain);
  console.log(`Zone: ${zoneId}`);
  await printOverview(client, zoneId, domain);
  const { mx } = await fetchDnsState(client, zoneId, domain);
  const plan = planMxChange(mx);
  printRecords('MX that apply-email-routing would delete', plan.remove);
  console.log(`Target worker: ${worker}`);
}

async function cmdApplyEmailRouting(client: CloudflareClient, domain: string, worker: string, apply: boolean): Promise<void> {
  const zoneId = await resolveZoneId(client, domain);
  banner(apply);
  const before = await fetchDnsState(client, zoneId, domain);
  const plan = planMxChange(before.mx);
  printRecords('MX to delete', plan.remove);
  printRecords('MX to keep', plan.keep);
  console.log(`Then: enable Email Routing, create Email Routing DNS, set catch-all -> worker ${worker}`);
  if (!apply) return;

  await backupBeforeChange(client, zoneId, domain);
  for (const r of plan.remove) {
    await deleteDnsRecord(client, zoneId, r.id);
    console.log(`Deleted MX: ${show(r)}`);
  }
  await enableEmailRouting(client, zoneId);
  console.log('Email Routing enabled');
  await createEmailRoutingDns(client, zoneId);
  console.log('Email Routing DNS created');
  const after = await fetchDnsState(client, zoneId, domain);
  const addedSpf = planSpfCleanup(before.spf, after.spf);
  if (addedSpf.length > 0) {
    // Email Routing adds "include:_spf.mx.cloudflare.net". Keep it by merging its includes into
    // the existing record before removing the duplicate; otherwise routing SPF breaks.
    const existing = after.spf.find((r) => before.spf.some((b) => b.id === r.id)) ?? before.spf[0];
    const includes = addedSpf.flatMap((r) => extractSpfIncludes(r.content));
    if (existing && includes.length > 0) {
      const merged = mergeSpf(existing.content, includes);
      if (after.spf.some((r) => r.id === existing.id)) {
        await updateDnsRecord(client, zoneId, existing.id, {
          type: 'TXT', name: existing.name, content: merged, ttl: existing.ttl,
        });
      } else {
        await createDnsRecord(client, zoneId, {
          type: 'TXT', name: existing.name, content: merged, ttl: existing.ttl,
        });
      }
      console.log(`Merged Email Routing SPF includes into existing SPF: ${merged}`);
    }
    for (const r of addedSpf) {
      await deleteDnsRecord(client, zoneId, r.id);
      console.log(`Removed duplicate SPF added by Email Routing: ${show(r)}`);
    }
  }
  await setCatchAllWorker(client, zoneId, worker);
  console.log(`Catch-all -> ${worker}`);
  console.log('\n== Result ==');
  await printOverview(client, zoneId, domain);
}

async function cmdUpdateSpf(client: CloudflareClient, domain: string, includes: string[], apply: boolean): Promise<void> {
  const zoneId = await resolveZoneId(client, domain);
  banner(apply);
  const { spf } = await fetchDnsState(client, zoneId, domain);
  if (spf.length > 1) throw new Error(`Multiple SPF records exist (${spf.length}); resolve manually first`);
  const existing = spf[0];
  const next = mergeSpf(existing?.content, includes);
  console.log(`SPF: ${existing ? existing.content : '(none)'}\n  -> ${next}`);
  if (!apply) return;
  await backupBeforeChange(client, zoneId, domain);
  if (existing) {
    await updateDnsRecord(client, zoneId, existing.id, { type: 'TXT', name: existing.name, content: next, ttl: existing.ttl });
  } else {
    await createDnsRecord(client, zoneId, { type: 'TXT', name: domain, content: next, ttl: 300 });
  }
  printRecords('SPF now', (await fetchDnsState(client, zoneId, domain)).spf);
}

async function cmdUpdateDmarc(client: CloudflareClient, domain: string, policy: string, rua: string | undefined, apply: boolean): Promise<void> {
  const zoneId = await resolveZoneId(client, domain);
  banner(apply);
  const { dmarc } = await fetchDnsState(client, zoneId, domain);
  if (dmarc.length > 1) throw new Error(`Multiple DMARC records exist (${dmarc.length}); resolve manually first`);
  const existing = dmarc[0];
  const next = buildDmarc(existing?.content, { policy, rua });
  console.log(`DMARC: ${existing ? existing.content : '(none)'}\n  -> ${next}`);
  if (!apply) return;
  await backupBeforeChange(client, zoneId, domain);
  if (existing) {
    await updateDnsRecord(client, zoneId, existing.id, { type: 'TXT', name: existing.name, content: next, ttl: existing.ttl });
  } else {
    await createDnsRecord(client, zoneId, { type: 'TXT', name: `_dmarc.${domain}`, content: next, ttl: 300 });
  }
  printRecords('DMARC now', (await fetchDnsState(client, zoneId, domain)).dmarc);
}

async function cmdRollback(client: CloudflareClient, domain: string, file: string, apply: boolean): Promise<void> {
  const backup = await loadBackup(file);
  if (backup.domain !== domain) throw new Error(`Backup is for ${backup.domain}, not ${domain}`);
  const zoneId = await resolveZoneId(client, domain);
  if (zoneId !== backup.zoneId) throw new Error('Zone ID in backup does not match the current zone');
  banner(apply);
  const current = await fetchDnsState(client, zoneId, domain);
  const plans = (['mx', 'spf', 'dmarc'] as const).map((k) => ({ kind: k, plan: planRestore(current[k], backup[k]) }));
  for (const { kind, plan } of plans) {
    printRecords(`${kind}: delete`, plan.remove);
    printRecords(`${kind}: restore`, plan.create);
  }
  console.log('Then: disable catch-all');
  if (!apply) return;
  for (const { plan } of plans) {
    for (const r of plan.remove) await deleteDnsRecord(client, zoneId, r.id);
    for (const r of plan.create) {
      const { id: _id, ...input } = r;
      await createDnsRecord(client, zoneId, input);
    }
  }
  await disableCatchAll(client, zoneId);
  console.log('Catch-all disabled. Records restored; wait for TTL to expire.');
  await printOverview(client, zoneId, domain);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2).filter((arg, i) => !(i === 0 && arg === '--'));
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      domain: { type: 'string' }, worker: { type: 'string' }, include: { type: 'string', multiple: true },
      policy: { type: 'string' }, rua: { type: 'string' }, 'tenant-name': { type: 'string' },
      mailbox: { type: 'string' }, 'quota-gb': { type: 'string' }, 'tenant-id': { type: 'string' },
      'domain-id': { type: 'string' }, backup: { type: 'string' },
      apply: { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }
  const apply = values.apply === true;
  const domain = need(values.domain, 'domain');

  if (command === 'setup') {
    const quota = values['quota-gb'] === undefined ? undefined : Number(values['quota-gb']);
    const result = buildSetupSql({
      tenantName: need(values['tenant-name'], 'tenant-name'), domain, mailbox: need(values.mailbox, 'mailbox'),
      quotaGb: quota, tenantId: values['tenant-id'], domainId: values['domain-id'],
    });
    console.error(`tenant_id=${result.tenantId} domain_id=${result.domainId} mailbox_id=${result.mailboxId}`);
    process.stdout.write(result.sql);
    return;
  }

  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) fail('CLOUDFLARE_API_TOKEN is not set');
  const client: CloudflareClient = { token };
  switch (command) {
    case 'check':
      return cmdCheck(client, domain, need(values.worker, 'worker'));
    case 'apply-email-routing':
      return cmdApplyEmailRouting(client, domain, need(values.worker, 'worker'), apply);
    case 'update-spf':
      if (!values.include?.length) fail('--include is required');
      return cmdUpdateSpf(client, domain, values.include, apply);
    case 'update-dmarc':
      return cmdUpdateDmarc(client, domain, need(values.policy, 'policy'), values.rua, apply);
    case 'rollback':
      return cmdRollback(client, domain, need(values.backup, 'backup'), apply);
    default:
      fail(`Unknown command: ${command}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
