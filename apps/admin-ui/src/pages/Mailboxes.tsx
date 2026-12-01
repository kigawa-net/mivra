import { useState, type FormEvent } from 'react';
import { api, type Mailbox, type MailboxMember, type User } from '../api';
import { EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap, TenantSelect } from '../components';
import { errorText, usePagedList, useTenantContext } from '../hooks';

const STATUSES = ['active', 'disabled'] as const;
const MEMBER_ROLES = ['owner', 'member', 'viewer'] as const;
const GIB = 1024 * 1024 * 1024;

export default function Mailboxes() {
  const { tenants, tenantId, setTenantId } = useTenantContext();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const users = usePagedList<User>('/users', { limit: '100' });
  const list = usePagedList<Mailbox>('/mailboxes', { tenantId, q: search || undefined, status: statusFilter || undefined, limit: '50' }, tenantId !== '');

  const [address, setAddress] = useState('');
  const [quotaGib, setQuotaGib] = useState('10');
  const [selected, setSelected] = useState<Mailbox | null>(null);
  const [members, setMembers] = useState<MailboxMember[]>([]);
  const [memberUserId, setMemberUserId] = useState('');
  const [memberRole, setMemberRole] = useState<(typeof MEMBER_ROLES)[number]>('member');
  const [editingQuota, setEditingQuota] = useState<string | null>(null);
  const [quotaDraft, setQuotaDraft] = useState('');
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); } catch (err) { setError(errorText(err)); }
  };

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
      await list.reload();
    });
  };

  const setStatus = async (id: string, status: Mailbox['status']) => {
    await run(async () => { await api('PATCH', `/mailboxes/${id}`, { status }); await list.reload(); });
  };

  const remove = (m: Mailbox) => {
    if (!window.confirm(`${m.address} を削除しますか?`)) return;
    void run(async () => { await api('DELETE', `/mailboxes/${m.id}`); await list.reload(); });
  };

  const saveQuota = (id: string) => {
    const gib = Number(quotaDraft);
    void run(async () => {
      await api('PATCH', `/mailboxes/${id}`, { quota_bytes: Math.max(1, Number.isFinite(gib) ? gib : 1) * GIB });
      setEditingQuota(null);
      await list.reload();
    });
  };

  const openMembers = async (mailbox: Mailbox) => {
    await run(async () => {
      const result = await api<{ items: MailboxMember[] }>('GET', `/mailboxes/${mailbox.id}/members`);
      setSelected(mailbox);
      setMembers(result.items);
    });
  };

  const reloadMembers = async () => {
    if (!selected) return;
    const result = await api<{ items: MailboxMember[] }>('GET', `/mailboxes/${selected.id}/members`);
    setMembers(result.items);
  };

  const addMember = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('POST', `/mailboxes/${selected?.id}/members`, { user_id: memberUserId, role: memberRole });
      setMemberUserId('');
      await reloadMembers();
    });
  };

  const removeMember = (userId: string) => {
    void run(async () => {
      await api('DELETE', `/mailboxes/${selected?.id}/members/${userId}`);
      await reloadMembers();
    });
  };

  return (
    <section>
      <PageHeader title="メールボックス" description="メールボックスの容量・状態・メンバーを管理します。" />
      <div className="list-filters">
        <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setSelected(null); }} />
        <SearchBox value={query} onChange={setQuery} onSearch={setSearch} placeholder="アドレスで検索" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={setStatusFilter} />
      </div>
      {tenantId && (
        <form className="inline-form" onSubmit={create}>
          <label>アドレス<input value={address} onChange={(e) => setAddress(e.target.value)} required placeholder="user@example.com" /></label>
          <label>容量 (GiB)<input type="number" min="1" step="1" value={quotaGib} onChange={(e) => setQuotaGib(e.target.value)} /></label>
          <button className="primary" type="submit">作成</button>
        </form>
      )}
      <Notice error={error || list.error} />
      {tenantId ? (
        <TableWrap>
          <table>
            <thead><tr><th>アドレス</th><th>状態</th><th>使用量</th><th /></tr></thead>
            <tbody>
              {list.items.map((m) => (
                <tr key={m.id}>
                  <td>{m.address}</td>
                  <td><StatusSelect value={m.status} options={STATUSES} onChange={(s) => void setStatus(m.id, s)} /></td>
                  <td>
                    {Math.round(m.used_bytes / GIB)} / {Math.round(m.quota_bytes / GIB)} GiB{' '}
                    {editingQuota === m.id ? (
                      <>
                        <input className="quota-input" type="number" min="1" step="1" value={quotaDraft} onChange={(e) => setQuotaDraft(e.target.value)} />{' '}
                        <button className="primary" onClick={() => saveQuota(m.id)}>保存</button>{' '}
                        <button onClick={() => setEditingQuota(null)}>キャンセル</button>
                      </>
                    ) : (
                      <button onClick={() => { setEditingQuota(m.id); setQuotaDraft(String(Math.round(m.quota_bytes / GIB))); }}>容量変更</button>
                    )}
                  </td>
                  <td>
                    <div className="row-actions">
                      <button onClick={() => void openMembers(m)}>メンバー</button>
                      <button className="danger" onClick={() => remove(m)}>削除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : <EmptyState icon="tenants" title="テナントを選択してください。" />}
      {tenantId && !list.loading && list.items.length === 0 && <EmptyState icon="mailboxes" title={search || statusFilter ? '該当するメールボックスがありません。' : 'メールボックスがありません。'} />}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />

      {selected && (
        <section className="panel">
          <h3>メンバー: {selected.address}</h3>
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
            <button className="primary" type="submit">追加</button>
          </form>
          <TableWrap>
            <table>
              <thead><tr><th>メール</th><th>名前</th><th>ロール</th><th /></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>{m.email}</td><td>{m.name ?? ''}</td><td>{m.role}</td>
                    <td><div className="row-actions"><button className="danger" onClick={() => removeMember(m.user_id)}>解除</button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {members.length === 0 && <EmptyState icon="users" title="メンバーがいません。" />}
        </section>
      )}
    </section>
  );
}
