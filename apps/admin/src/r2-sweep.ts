import { StorageKeys } from '@mivra/storage';

/** Minimal R2 view used by the sweeper (easier to fake in tests than the full R2Bucket). */
export interface SweepBucket {
  list(options: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{ objects: { key: string; uploaded?: Date | string | number | null }[]; truncated: boolean; cursor?: string }>;
  delete(keys: string[]): Promise<void>;
}

export interface SweepOptions {
  bucket: SweepBucket;
  isMessageReferenced(id: string): Promise<boolean>;
  isSendJobReferenced(id: string): Promise<boolean>;
  /** Reference time for the age guard (tests inject a fixed clock). */
  now?: Date;
  /** Never delete objects younger than this; defaults to 24 hours. */
  minAgeMs?: number;
  /** Upper bound of listed objects per run; defaults to 500. */
  maxScanned?: number;
  pageSize?: number;
  /** Key prefix to scan; defaults to every tenant object. */
  prefix?: string;
  onError?(error: unknown, key: string): void;
}

export interface SweepResult {
  scanned: number;
  deleted: number;
  kept: number;
  ignored: number;
  failed: number;
}

const DEFAULT_MIN_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_SCANNED = 500;
const DEFAULT_PAGE_SIZE = 100;
/** R2 accepts at most 1000 keys per delete call. */
const DELETE_BATCH_SIZE = 100;

function uploadedTime(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * Deletes R2 objects under `tenants/` that no longer have a D1 row.
 *
 * Only objects older than `minAgeMs` are considered, so a key written just before
 * its D1 insert (receiver/parser/draft flows) is never mistaken for an orphan.
 * Unknown key shapes and referenced objects are left untouched.
 */
export async function sweepOrphanObjects(options: SweepOptions): Promise<SweepResult> {
  const {
    bucket,
    isMessageReferenced,
    isSendJobReferenced,
    now = new Date(),
    minAgeMs = DEFAULT_MIN_AGE_MS,
    maxScanned = DEFAULT_MAX_SCANNED,
    pageSize = DEFAULT_PAGE_SIZE,
    prefix = 'tenants/',
    onError,
  } = options;

  const result: SweepResult = { scanned: 0, deleted: 0, kept: 0, ignored: 0, failed: 0 };
  const messageCache = new Map<string, Promise<boolean>>();
  const sendJobCache = new Map<string, Promise<boolean>>();
  const orphans: string[] = [];
  let cursor: string | undefined;
  const cutoff = now.getTime() - minAgeMs;

  // Bounded scan: a run never lists more than maxScanned objects.
  while (result.scanned < maxScanned) {
    const page = await bucket.list({
      prefix,
      cursor,
      limit: Math.min(pageSize, maxScanned - result.scanned),
    });

    for (const object of page.objects) {
      result.scanned += 1;
      const uploaded = uploadedTime(object.uploaded);
      if (uploaded === null || uploaded > cutoff) {
        result.kept += 1;
        continue;
      }

      const parsed = StorageKeys.parseKey(object.key);
      if (!parsed) {
        result.ignored += 1;
        continue;
      }

      if (parsed.type === 'message') {
        let referenced = messageCache.get(parsed.id);
        if (!referenced) {
          referenced = isMessageReferenced(parsed.id);
          messageCache.set(parsed.id, referenced);
        }
        if (await referenced) {
          result.kept += 1;
        } else {
          orphans.push(object.key);
        }
      } else {
        let referenced = sendJobCache.get(parsed.id);
        if (!referenced) {
          referenced = isSendJobReferenced(parsed.id);
          sendJobCache.set(parsed.id, referenced);
        }
        if (await referenced) {
          result.kept += 1;
        } else {
          orphans.push(object.key);
        }
      }
    }

    if (!page.truncated || !page.cursor) break;
    cursor = page.cursor;
  }

  for (let index = 0; index < orphans.length; index += DELETE_BATCH_SIZE) {
    const batch = orphans.slice(index, index + DELETE_BATCH_SIZE);
    try {
      await bucket.delete(batch);
      result.deleted += batch.length;
    } catch (error) {
      result.failed += batch.length;
      for (const key of batch) onError?.(error, key);
    }
  }

  return result;
}
