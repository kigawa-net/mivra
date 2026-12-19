#!/usr/bin/env node
//
// Export every message of a Mivra mailbox as .eml using the session API.
// The web UI can download one message at a time from the reader; this tool is for
// a full export before cancellation or for archiving.
//
// Usage:
//   MIVRA_SESSION=<cookie value> ./tools/export/export.mjs --mailbox me@example.com
//   ./tools/export/export.mjs --mailbox <id> --out ./backup --folders inbox,sent
//
// Get the cookie value from the browser devtools: Application -> Cookies ->
// `mivra_session`. The session is scoped to the operator's account; do not share it.
//
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FOLDERS = ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'];

export function parseArgs(argv, env = process.env) {
  const opts = {
    baseUrl: (env.MIVRA_BASE_URL || 'https://mivra.kigawa.net').replace(/\/+$/, ''),
    cookie: env.MIVRA_SESSION || '',
    mailbox: '',
    out: 'mivra-export',
    folders: [...FOLDERS],
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    switch (arg) {
      case '--base-url': opts.baseUrl = value().replace(/\/+$/, ''); break;
      case '--cookie': opts.cookie = value(); break;
      case '--mailbox': opts.mailbox = value(); break;
      case '--out': opts.out = value(); break;
      case '--folders': opts.folders = parseFolders(value()); break;
      case '--dry-run': opts.dryRun = true; break;
      case '-h':
      case '--help': opts.help = true; break;
      default: throw new Error(`unknown option: ${arg}`);
    }
  }
  return opts;
}

export function parseFolders(value) {
  const folders = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (folders.length === 0) throw new Error('--folders needs at least one folder');
  for (const folder of folders) {
    if (!FOLDERS.includes(folder)) throw new Error(`unknown folder: ${folder}`);
  }
  return [...new Set(folders)];
}

export function sanitizeName(value) {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'no-subject';
}

export function buildListPath(mailboxId, folder, limit, before) {
  const params = new URLSearchParams({ folder, limit: String(limit) });
  if (before) params.set('before', before);
  return `/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/messages?${params}`;
}

export function buildRawPath(mailboxId, rowId) {
  return `/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(rowId)}/raw`;
}

export function fileNameFor(folder, item) {
  const date = String(item.created_at ?? '').slice(0, 10) || 'unknown-date';
  const suffix = String(item.id ?? '').slice(-8) || 'message';
  return join(folder, `${date}_${sanitizeName(item.subject)}_${suffix}.eml`);
}

function usage() {
  return `Usage: export.mjs --mailbox <id|address> [options]

Options:
  --base-url URL      Mivra base URL (default: $MIVRA_BASE_URL or https://mivra.kigawa.net)
  --cookie VALUE      mivra_session cookie value (default: $MIVRA_SESSION)
  --mailbox VALUE     mailbox id or address (required)
  --out DIR           output directory (default: ./mivra-export)
  --folders LIST      comma-separated folders (default: ${FOLDERS.join(',')})
  --dry-run           list messages without downloading
  -h, --help          show this help

Get the cookie value from the browser devtools (Application -> Cookies ->
mivra_session). Treat it as a password.`;
}

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (!opts.mailbox) throw new Error('--mailbox is required');
  if (!opts.cookie) throw new Error('--cookie or MIVRA_SESSION is required');

  const cookieHeader = { Cookie: `mivra_session=${opts.cookie}` };
  const api = async (path) => {
    const response = await fetch(`${opts.baseUrl}${path}`, { headers: cookieHeader, redirect: 'manual' });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = null; }
    if (response.status === 401 || response.status === 403) {
      throw new Error('session rejected (expired or insufficient permission)');
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error('request was redirected to login; the session cookie is missing or expired');
    }
    if (!response.ok || !body?.success) {
      throw new Error(body?.error?.message || `request failed: HTTP ${response.status}`);
    }
    return body.data;
  };

  const mailboxes = await api('/api/v1/mailboxes');
  const wanted = opts.mailbox.toLowerCase();
  const mailbox = mailboxes.find((item) => item.id === opts.mailbox || item.address.toLowerCase() === wanted);
  if (!mailbox) {
    throw new Error(`mailbox not found: ${opts.mailbox} (available: ${mailboxes.map((item) => item.address).join(', ')})`);
  }

  console.log(`Exporting ${mailbox.address} to ${opts.out}${opts.dryRun ? ' (dry run)' : ''}`);
  const summary = { downloaded: 0, skipped: 0, missing: 0, failed: 0 };
  for (const folder of opts.folders) {
    if (!opts.dryRun) await mkdir(join(opts.out, folder), { recursive: true });
    let before;
    let page = 0;
    for (;;) {
      const data = await api(buildListPath(mailbox.id, folder, 100, before));
      const items = data.items ?? [];
      if (items.length === 0) break;
      for (const item of items) {
        const relative = fileNameFor(folder, item);
        const target = join(opts.out, relative);
        if (opts.dryRun) {
          console.log(`would export ${relative}`);
          summary.downloaded += 1;
          continue;
        }
        if (await exists(target)) {
          summary.skipped += 1;
          continue;
        }
        try {
          const response = await fetch(`${opts.baseUrl}${buildRawPath(mailbox.id, item.id)}`, {
            headers: cookieHeader,
            redirect: 'manual',
          });
          if (response.status === 404) {
            summary.missing += 1;
            console.warn(`skip (no raw message): ${relative}`);
            continue;
          }
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const bytes = Buffer.from(await response.arrayBuffer());
          await writeFile(target, bytes);
          summary.downloaded += 1;
          console.log(`exported ${relative} (${bytes.length} bytes)`);
        } catch (error) {
          summary.failed += 1;
          console.warn(`failed ${relative}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (!data.hasMore) break;
      const nextBefore = items[items.length - 1]?.created_at;
      if (!nextBefore || nextBefore === before) break;
      before = nextBefore;
      page += 1;
      if (page > 10_000) throw new Error('pagination did not terminate');
    }
  }

  console.log(`Done: ${summary.downloaded} exported, ${summary.skipped} already present, ` +
    `${summary.missing} without raw data, ${summary.failed} failed`);
  if (summary.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
