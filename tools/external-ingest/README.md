# mivra-external-ingest

A small relay Worker for a domain whose Cloudflare zone lives in **another
Cloudflare account** than Mivra. It receives mail through Email Routing and posts
the raw MIME message to Mivra's admin import endpoint, which resolves the target
mailbox from the envelope recipient (`address`).

This avoids moving the domain's nameservers and keeps the external account's
other services untouched.

## How it fits

```
sender -> external zone MX (Cloudflare Email Routing)
       -> this Worker (email handler)
       -> POST https://mivra-admin.kigawa.net/import/messages?address=<rcpt>
       -> Mivra R2/D1 -> parser -> web UI
```

## Setup

1. Register the external domain and its mailboxes in Mivra (`domains`,
   `mailboxes`). The mailbox address must match the external domain exactly,
   e.g. `junpei0@shifutomo.com`.
2. Deploy this Worker in the **external** Cloudflare account:
   ```bash
   pnpm install
   pnpm --filter mivra-external-ingest exec wrangler deploy
   pnpm --filter mivra-external-ingest exec wrangler secret put MIVRA_IMPORT_TOKEN
   ```
   The token must match the admin Worker's `IMPORT_TOKEN` secret.
3. In that account's Email Routing, enable the domain, then set the **catch-all**
   action to **Send to a Worker** → `external-domain-mail-relay`.
4. Send a test message to an address on the external domain and confirm it
   appears in the Mivra web UI.

## Notes

- `dedupKey` is derived from the `Message-ID` header, so retries do not create
  duplicates. Messages without a `Message-ID` fall back to recipient/size/date.
- Inbound size is limited to 25 MiB by Mivra's import endpoint.
- The import token is only sent over HTTPS and never logged.
- Mail is stored as `inbox`; folder/read/starred state is not known for
  externally relayed mail.
- If Mivra rejects the message, the Worker calls `setReject`, so the sender gets
  a permanent SMTP error instead of silent loss.
