export interface ImportParams {
  /** Target mailbox UUID. Exactly one of `mailboxId` and `address` must be given. */
  mailboxId?: string;
  /** Target mailbox address; the admin Worker resolves the UUID from it. */
  address?: string;
  dedupKey: string;
  folder: string;
  isRead: boolean;
  isStarred: boolean;
  receivedAt: string;
}

export type ImportOutcome =
  | { kind: 'imported' | 'duplicate'; messageId: string }
  | { kind: 'failed'; status: number; message: string };

export interface ApiOptions {
  apiUrl: string;
  token: string;
  maxRetries?: number;
  baseDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function isRetryable(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function postMessage(raw: Uint8Array, params: ImportParams, options: ApiOptions): Promise<ImportOutcome> {
  const maxRetries = options.maxRetries ?? 5;
  const baseDelay = options.baseDelayMs ?? 1000;
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const url = new URL('/import/messages', options.apiUrl);
  if (params.mailboxId) url.searchParams.set('mailboxId', params.mailboxId);
  else if (params.address) url.searchParams.set('address', params.address);
  else throw new Error('mailboxId or address is required');
  url.searchParams.set('dedupKey', params.dedupKey);
  url.searchParams.set('folder', params.folder);
  url.searchParams.set('isRead', params.isRead ? '1' : '0');
  url.searchParams.set('isStarred', params.isStarred ? '1' : '0');
  url.searchParams.set('receivedAt', params.receivedAt);

  let last: ImportOutcome = { kind: 'failed', status: 0, message: 'not attempted' };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await sleep(baseDelay * 2 ** (attempt - 1));
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers: { 'X-Import-Token': options.token, 'Content-Type': 'message/rfc822' },
        body: raw,
      });
      if (response.ok) {
        const json = (await response.json()) as { status?: string; messageId?: string };
        if ((json.status === 'imported' || json.status === 'duplicate') && json.messageId) {
          return { kind: json.status, messageId: json.messageId };
        }
        return { kind: 'failed', status: response.status, message: 'unexpected response body' };
      }
      const text = (await response.text()).slice(0, 300);
      last = { kind: 'failed', status: response.status, message: text };
      if (!isRetryable(response.status)) return last;
    } catch (error) {
      last = { kind: 'failed', status: 0, message: error instanceof Error ? error.message : String(error) };
    }
  }
  return last;
}
