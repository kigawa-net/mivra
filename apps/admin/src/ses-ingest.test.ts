import { describe, expect, it, vi } from 'vitest';
import { encodeS3Key, fetchS3Object, parseSesIngest } from './ses-ingest.js';

const receipt = {
  notificationType: 'Received',
  mail: {
    timestamp: '2026-12-07T02:00:00.000Z',
    messageId: '0100018a-aaaa-bbbb-cccc-000000000001',
    source: 'sender@example.net',
  },
  receipt: {
    timestamp: '2026-12-07T02:00:01.000Z',
    action: { type: 'S3', bucketName: 'mivra-ses-ingest', objectKey: 'example.com/0100018a' },
    recipients: ['user@example.com', 'info@example.com'],
    spamVerdict: { status: 'PASS' },
  },
};

describe('parseSesIngest', () => {
  it('accepts an SNS subscription confirmation from Amazon only', () => {
    expect(parseSesIngest({
      Type: 'SubscriptionConfirmation',
      SubscribeURL: 'https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription&Token=x',
    })).toEqual({
      kind: 'confirm',
      subscribeUrl: 'https://sns.ap-northeast-1.amazonaws.com/?Action=ConfirmSubscription&Token=x',
    });
  });

  it('rejects a SubscribeURL anywhere else (SSRF)', () => {
    expect(parseSesIngest({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://evil.example/x' }))
      .toEqual({ kind: 'invalid', message: 'Invalid SubscribeURL' });
    expect(parseSesIngest({ Type: 'SubscriptionConfirmation' }))
      .toEqual({ kind: 'invalid', message: 'Invalid SubscribeURL' });
  });

  it('unwraps the SNS envelope and reads the receipt', () => {
    const parsed = parseSesIngest({ Type: 'Notification', Message: JSON.stringify(receipt) });
    expect(parsed).toEqual({
      kind: 'receipt',
      recipients: ['user@example.com', 'info@example.com'],
      messageId: '0100018a-aaaa-bbbb-cccc-000000000001',
      receivedAt: '2026-12-07T02:00:00.000Z',
      bucket: 'mivra-ses-ingest',
      key: 'example.com/0100018a',
    });
  });

  it('accepts a bare receipt notification without an SNS envelope', () => {
    expect(parseSesIngest(receipt)).toMatchObject({ kind: 'receipt', bucket: 'mivra-ses-ingest' });
  });

  it('drops recipients that are not email addresses', () => {
    const parsed = parseSesIngest({ ...receipt, receipt: { ...receipt.receipt, recipients: ['user@example.com', 'not-an-address'] } });
    expect(parsed).toMatchObject({ kind: 'receipt', recipients: ['user@example.com'] });
  });

  it('rejects a receipt with no usable recipients', () => {
    const parsed = parseSesIngest({ ...receipt, receipt: { ...receipt.receipt, recipients: [] } });
    expect(parsed).toEqual({ kind: 'invalid', message: 'Missing recipients' });
  });

  it('rejects a notification whose action is not S3', () => {
    const parsed = parseSesIngest({
      ...receipt,
      receipt: { ...receipt.receipt, action: { type: 'SNS', topicArn: 'arn:aws:sns:ap-northeast-1:1:t' } },
    });
    expect(parsed).toEqual({ kind: 'invalid', message: 'Receipt action is not S3' });
  });

  it('falls back to the current time when the timestamp is unusable', () => {
    const parsed = parseSesIngest({
      ...receipt,
      mail: { ...receipt.mail, timestamp: 'not-a-date' },
    });
    expect(parsed.kind).toBe('receipt');
    if (parsed.kind === 'receipt') expect(Number.isNaN(Date.parse(parsed.receivedAt))).toBe(false);
  });

  it('rejects junk rather than guessing', () => {
    expect(parseSesIngest(null)).toEqual({ kind: 'invalid', message: 'Expected an object' });
    expect(parseSesIngest('nope')).toEqual({ kind: 'invalid', message: 'Expected an object' });
    expect(parseSesIngest({ Type: 'UnsubscribeConfirmation' })).toMatchObject({ kind: 'invalid' });
    expect(parseSesIngest({ Type: 'Notification', Message: '{' })).toEqual({ kind: 'invalid', message: 'Invalid SNS Message JSON' });
    expect(parseSesIngest({ Type: 'Notification', Message: '{}' })).toEqual({ kind: 'invalid', message: 'Missing receipt or mail' });
  });
});

describe('encodeS3Key', () => {
  it('leaves ordinary keys alone', () => {
    expect(encodeS3Key('example.com/0100018a-abcd')).toBe('example.com/0100018a-abcd');
  });

  it('keeps the segment separator but escapes everything else', () => {
    expect(encodeS3Key('a b/c+d')).toBe('a%20b/c%2Bd');
    expect(encodeS3Key('件名/x')).toBe('%E4%BB%B6%E5%90%8D/x');
    expect(encodeS3Key('a/b/c')).toBe('a/b/c');
  });
});

describe('fetchS3Object', () => {
  const input = {
    bucket: 'mivra-ses-ingest',
    key: 'example.com/0100018a',
    region: 'ap-northeast-1',
    accessKeyId: 'AKIAEXAMPLE',
    secretAccessKey: 'secret',
  };

  it('signs a GET against the regional endpoint and returns the bytes', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('From: a@b.c', { status: 200 }));
    const bytes = await fetchS3Object({ ...input, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://s3.ap-northeast-1.amazonaws.com/mivra-ses-ingest/example.com/0100018a');
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toContain('Credential=AKIAEXAMPLE/');
    expect(headers.authorization).toContain('/ap-northeast-1/s3/aws4_request');
    expect(headers.authorization).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date');
    expect(headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(new TextDecoder().decode(bytes)).toBe('From: a@b.c');
  });

  it('throws on a non-2xx so the caller can let SNS retry', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }));
    await expect(fetchS3Object({ ...input, fetchImpl })).rejects.toThrow(/S3 GET 404/);
  });
});
