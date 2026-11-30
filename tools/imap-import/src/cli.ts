import { parseArgs } from 'node:util';
import { ImapFlow } from 'imapflow';
import { postMessage } from './api.js';
import { buildDedupKey, mapFolder } from './mapping.js';
import { loadState, saveState, statePath } from './state.js';

const USAGE = `Usage: pnpm --filter mivra-imap-import start -- \\
  --host xxx.sakura.ne.jp --user me@example.com --mailbox-id <uuid> \\
  --api-url https://mivra-admin.kigawa.net --token <token> \\
  [--port 993] [--folder <imap path>] [--limit <n>] [--since YYYY-MM-DD] [--dry-run]

The IMAP password is read from the MIVRA_IMAP_PASSWORD environment variable.
The token may also be given via MIVRA_IMPORT_TOKEN.`;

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
      port: { type: 'string', default: '993' },
      user: { type: 'string' },
      'mailbox-id': { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      folder: { type: 'string' },
      limit: { type: 'string' },
      since: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const password = process.env.MIVRA_IMAP_PASSWORD;
  const token = values.token ?? process.env.MIVRA_IMPORT_TOKEN;
  if (!values.host || !values.user) fail('--host and --user are required');
  if (!password) fail('MIVRA_IMAP_PASSWORD is not set');
  const dryRun = values['dry-run'] === true;
  if (!dryRun && (!values['mailbox-id'] || !values['api-url'] || !token)) fail('--mailbox-id, --api-url and --token are required');
  const limit = values.limit === undefined ? Infinity : Number.parseInt(values.limit, 10);
  if (!(limit > 0)) fail('--limit must be a positive integer');
  const since = values.since === undefined ? undefined : new Date(values.since);
  if (since && Number.isNaN(since.getTime())) fail('--since must be an ISO date such as 2020-01-01');
  const port = Number.parseInt(values.port ?? '993', 10);

  const stateFile = statePath(values.user);
  const state = await loadState(stateFile);
  const client = new ImapFlow({
    host: values.host, port, secure: true, auth: { user: values.user, pass: password }, logger: false,
  });
  const counts = { imported: 0, duplicate: 0, skipped: 0, failed: 0, wouldImport: 0 };
  let processed = 0;
  let unsaved = 0;
  const flush = async () => {
    if (!dryRun && unsaved > 0) { await saveState(stateFile, state); unsaved = 0; }
  };
  process.once('SIGINT', () => { void flush().finally(() => process.exit(130)); });

  await client.connect();
  try {
    const mailboxes = await client.list();
    const targets = mailboxes
      .filter((box) => !box.flags.has('\\Noselect'))
      .filter((box) => values.folder === undefined || box.path === values.folder);
    if (values.folder !== undefined && targets.length === 0) fail(`Folder not found: ${values.folder}`);

    for (const box of targets) {
      if (processed >= limit) break;
      const folder = mapFolder(box.path, box.delimiter);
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
            mailboxId: values['mailbox-id'] as string,
            dedupKey,
            folder,
            isRead: message.flags?.has('\\Seen') ?? false,
            isStarred: message.flags?.has('\\Flagged') ?? false,
            receivedAt: received.toISOString(),
          }, { apiUrl: values['api-url'] as string, token: token as string });
          processed++;
          if (outcome.kind === 'failed') {
            counts.failed++;
            console.error(`  uid ${uid}: failed (HTTP ${outcome.status}): ${outcome.message}`);
            continue;
          }
          counts[outcome.kind]++;
          state.done.add(dedupKey);
          if (++unsaved >= 20) await flush();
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
