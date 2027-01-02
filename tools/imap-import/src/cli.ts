import { parseArgs } from 'node:util';
import { ImapFlow } from 'imapflow';
import { postMessage } from './api.js';
import { buildDedupKey, mapFolder } from './mapping.js';
import { loadState, saveState, statePath } from './state.js';

const USAGE = `Usage: pnpm --filter mivra-imap-import start -- \\
  --host imap.example.com --user me@example.com \\
  (--mailbox-id <uuid> | --address me@example.com) \\
  --api-url https://mivra-admin.kigawa.net --token <token> \\
  [--port <n>] [--starttls] [--folder <imap path>] [--limit <n>] [--since YYYY-MM-DD] [--dry-run]
  [--delay <ms>] [--max-consecutive-failures <n>]

Connection:
  --port defaults to 993 (implicit TLS). Use --starttls for a cleartext port that
  upgrades with STARTTLS (port then defaults to 143).

Rate limiting:
  --delay <ms> sleeps this many milliseconds between message uploads. The admin
  import API spends D1 rows per message, so a bulk import can exhaust the
  database's daily free-tier quota and take the whole app down with it. For a
  mailbox in the thousands of messages, prefer something like --delay 600
  (100 messages/minute) and let the run straddle multiple days.

Circuit breaker:
  When the daily quota is spent, every remaining upload fails, and each failure
  burns five retries. After --max-consecutive-failures uploads fail in a row
  (default 20) the run stops early; the state file keeps every success, so the
  next run (after the quota resets at midnight UTC) continues where this one
  stopped.

Credentials (environment only, never accepted as arguments):
  MIVRA_IMAP_PASSWORD       password authentication
  MIVRA_IMAP_ACCESS_TOKEN   OAuth2 access token instead (Gmail, Microsoft 365)
  MIVRA_IMPORT_TOKEN        same as --token`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

async function main(): Promise<void> {
  // pnpm forwards the literal "--" separator to the script.
  const argv = process.argv.slice(2).filter((arg, i) => !(i === 0 && arg === '--'));
  const { values } = parseArgs({
    args: argv,
    options: {
      host: { type: 'string' },
      port: { type: 'string' },
      starttls: { type: 'boolean', default: false },
      user: { type: 'string' },
      'mailbox-id': { type: 'string' },
      address: { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      folder: { type: 'string' },
      limit: { type: 'string' },
      since: { type: 'string' },
      delay: { type: 'string', default: '0' },
      'max-consecutive-failures': { type: 'string', default: '20' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const password = process.env.MIVRA_IMAP_PASSWORD;
  const accessToken = process.env.MIVRA_IMAP_ACCESS_TOKEN;
  const token = values.token ?? process.env.MIVRA_IMPORT_TOKEN;
  const dryRun = values['dry-run'] === true;

  if (!values.host || !values.user) fail('--host and --user are required');
  if (!password && !accessToken) fail('Set MIVRA_IMAP_PASSWORD or MIVRA_IMAP_ACCESS_TOKEN');
  if (values['mailbox-id'] && values.address) fail('Use either --mailbox-id or --address, not both');
  if (!dryRun && (!values['mailbox-id'] && !values.address)) fail('--mailbox-id or --address is required');
  if (!dryRun && (!values['api-url'] || !token)) fail('--api-url and --token are required');

  const limit = values.limit === undefined ? Infinity : Number.parseInt(values.limit, 10);
  if (!(limit > 0)) fail('--limit must be a positive integer');
  const since = values.since === undefined ? undefined : new Date(values.since);
  if (since && Number.isNaN(since.getTime())) fail('--since must be an ISO date such as 2020-01-01');
  const port = values.port === undefined
    ? (values.starttls ? 143 : 993)
    : Number.parseInt(values.port, 10);
  if (!(port > 0 && port <= 65535)) fail('--port must be between 1 and 65535');
  const delayMs = Number.parseInt(values.delay ?? '0', 10);
  if (!(delayMs >= 0)) fail('--delay must be a non-negative number of milliseconds');
  const maxConsecutiveFailures = Number.parseInt(values['max-consecutive-failures'] ?? '20', 10);
  if (!(maxConsecutiveFailures > 0)) fail('--max-consecutive-failures must be a positive integer');

  const stateFile = statePath(values.user);
  const state = await loadState(stateFile);
  const client = new ImapFlow({
    host: values.host,
    port,
    secure: !values.starttls,
    doSTARTTLS: values.starttls || undefined,
    auth: accessToken
      ? { user: values.user, accessToken }
      : { user: values.user, pass: password as string },
    logger: false,
  });
  const counts = { imported: 0, duplicate: 0, skipped: 0, failed: 0, wouldImport: 0 };
  let processed = 0;
  let unsaved = 0;
  let consecutiveFailures = 0;
  const flush = async () => {
    if (!dryRun && unsaved > 0) { await saveState(stateFile, state); unsaved = 0; }
  };
  process.once('SIGINT', () => { void flush().finally(() => process.exit(130)); });
  if (delayMs > 0) console.log(`Rate limit: ${delayMs} ms between message uploads.`);

  await client.connect();
  try {
    const mailboxes = await client.list();
    const targets = mailboxes
      .filter((box) => !box.flags.has('\\Noselect'))
      .filter((box) => values.folder === undefined || box.path === values.folder);
    if (values.folder !== undefined && targets.length === 0) fail(`Folder not found: ${values.folder}`);

    outer: for (const box of targets) {
      if (processed >= limit) break;
      const mapped = mapFolder(box.path, box.delimiter, box.specialUse);      if (mapped === null && values.folder === undefined) {
        // Aggregate view (e.g. Gmail's "Starred"): the messages are imported from the
        // folders they actually live in, so importing it again would only duplicate them.
        console.log(`${box.path}: aggregate view, skipped`);
        continue;
      }
      const folder = mapped ?? 'archive';
      const lock = await client.getMailboxLock(box.path, { readOnly: true });
      try {
        const info = client.mailbox;
        if (!info) continue;
        const uidValidity = info.uidValidity;
        const found = await client.search(since ? { since } : { all: true }, { uid: true });
        const uids = found === false ? [] : found.sort((a, b) => a - b);
        console.log(`${box.path} -> ${folder}: ${uids.length} message(s), UIDVALIDITY ${uidValidity}`);

        for (const uid of uids) {
          if (processed >= limit) break;
          const dedupKey = buildDedupKey(uidValidity, uid);
          if (state.done.has(dedupKey)) { counts.skipped++; continue; }
          if (dryRun) { counts.wouldImport++; processed++; continue; }

          const message = await client.fetchOne(String(uid), { uid: true, flags: true, internalDate: true, source: true }, { uid: true });
          if (!message || !message.source) {
            console.error(`  uid ${uid}: could not fetch, skipping`);
            counts.failed++;
            continue;
          }
          const received = message.internalDate instanceof Date ? message.internalDate : new Date(message.internalDate ?? Date.now());
          const outcome = await postMessage(message.source, {
            mailboxId: values['mailbox-id'],
            address: values.address,
            dedupKey,
            folder,
            isRead: message.flags?.has('\\Seen') ?? false,
            isStarred: message.flags?.has('\\Flagged') ?? false,
            receivedAt: received.toISOString(),
          }, { apiUrl: values['api-url'] as string, token: token as string });
          processed++;
          if (outcome.kind === 'failed') {
            counts.failed++;
            consecutiveFailures++;
            console.error(`  uid ${uid}: failed (HTTP ${outcome.status}): ${outcome.message}`);
            if (consecutiveFailures >= maxConsecutiveFailures) {
              console.error(`Aborting after ${consecutiveFailures} consecutive failures; the daily quota is probably spent. Re-run after midnight UTC.`);
              break outer;
            }
          } else {
            consecutiveFailures = 0;
            counts[outcome.kind]++;
            state.done.add(dedupKey);
            if (++unsaved >= 20) await flush();
          }
          if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
          if (processed % 50 === 0) console.log(`  ${processed} processed...`);
        }
      } finally {
        lock.release();
      }
    }
  } finally {
    await flush();
    await client.logout().catch(() => undefined);
  }

  console.log(dryRun
    ? `Dry run: ${counts.wouldImport} would be imported, ${counts.skipped} already done.`
    : `Done: ${counts.imported} imported, ${counts.duplicate} duplicate, ${counts.skipped} skipped (state), ${counts.failed} failed.`);
  if (counts.failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
