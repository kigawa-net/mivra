import { createHash, createHmac } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { signV4 } from './sigv4.js';

afterEach(() => vi.useRealTimers());

it('signs the payload, host and exact AWS date with the SigV4 key derivation', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-10T01:02:03.456Z'));
  const body = '日本語の MIME';
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const canonicalRequest = [
    'POST', '/email/raw', '',
    'content-type:text/plain\nhost:email.us-east-1.amazonaws.com\nx-amz-date:20261110T010203Z\n',
    'content-type;host;x-amz-date', hash(body),
  ].join('\n');
  let key = createHmac('sha256', 'AWS4test-secret').update('20261110').digest();
  for (const part of ['us-east-1', 'ses', 'aws4_request']) {
    key = createHmac('sha256', key).update(part).digest();
  }
  const signature = createHmac('sha256', key).update([
    'AWS4-HMAC-SHA256', '20261110T010203Z',
    '20261110/us-east-1/ses/aws4_request', hash(canonicalRequest),
  ].join('\n')).digest('hex');
  const signed = await signV4({
    method: 'POST', path: '/email/raw', region: 'us-east-1', service: 'ses',
    headers: { Host: 'email.us-east-1.amazonaws.com', 'Content-Type': ' text/plain  ' },
    body, accessKeyId: 'test-key', secretAccessKey: 'test-secret',
  });
  expect(signed.xAmzDate).toBe('20261110T010203Z');
  expect(signed.authorization).toBe(
    `AWS4-HMAC-SHA256 Credential=test-key/20261110/us-east-1/ses/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=${signature}`,
  );
});
