#!/usr/bin/env node
/**
 * Generates a VAPID P-256 keypair for Web Push.
 *
 * Usage: pnpm --filter mivra-generate-vapid generate
 * (or: node tools/generate-vapid/src/generate.mjs)
 *
 * Then configure each environment:
 *   wrangler secret put VAPID_PRIVATE_KEY --env staging     # paste the JWK line
 *   # VAPID_PUBLIC_KEY goes in wrangler.toml [vars] (or as a secret),
 *   # VAPID_SUBJECT is a mailto: contact (var).
 *
 * Web (apps/web): needs VAPID_PUBLIC_KEY so pages can subscribe.
 * Parser (apps/parser): needs all three to sign push requests.
 */

const bytesToBase64Url = (bytes) =>
  Buffer.from(bytes).toString('base64url');

const pair = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);
const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);

console.log(`VAPID_PUBLIC_KEY=${bytesToBase64Url(rawPublic)}`);
console.log(`VAPID_PRIVATE_KEY=${JSON.stringify(privateJwk)}`);
console.log('VAPID_SUBJECT=mailto:admin@example.com');
