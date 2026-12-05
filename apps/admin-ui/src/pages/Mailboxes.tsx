import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, type Alias, type Mailbox, type MailboxMember, type User } from '../api';
import { BulkBar, EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap, TenantSelect } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, runBatched, useFlash, usePagedList, useTenantContext } from '../hooks';

const STATUSES = ['active', 'disabled'] as const;
const MEMBER_ROLES = ['owner', 'member', 'viewer'] as const;
const GIB = 1024 * 1024 * 1024;

/** Compact used/quota meter; turns amber near the limit and red when over quota. */
function Usage({ used, quota }: { used: number; quota: number }) {
  const percent = quota > 0 ? Math.round((used / quota) * 100) : 0;
  const filled = Math.max(0, Math.min(100, percent));
  const tone = percent >= 100 ? 'over' : percent >= 90 ? 'high' : '';
  return (
    <span className="usage" title={`${Math.round(used / GIB)} / ${Math.round(quota / GIB)} GiB（${percent}%）`}>
      <span className="usage-text">{Math.round(used / GIB)} / {Math.round(quota / GIB)} GiB</span>
      <span className={`usage-bar ${tone}`} role="img" aria-label={`使用率 ${percent}%`}>
        <span style={{ width: `${filled}%` }} />
      </span>
    </span>
  );
}

export default function Mailboxes() {
  const { tenants, tenantId, setTenantId } = useTenantContext();
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const statusFilter = params.get('status') ?? '';
  const [query, setQuery] = useState(search);
  useEffect(() => { setQuery(search); }, [search]);
  const applySearch = (value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set('q', value); else next.delete('q');
      return next;
    });
    setChecked(new Set());
  };
  const applyStatus = (value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set('status', value); else next.delete('status');
      return next;
    });
    setChecked(new Set());
  };
  const users = usePagedList<User>('/users', { limit: '100' });
  const list = usePagedList<Mailbox>('/mailboxes', { tenantId: tenantId || undefined, q: search || undefined, status: statusFilter || undefined, limit: '50' });

  const [address, setAddress] = useState('');
  const [quotaGib, setQuotaGib] = useState('10');
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<Mailbox | null>(null);
  const [members, setMembers] = useState<MailboxMember[]>([]);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [memberUserId, setMemberUserId] = useState('');
  const [memberRole, setMemberRole] = useState<(typeof MEMBER_ROLES)[number]>('member');
  const [editingQuota, setEditingQuota] = useState<string | null>(null);
  const [quotaDraft, setQuotaDraft] = useState('');
  const [error, setError] = useState('');
  const [memberError, setMemberError] = useState('');
  const [memberBusy, setMemberBusy] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const clearFilters = () => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('q');
      next.delete('status');
      return next;
    });
    setChecked(new Set());
  };
  const [status, flash] = useFlash();
  const [memberStatus, flashMember] = useFlash(3000);
  const panelRef = useRef<HTMLElement | null>(null);

  // Bring the member panel into view after it opens, whatever the scroll position.
  useEffect(() => {
    if (!selected) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [selected]);

  const tenantName = (id: string) => tenants.items.find((tenant) => tenant.id === id)?.name;
  const exportCsv = () => downloadCsv(
    `mailboxes-${csvStamp()}.csv`,
    ['アドレス', 'テナント', '状態', '使用量 (GiB)', '容量 (GiB)', '作成日時'],
    list.items.map((m) => [m.address, tenantName(m.tenant_id) ?? m.tenant_id, m.status, Math.round(m.used_bytes / GIB), Math.round(m.quota_bytes / GIB), formatDateTime(m.created_at)]),
  );
  const run = async (action: () => Promise<unknown>, message?: string) => {
    setError('');
    flash('');
    try { await action(); setChecked(new Set()); if (message) flash(message); } catch (err) { setError(errorText(err)); }
  };

  function toggleCheck(id: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleCheckAll() {
    setChecked((previous) => list.items.length > 0 && list.items.every((mailbox) => previous.has(mailbox.id))
      ? new Set()
      : new Set(list.items.map((mailbox) => mailbox.id)));
  }
  async function bulkStatus(next: 'active' | 'disabled') {
    if (checked.size === 0) return;
    if (next === 'disabled' && !window.confirm(`${checked.size} 件のメールボックスを停止しますか？`)) return;
    setBulkBusy(true);
    setError('');
    flash('');
    try {
      const ids = [...checked];
      await runBatched(ids, (id) => api('PATCH', `/mailboxes/${id}`, { status: next }));
      setChecked(new Set());
      await list.reload();
      flash(next === 'active' ? `${ids.length}件のメールボックスを有効化しました` : `${ids.length}件のメールボックスを停止しました`);
    } catch (err) {
      setError(errorText(err));
      await list.reload();
    } finally {
      setBulkBusy(false);
    }
  }

  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const gib = Number(quotaGib);
      await api('POST', '/mailboxes', {
        tenant_id: tenantId,
        address,
        quota_bytes: (Number.isFinite(gib) && gib > 0 ? gib : 10) * GIB,
      });
      setAddress('');
      setShowCreate(false);
      await list.reload();
    }, 'メールボックスを作成しました');
  };

  const setStatus = async (id: string, next: Mailbox['status']) => {
    await run(async () => { await api('PATCH', `/mailboxes/${id}`, { status: next }); await list.reload(); }, 'メールボックスの状態を変更しました');
  };

  const remove = (m: Mailbox) => {
    if (!window.confirm(`${m.address} を削除しますか?`)) return;
    void run(async () => { await api('DELETE', `/mailboxes/${m.id}`); await list.reload(); }, 'メールボックスを削除しました');
  };

  const saveQuota = (id: string) => {
    const gib = Number(quotaDraft);
    void run(async () => {
      await api('PATCH', `/mailboxes/${id}`, { quota_bytes: Math.max(1, Number.isFinite(gib) ? gib : 1) * GIB });
      setEditingQuota(null);
      await list.reload();
    }, '容量を変更しました');
  };

  const openMembers = async (mailbox: Mailbox) => {
    if (selected?.id === mailbox.id) { setSelected(null); return; }
    setMemberBusy(true);
    setMemberError('');
    setError('');
    try {
      const [memberResult, aliasResult] = await Promise.all([
        api<{ items: MailboxMember[] }>('GET', `/mailboxes/${mailbox.id}/members`),
        api<{ items: Alias[] }>('GET', `/mailboxes/${mailbox.id}/aliases`),
      ]);
      setSelected(mailbox);
      setMembers(memberResult.items);
      setAliases(aliasResult.items);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setMemberBusy(false);
    }
  };

  const reloadMembers = async () => {
    if (!selected) return;
    const result = await api<{ items: MailboxMember[] }>('GET', `/mailboxes/${selected.id}/members`);
    setMembers(result.items);
  };

  /** Member operations report their own errors inside the panel, where the action happened. */
  const runMember = async (action: () => Promise<unknown>, message?: string) => {
    setMemberBusy(true);
    setMemberError('');
    flashMember('');
    try {
      await action();
      if (message) flashMember(message);
    } catch (err) {
      setMemberError(errorText(err));
    } finally {
      setMemberBusy(false);
    }
  };

  const addMember = (e: FormEvent) => {
    e.preventDefault();
    if (!memberUserId) return;
    void runMember(async () => {
      await api('POST', `/mailboxes/${selected?.id}/members`, { user_id: memberUserId, role: memberRole });
      setMemberUserId('');
      await reloadMembers();
    }, 'メンバーを追加しました');
  };

  const removeMember = (userId: string) => {
    void runMember(async () => {
      await api('DELETE', `/mailboxes/${selected?.id}/members/${userId}`);
      await reloadMembers();
    }, 'メンバーを解除しました');
  };

  const closeMembers = () => { setSelected(null); setMemberError(''); };

  return (
    <section>
      <PageHeader
        title="メールボックス"
        description="メールボックスの容量・状態・メンバーを管理します。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
          <button className="primary" disabled={!tenantId} title={tenantId ? undefined : 'テナントを選択すると作成できます'} onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>
        </>}
      />
      <div className="list-filters">
        <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setSelected(null); setChecked(new Set()); setShowCreate(false); }} placeholder="すべてのテナント" />
        <SearchBox value={query} onChange={setQuery} onSearch={applySearch} placeholder="アドレスで検索（全テナント）" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={applyStatus} />
      </div>
      {tenantId && showCreate && (
        <form className="inline-form" onSubmit={create}>
          <label>アドレス<input value={address} onChange={(e) => setAddress(e.target.value)} required placeholder="user@example.com" /></label>
          <label>容量 (GiB)<input type="number" min="1" step="1" value={quotaGib} onChange={(e) => setQuotaGib(e.target.value)} /></label>
          <button className="primary" type="submit">作成</button>
        </form>
      )}
      <Notice error={error || list.error} status={status} />
      {checked.size > 0 && <BulkBar count={checked.size}>
        <button type="button" onClick={() => void bulkStatus('active')} disabled={bulkBusy}>有効化</button>
        <button type="button" className="danger" onClick={() => void bulkStatus('disabled')} disabled={bulkBusy}>停止</button>
        <button type="button" onClick={() => setChecked(new Set())} disabled={bulkBusy}>解除</button>
      </BulkBar>}
      <TableWrap>
        <table className="stack-table has-check">
          <thead><tr>
            <th className="check-col"><input type="checkbox" checked={list.items.length > 0 && list.items.every((m) => checked.has(m.id))} onChange={toggleCheckAll} disabled={list.loading || list.items.length === 0} aria-label="表示中のメールボックスをすべて選択" /></th>
            <th>アドレス</th><th>テナント</th><th>状態</th><th>使用量</th><th /></tr></thead>
          <tbody>
            {list.items.map((m) => (
              <tr key={m.id}>
                <td className="check-col"><input type="checkbox" checked={checked.has(m.id)} onChange={() => toggleCheck(m.id)} aria-label={`${m.address}を選択`} /></td>
                <td data-label="アドレス">{m.address}</td>
                <td data-label="テナント">{tenantName(m.tenant_id) ?? m.tenant_id.slice(0, 8)}</td>
                <td data-label="状態"><StatusSelect label={`${m.address} の状態`} value={m.status} options={STATUSES} onChange={(s) => void setStatus(m.id, s)} /></td>
                <td data-label="使用量">
                  <Usage used={m.used_bytes} quota={m.quota_bytes} />{' '}
                  {editingQuota === m.id ? (
                    <>
                      <input className="quota-input" type="number" min="1" step="1" autoFocus value={quotaDraft} title="Enter で保存、Esc でキャンセル" onChange={(e) => setQuotaDraft(e.target.value)} onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); saveQuota(m.id); }
                        else if (e.key === 'Escape') setEditingQuota(null);
                      }} />{' '}
                      <button className="primary" onClick={() => saveQuota(m.id)}>保存</button>{' '}
                      <button onClick={() => setEditingQuota(null)}>キャンセル</button>
                    </>
                  ) : (
                    <button onClick={() => { setEditingQuota(m.id); setQuotaDraft(String(Math.round(m.quota_bytes / GIB))); }}>容量変更</button>
                  )}
                </td>
                <td className="actions-col">
                  <div className="row-actions">
                    <button onClick={() => void openMembers(m)} disabled={memberBusy}>{selected?.id === m.id ? '閉じる' : 'メンバー'}</button>
                    <button className="danger" onClick={() => remove(m)}>削除</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && (search || statusFilter
        ? <EmptyState icon="mailboxes" title="該当するメールボックスがありません。"><button type="button" onClick={clearFilters}>絞り込みを解除</button></EmptyState>
        : <EmptyState icon="mailboxes" title="メールボックスがありません。">{tenantId && <button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button>}</EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />

      {selected && (
        <section className="panel" ref={panelRef} aria-label={`メンバー: ${selected.address}`}>
          <div className="panel-heading">
            <h3>メンバー: {selected.address}</h3>
            <button type="button" onClick={closeMembers}>閉じる</button>
          </div>
          <Notice error={memberError} status={memberStatus} />
          <form className="inline-form" onSubmit={addMember}>
            <label>ユーザー
              <select value={memberUserId} onChange={(e) => setMemberUserId(e.target.value)} required>
                <option value="">選択してください</option>
                {users.items.map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
              </select>
            </label>
            <label>ロール
              <select value={memberRole} onChange={(e) => setMemberRole(e.target.value as (typeof MEMBER_ROLES)[number])}>
                {MEMBER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <button className="primary" type="submit" disabled={memberBusy || !memberUserId}>追加</button>
          </form>
          <TableWrap>
            <table className="stack-table">
              <thead><tr><th>メール</th><th>名前</th><th>ロール</th><th /></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td data-label="メール">{m.email}</td><td data-label="名前">{m.name ?? ''}</td><td data-label="ロール">{m.role}</td>
                    <td className="actions-col"><div className="row-actions"><button className="danger" onClick={() => removeMember(m.user_id)} disabled={memberBusy}>解除</button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {members.length === 0 && <EmptyState icon="users" title="メンバーがいません。" />}

          <h3 className="panel-subheading">エイリアス: {selected.address}</h3>
          {aliases.length > 0 ? (
            <TableWrap>
              <table className="stack-table">
                <thead><tr><th>受け取るアドレス</th><th>作成日時</th></tr></thead>
                <tbody>
                  {aliases.map((alias) => (
                    <tr key={alias.id}>
                      <td data-label="受け取るアドレス">{alias.source_address}</td>
                      <td data-label="作成日時">{formatDateTime(alias.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : <EmptyState icon="aliases" title="このメールボックス宛のエイリアスはありません。" />}
        </section>
      )}
    </section>
  );
}
