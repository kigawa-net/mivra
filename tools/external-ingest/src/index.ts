/**
 * External-domain mail relay.
 *
 * Deploy this Worker in the Cloudflare account that owns the external domain.
 * Point the domain's Email Routing catch-all at it. Every inbound message is
 * forwarded to Mivra's admin import endpoint, which resolves the target mailbox
 * from the envelope recipient.
 */

export interface Env {
  /** e.g. https://mivra-admin.kigawa.net */
  MIVRA_ADMIN_URL: string;
  /** Set with `wrangler secret put MIVRA_IMPORT_TOKEN`. */
  MIVRA_IMPORT_TOKEN: string;
}

function dedupKey(message: ForwardableEmailMessage): string {
  const header = message.headers.get('message-id');
  const key = header && header.trim()
    ? `ext:${header.trim()}`
    : `ext:${message.to}:${message.rawSize}:${message.headers.get('date') ?? ''}`;
  return key.slice(0, 200);
}

export default {
  async email(message: ForwardableEmailMessage, env: Env, _ctx: ExecutionContext): Promise<void> {
    const address = message.to.trim().toLowerCase();
    const url = new URL('/import/messages', env.MIVRA_ADMIN_URL);
    url.searchParams.set('address', address);
    url.searchParams.set('dedupKey', dedupKey(message));
    url.searchParams.set('folder', 'inbox');
    url.searchParams.set('receivedAt', new Date().toISOString());
    url.searchParams.set('token', env.MIVRA_IMPORT_TOKEN);

    // R2 requires a known length, and Mivra's endpoint takes raw bytes.
    const raw = await new Response(message.raw).arrayBuffer();
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'message/rfc822',
        'X-Import-Token': env.MIVRA_IMPORT_TOKEN,
      },
      body: raw,
    });

    if (!response.ok) {
      console.error(JSON.stringify({
        event: 'mivra_ingest_failed',
        to: address,
        status: response.status,
        body: (await response.text()).slice(0, 300),
      }));
      message.setReject('Mivra could not accept the message.');
    }
  },
};
