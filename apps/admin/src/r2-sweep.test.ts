import { describe, expect, it, vi } from 'vitest';
import { sweepOrphanObjects, type SweepBucket } from './r2-sweep.js';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-02T00:00:00.000Z');
const OLD = new Date(NOW.getTime() - 48 * HOUR);
const YOUNG = new Date(NOW.getTime() - 1 * HOUR);

interface FakeObject {
  key: string;
  uploaded: Date;
}

function fakeBucket(objects: FakeObject[], options: { failDeletes?: boolean } = {}) {
  const deleted: string[] = [];
  const listCalls: { cursor?: string; limit?: number }[] = [];
  const bucket: SweepBucket = {
    async list({ cursor, limit = 100 }) {
      const start = cursor ? Number.parseInt(cursor, 10) : 0;
      const page = objects.slice(start, start + limit);
      const next = start + page.length;
      listCalls.push({ cursor, limit });
      return {
        objects: page,
        truncated: next < objects.length,
        cursor: next < objects.length ? String(next) : undefined,
      };
    },
    async delete(keys) {
      if (options.failDeletes) throw new Error('R2 unavailable');
      deleted.push(...keys);
    },
  };
  return { bucket, deleted, listCalls };
}

const tenant = '018f0000-0000-7000-8000-000000000001';
const attachment = '018f0000-0000-7000-8000-000000000003';

function messageKeys(id: string) {
  return [
    `tenants/${tenant}/messages/${id}/raw.eml`,
    `tenants/${tenant}/messages/${id}/body.txt`,
    `tenants/${tenant}/messages/${id}/attachments/${attachment}`,
  ];
}

describe('sweepOrphanObjects', () => {
  it('deletes old message objects whose row is gone and keeps referenced ones', async () => {
    const orphan = '018f0000-0000-7000-8000-000000000010';
    const kept = '018f0000-0000-7000-8000-000000000011';
    const objects = [
      ...messageKeys(orphan).map((key) => ({ key, uploaded: OLD })),
      ...messageKeys(kept).map((key) => ({ key, uploaded: OLD })),
    ];
    const { bucket, deleted } = fakeBucket(objects);
    const lookup = vi.fn(async (id: string) => id === kept);

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: lookup,
      isSendJobReferenced: async () => true,
      now: NOW,
    });

    expect(deleted.sort()).toEqual(messageKeys(orphan).sort());
    expect(result).toMatchObject({ scanned: 6, deleted: 3, kept: 3, ignored: 0, failed: 0 });
    // One D1 lookup per distinct message, not per object.
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('never deletes objects younger than the age guard', async () => {
    const orphan = '018f0000-0000-7000-8000-000000000020';
    const { bucket, deleted } = fakeBucket(messageKeys(orphan).map((key) => ({ key, uploaded: YOUNG })));

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: async () => false,
      isSendJobReferenced: async () => false,
      now: NOW,
    });

    expect(deleted).toEqual([]);
    expect(result).toMatchObject({ scanned: 3, deleted: 0, kept: 3 });
  });

  it('ignores keys that do not match the storage layout', async () => {
    const { bucket, deleted } = fakeBucket([
      { key: 'tenants/unknown/whatever.txt', uploaded: OLD },
      { key: 'not-a-tenant-key', uploaded: OLD },
    ]);

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: async () => false,
      isSendJobReferenced: async () => false,
      now: NOW,
    });

    expect(deleted).toEqual([]);
    expect(result).toMatchObject({ scanned: 2, ignored: 2 });
  });

  it('deletes outbound raw mail only when its send job is gone', async () => {
    const orphanJob = '018f0000-0000-7000-8000-000000000030';
    const keptJob = '018f0000-0000-7000-8000-000000000031';
    const { bucket, deleted } = fakeBucket([
      { key: `tenants/${tenant}/outbound/${orphanJob}/raw.eml`, uploaded: OLD },
      { key: `tenants/${tenant}/outbound/${keptJob}/raw.eml`, uploaded: OLD },
    ]);

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: async () => true,
      isSendJobReferenced: async (id) => id === keptJob,
      now: NOW,
    });

    expect(deleted).toEqual([`tenants/${tenant}/outbound/${orphanJob}/raw.eml`]);
    expect(result).toMatchObject({ deleted: 1, kept: 1 });
  });

  it('stops at maxScanned and follows the list cursor', async () => {
    const objects = Array.from({ length: 250 }, (_, index) => ({
      key: `tenants/${tenant}/messages/018f0000-0000-7000-8000-${String(index).padStart(12, '0')}/raw.eml`,
      uploaded: OLD,
    }));
    const { bucket, listCalls, deleted } = fakeBucket(objects);

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: async () => false,
      isSendJobReferenced: async () => false,
      now: NOW,
      maxScanned: 150,
      pageSize: 100,
    });

    expect(result.scanned).toBe(150);
    expect(result.deleted).toBe(150);
    expect(deleted).toHaveLength(150);
    expect(listCalls).toEqual([
      { cursor: undefined, limit: 100 },
      { cursor: '100', limit: 50 },
    ]);
  });

  it('counts a failed delete batch without throwing', async () => {
    const objects = messageKeys('018f0000-0000-7000-8000-000000000040').map((key) => ({ key, uploaded: OLD }));
    const { bucket } = fakeBucket(objects, { failDeletes: true });
    const onError = vi.fn();

    const result = await sweepOrphanObjects({
      bucket,
      isMessageReferenced: async () => false,
      isSendJobReferenced: async () => false,
      now: NOW,
      onError,
    });

    expect(result).toMatchObject({ scanned: 3, deleted: 0, failed: 3 });
    expect(onError).toHaveBeenCalledTimes(3);
  });
});
