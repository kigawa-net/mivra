import { describe, it, expect, vi } from 'vitest';
import { queries } from './queries.js';

describe('Database Queries', () => {
  it('should find user by OIDC issuer and subject', async () => {
    const mockFirst = vi.fn().mockResolvedValue({
      id: '018f0000-0000-7000-8000-000000000001',
      email: 'user@example.com',
      oidc_issuer: 'https://auth.example.com',
      oidc_subject: 'sub-123',
    });
    const mockBind = vi.fn().mockReturnValue({ first: mockFirst });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const user = await queries.findUserByOidc(mockDb, 'https://auth.example.com', 'sub-123');

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('SELECT * FROM users WHERE oidc_issuer = ?'));
    expect(mockBind).toHaveBeenCalledWith('https://auth.example.com', 'sub-123');
    expect(user?.email).toBe('user@example.com');
  });

  it('finds a user by email and updates the OIDC subject', async () => {
    const mockFirst = vi.fn().mockResolvedValue({
      id: '018f0000-0000-7000-8000-000000000003',
      email: 'account@kigawa.net',
    });
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ first: mockFirst, run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const user = await queries.findUserByEmail(mockDb, 'Account@Kigawa.net');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('LOWER(email) = LOWER(?)'));
    expect(user?.email).toBe('account@kigawa.net');

    await queries.updateUserOidc(mockDb, '018f0000-0000-7000-8000-000000000003',
      'https://user.kigawa.net/realms/kigawa-net', 'sub-123');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET oidc_issuer'));
    expect(mockRun).toHaveBeenCalledOnce();
  });

  it('should list mailbox messages with pagination cursor', async () => {
    const mockAll = vi.fn().mockResolvedValue({
      results: [
        {
          id: '018f0000-0000-7000-8000-000000000002',
          mailbox_id: 'mbx-1',
          subject: 'Test Subject',
          folder: 'inbox',
        },
      ],
    });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const results = await queries.listMailboxMessages(mockDb, 'mbx-1', { folder: 'inbox', limit: 10, beforeCreatedAt: '2026-01-01T00:00:00.000Z' });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('AND mm.created_at < ?'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'inbox', expect.any(String), '2026-01-01T00:00:00.000Z', 10);
    expect(results).toHaveLength(1);
    expect(results[0].subject).toBe('Test Subject');
  });

  it('filters unread-only mailbox messages', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listMailboxMessages(mockDb, 'mbx-1', { folder: 'inbox', limit: 10, unreadOnly: true });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.is_read = 0'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'inbox', expect.any(String), 10);
  });

  it('filters starred-only mailbox messages and counts attachments', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listMailboxMessages(mockDb, 'mbx-1', { folder: 'inbox', limit: 10, starredOnly: true });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.is_starred = 1'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('AS attachment_count'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'inbox', expect.any(String), 10);
  });

  it('lists only active snoozes in the virtual snoozed folder', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listMailboxMessages(mockDb, 'mbx-1', { folder: 'snoozed', limit: 10 });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.snoozed_until IS NOT NULL'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.snoozed_until > ?'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', expect.any(String), 10);
  });

  it('sets a snooze timestamp', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.updateMailboxMessage(mockDb, 'mm-1', { snoozed_until: '2026-12-05T00:00:00.000Z' });
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('snoozed_until = ?'));
    expect(mockBind).toHaveBeenCalledWith('2026-12-05T00:00:00.000Z', 'mm-1');
  });

  it('lists due scheduled jobs and claims them once', async () => {
    const results = [{ id: 'job-1' }];
    const all = vi.fn().mockResolvedValue({ results });
    const run = vi.fn().mockResolvedValue({ meta: { changes: 1 } });
    const bind = vi.fn().mockReturnValue({ all, run });
    const prepare = vi.fn().mockReturnValue({ bind });
    const mockDb = { prepare } as unknown as D1Database;

    const jobs = await queries.listDueScheduledSendJobs(mockDb, '2026-12-04T00:00:00.000Z', 10);
    expect(jobs).toEqual(results);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('enqueued_at IS NULL'));

    expect(await queries.claimScheduledSendJob(mockDb, 'job-1', '2026-12-04T00:00:00.000Z')).toBe(true);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('enqueued_at = ?'));
  });

  it('lists scheduled sends with their subject and recipients', async () => {
    const results = [{ id: 'job-1', scheduled_at: '2026-12-05T00:00:00.000Z', subject: 'later', recipients: 'a@example.com' }];
    const all = vi.fn().mockResolvedValue({ results });
    const first = vi.fn().mockResolvedValue({ count: 1 });
    const bind = vi.fn().mockReturnValue({ all, first });
    const prepare = vi.fn().mockReturnValue({ bind });
    const mockDb = { prepare } as unknown as D1Database;

    expect(await queries.listScheduledSendJobs(mockDb, 'mbx-1', 'tenant', 10)).toEqual(results);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('GROUP_CONCAT'));
    expect(await queries.countScheduledSendJobs(mockDb, 'mbx-1', 'tenant')).toBe(1);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining('COUNT(*)'));
  });

  it('stamps trashed_at when a message enters the trash and clears it when it leaves', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.updateMailboxMessage(mockDb, 'mm-1', { folder: 'trash' });
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('COALESCE(trashed_at, ?)'));
    expect(mockBind.mock.calls[0][0]).toBe('trash');
    expect(typeof mockBind.mock.calls[0][1]).toBe('string');

    await queries.updateMailboxMessage(mockDb, 'mm-1', { folder: 'inbox' });
    expect(mockPrepare).toHaveBeenLastCalledWith(expect.stringContaining('trashed_at = NULL'));
  });

  it('lists expired trash placements with their tenant and size', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listExpiredTrash(mockDb, '2026-11-02T00:00:00.000Z', 50);

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining("mm.folder = 'trash'"));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.trashed_at < ?'));
    expect(mockBind).toHaveBeenCalledWith('2026-11-02T00:00:00.000Z', 50);
  });

  it('filters by attachment and a placement date range', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listMailboxMessages(mockDb, 'mbx-1', {
      folder: 'inbox',
      limit: 10,
      hasAttachmentOnly: true,
      after: '2026-11-01T00:00:00.000Z',
      until: '2026-12-01T00:00:00.000Z',
    });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('EXISTS ('));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.created_at >= ?'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.created_at < ?'));
    expect(mockBind).toHaveBeenCalledWith(
      'mbx-1', 'inbox', expect.any(String), '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 10,
    );
  });

  it('upserts auto-reply settings and checks the per-sender throttle', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ present: 1 });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun, first: mockFirst });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const row = {
      mailbox_id: 'mbx-1', enabled: 1, subject: 'Out of office', body: 'back soon', updated_at: '2026-12-02T00:00:00.000Z',
    };
    expect(await queries.getMailboxAutoReply(mockDb, 'mbx-1')).toBeNull();
    await queries.upsertMailboxAutoReply(mockDb, row);
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(mailbox_id) DO UPDATE'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 1, 'Out of office', 'back soon', '2026-12-02T00:00:00.000Z');

    expect(await queries.hasRecentAutoReply(mockDb, 'mbx-1', 'a@example.com', '2026-12-01T00:00:00.000Z')).toBe(true);
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'a@example.com', '2026-12-01T00:00:00.000Z');

    await queries.recordAutoReply(mockDb, 'mbx-1', 'a@example.com', '2026-12-02T00:00:00.000Z');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(mailbox_id, recipient)'));
  });

  it('marks selected messages read and returns the changed count', async () => {
    const mockRun = vi.fn().mockResolvedValue({ meta: { changes: 2 } });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const updated = await queries.markMessagesRead(mockDb, 'mbx-1', ['mm-1', 'mm-2'], true);

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('UPDATE mailbox_messages SET is_read = ?'));
    expect(mockBind).toHaveBeenCalledWith(1, 'mbx-1', 'mm-1', 'mm-2');
    expect(updated).toBe(2);
  });

  it('upserts a push subscription on user/endpoint conflict', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.upsertPushSubscription(mockDb, {
      id: 'sub-1',
      user_id: 'user-1',
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      p256dh: 'p256',
      auth: 'auth',
      created_at: '2026-12-01T00:00:00.000Z',
    });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO push_subscriptions'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(user_id, endpoint)'));
    expect(mockBind).toHaveBeenCalledWith(
      'sub-1', 'user-1', 'https://fcm.googleapis.com/fcm/send/abc', 'p256', 'auth', '2026-12-01T00:00:00.000Z'
    );
  });

  it('lists push subscriptions for a mailbox via members and tenant admins', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [{ id: 'sub-1' }] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const subs = await queries.listPushSubscriptionsForMailbox(mockDb, 'mbx-1');

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('FROM push_subscriptions'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'mbx-1');
    expect(subs).toHaveLength(1);
  });

  it('returns null for the latest inbox lookup without mailboxes', async () => {
    const mockPrepare = vi.fn();
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    expect(await queries.findLatestInboxInMailboxes(mockDb, [])).toBeNull();
    expect(mockPrepare).not.toHaveBeenCalled();
  });

  it('finds the newest inbox message across mailboxes', async () => {
    const row = { mailbox_id: 'mbx-1', subject: 'Hello' };
    const mockFirst = vi.fn().mockResolvedValue(row);
    const mockBind = vi.fn().mockReturnValue({ first: mockFirst });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const latest = await queries.findLatestInboxInMailboxes(mockDb, ['mbx-1', 'mbx-2']);

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.mailbox_id IN (?, ?)'));
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'mbx-2');
    expect(latest?.subject).toBe('Hello');
  });
});

describe('Admin list search', () => {
  it('adds LIKE conditions and escapes wildcards', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listTenants(mockDb, 10, undefined, '50%off');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('name LIKE ?'));
    expect(mockBind).toHaveBeenLastCalledWith('%50\\%off%', '%50\\%off%', 11);

    await queries.listUsers(mockDb, undefined, 10, undefined, 'aoi');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('email LIKE ?'));
    expect(mockBind).toHaveBeenLastCalledWith('%aoi%', '%aoi%', '%aoi%', 11);

    await queries.listDomains(mockDb, 't1', 10, undefined, 'example');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('domain LIKE ?'));
    expect(mockBind).toHaveBeenLastCalledWith('t1', '%example%', 11);

    await queries.listMailboxes(mockDb, 't1', 10, undefined, 'info');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('address LIKE ?'));
    expect(mockBind).toHaveBeenLastCalledWith('t1', '%info%', 11);
  });
});

describe('Admin list status filters', () => {
  it('adds a status condition to every list query', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listTenants(mockDb, 10, undefined, undefined, 'active');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('status = ?'));
    expect(mockBind).toHaveBeenLastCalledWith('active', 11);

    await queries.listUsers(mockDb, 't1', 10, undefined, undefined, 'suspended');
    expect(mockBind).toHaveBeenLastCalledWith('t1', 'suspended', 11);

    await queries.listDomains(mockDb, 't1', 10, undefined, undefined, 'pending');
    expect(mockBind).toHaveBeenLastCalledWith('t1', 'pending', 11);

    await queries.listMailboxes(mockDb, 't1', 10, undefined, undefined, 'disabled');
    expect(mockBind).toHaveBeenLastCalledWith('t1', 'disabled', 11);
  });
});

describe('Audit log date range', () => {
  it('adds from/to bounds in order before the limit', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listAuditLog(mockDb, 10, undefined, {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    });

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('created_at >= ?'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('created_at <= ?'));
    expect(mockBind).toHaveBeenLastCalledWith('2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 11);
  });
});

describe('User mailboxes', () => {
  it('joins memberships with mailbox details', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [{ id: 'mm1', address: 'a@example.com', mailbox_status: 'active' }] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const rows = await queries.listUserMailboxes(mockDb, 'u1');

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('INNER JOIN mailboxes'));
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('mm.user_id = ?'));
    expect(mockBind).toHaveBeenCalledWith('u1');
    expect(rows[0].address).toBe('a@example.com');
  });
});

describe('Alias search', () => {
  it('filters by source_address with an escaped LIKE', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listAliases(mockDb, 't1', 10, undefined, 'info');

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('a.source_address LIKE ?'));
    expect(mockBind).toHaveBeenLastCalledWith('t1', '%info%', 11);
  });
});

describe('Admin list without tenant', () => {
  it('omits the tenant condition and keeps search/status', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.listDomains(mockDb, undefined, 10, undefined, 'example');
    expect(mockPrepare).toHaveBeenLastCalledWith(expect.not.stringContaining('tenant_id = ?'));
    expect(mockBind).toHaveBeenLastCalledWith('%example%', 11);

    await queries.listMailboxes(mockDb, undefined, 10, undefined, 'info', 'active');
    expect(mockPrepare).toHaveBeenLastCalledWith(expect.not.stringContaining('tenant_id = ?'));
    expect(mockBind).toHaveBeenLastCalledWith('%info%', 'active', 11);
  });
});


describe('Labels and filters', () => {
  it('lists labels with counts and replaces a message label set', async () => {
    const labels = [{ id: 'label-1', name: '顧客', color: '#4f7cff', message_count: 2 }];
    const mockAll = vi.fn().mockResolvedValue({ results: labels });
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll, run: mockRun, first: vi.fn() });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    expect(await queries.listLabels(mockDb, 'box-1', 'tenant-1')).toEqual(labels);
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('FROM labels l'));

    await queries.setMessageLabels(mockDb, 'row-1', ['label-1', 'label-2'], 'now');
    expect(mockPrepare).toHaveBeenCalledWith('DELETE FROM mailbox_message_labels WHERE mailbox_message_id = ?');
    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('INSERT OR IGNORE INTO mailbox_message_labels'));
    expect(mockRun).toHaveBeenCalledTimes(3);
  });

  it('lists enabled filters for the parser', async () => {
    const filters = [{ id: 'f1', field: 'from', value: '@example.com' }];
    const mockAll = vi.fn().mockResolvedValue({ results: filters });
    const mockDb = {
      prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ all: mockAll }) }),
    } as unknown as D1Database;

    expect(await queries.listEnabledMailFilters(mockDb, 'box-1')).toEqual(filters);
    expect(mockAll).toHaveBeenCalled();
  });
});

describe('Filter updates', () => {
  it('writes only the supplied columns, scoped to the mailbox and tenant', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.updateMailFilter(mockDb, 'box-1', 'filter-1', 'tenant-1', {
      value: '@example.com', enabled: 0,
    });

    expect(mockPrepare).toHaveBeenCalledWith(
      'UPDATE mail_filters SET value = ?, enabled = ? WHERE id = ? AND mailbox_id = ? AND tenant_id = ?'
    );
    expect(mockBind).toHaveBeenCalledWith('@example.com', 0, 'filter-1', 'box-1', 'tenant-1');
  });

  it('does nothing when there is nothing to update', async () => {
    const prepare = vi.fn();
    const mockDb = { prepare } as unknown as D1Database;
    await queries.updateMailFilter(mockDb, 'box-1', 'filter-1', 'tenant-1', {});
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe('Label updates', () => {
  it('updates the supplied label columns scoped to the mailbox', async () => {
    const mockRun = vi.fn().mockResolvedValue({ success: true });
    const mockBind = vi.fn().mockReturnValue({ run: mockRun });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    await queries.updateLabel(mockDb, 'box-1', 'label-1', 'tenant-1', { name: '取引先', color: '#d98324' });
    expect(mockPrepare).toHaveBeenCalledWith(
      'UPDATE labels SET name = ?, color = ? WHERE id = ? AND mailbox_id = ? AND tenant_id = ?'
    );
    expect(mockBind).toHaveBeenCalledWith('取引先', '#d98324', 'label-1', 'box-1', 'tenant-1');
  });
});

describe('Structured search', () => {
  function setup() {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    return { mockDb: { prepare: mockPrepare } as unknown as D1Database, mockPrepare, mockBind };
  }

  it('matches free text against the subject or any address field', async () => {
    const { mockDb, mockPrepare, mockBind } = setup();
    await queries.listMailboxMessages(mockDb, 'mbx-1', { folder: 'inbox', limit: 10, search: '請求' });
    const sql = mockPrepare.mock.calls[0][0] as string;
    expect(sql).toContain("m.subject LIKE ? ESCAPE '\\'");
    expect(sql).toContain('ma.type IN (?, ?, ?, ?, ?)');
    expect(mockBind).toHaveBeenCalledWith('mbx-1', '%請求%', 'from', 'to', 'cc', 'bcc', 'reply_to', '%請求%', '%請求%', expect.any(String), 10);
  });

  it('narrows to a single address field', async () => {
    const { mockDb, mockPrepare, mockBind } = setup();
    await queries.listMailboxMessages(mockDb, 'mbx-1', {
      folder: 'inbox', limit: 10,
      searchTerms: [{ field: 'to', value: 'me@example.com' }, { field: 'subject', value: '請求' }],
    });
    const sql = mockPrepare.mock.calls[0][0] as string;
    expect(sql).toContain('ma.type IN (?)');
    expect(sql).toContain("m.subject LIKE ? ESCAPE '\\'");
    expect(sql).not.toContain('(?, ?, ?, ?, ?)');
    expect(mockBind).toHaveBeenCalledWith('mbx-1', 'to', '%me@example.com%', '%me@example.com%', '%請求%', expect.any(String), 10);
  });

  it('escapes LIKE wildcards in the term', async () => {
    const { mockDb, mockBind } = setup();
    await queries.listMailboxMessages(mockDb, 'mbx-1', {
      folder: 'inbox', limit: 10, searchTerms: [{ field: 'subject', value: '100%' }],
    });
    expect(mockBind).toHaveBeenCalledWith('mbx-1', '%100\\%%', expect.any(String), 10);
  });

  it('spans folders when searching and hides snoozed mail', async () => {
    const { mockDb, mockPrepare } = setup();
    await queries.listMailboxMessages(mockDb, 'mbx-1', {
      folder: 'inbox', limit: 10, searchTerms: [{ field: 'any', value: 'x' }],
    });
    const sql = mockPrepare.mock.calls[0][0] as string;
    expect(sql).not.toContain('mm.folder = ?');
    expect(sql).toContain('mm.snoozed_until <= ?');
  });

  it('reads the subject and recipients of a send copy for webhook payloads', async () => {
    const mockFirst = vi.fn().mockResolvedValue({
      subject: '請求書',
      recipients_json: '["bob@example.com","carol@example.com"]',
    });
    const mockBind = vi.fn().mockReturnValue({ first: mockFirst });
    const mockPrepare = vi.fn().mockReturnValue({ bind: mockBind });
    const mockDb = { prepare: mockPrepare } as unknown as D1Database;

    const context = await queries.getSendJobMessageContext(mockDb, 'msg-9');

    expect(mockPrepare).toHaveBeenCalledWith(expect.stringContaining('json_group_array'));
    expect(mockBind).toHaveBeenCalledWith('msg-9');
    expect(context).toEqual({ subject: '請求書', to: ['bob@example.com', 'carol@example.com'] });
  });

  it('returns empty metadata when a send has no linked message', async () => {
    const mockDb = { prepare: vi.fn() } as unknown as D1Database;
    expect(await queries.getSendJobMessageContext(mockDb, null)).toEqual({ subject: null, to: [] });
    expect(mockDb.prepare).not.toHaveBeenCalled();

    const mockFirst = vi.fn().mockResolvedValue(null);
    const mockBind = vi.fn().mockReturnValue({ first: mockFirst });
    const found: D1Database = { prepare: vi.fn().mockReturnValue({ bind: mockBind }) } as unknown as D1Database;
    expect(await queries.getSendJobMessageContext(found, 'msg-missing'))
      .toEqual({ subject: null, to: [] });
  });
});
