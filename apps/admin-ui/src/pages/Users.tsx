import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ROLES, type Status, type User, type UserMailbox } from '../api';
import { BulkBar, EmptyState, LoadMore, Notice, PageHeader, SearchBox, StatusFilter, StatusSelect, TableWrap, TenantSelect } from '../components';
import { csvStamp, downloadCsv } from '../csv';
import { formatDateTime } from '../format';
import { errorText, runBatched, useFlash, usePagedList, useTenantContext } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];
const blank = { oidc_issuer: '', oidc_subject: '', email: '', name: '', role: 'viewer' as string, tenant_id: '' };

export default function Users() {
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
  const [showCreate, setShowCreate] = useState(false);
  const list = usePagedList<User>('/users', { tenantId: tenantId || undefined, q: search || undefined, status: statusFilter || undefined, limit: '50' });
  const [form, setForm] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: '', role: 'viewer' as string, tenant_id: '' });
  const [error, setError] = useState('');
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
  const [membershipUser, setMembershipUser] = useState<User | null>(null);
  const [memberships, setMemberships] = useState<UserMailbox[]>([]);
  const [membershipBusy, setMembershipBusy] = useState(false);
  const [status, flash] = useFlash();
  const panelRef = useRef<HTMLElement | null>(null);

  // Bring the membership panel into view after it opens, whatever the scroll position.
  useEffect(() => {
    if (!membershipUser) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [membershipUser]);

  const openMemberships = async (user: User) => {
    if (membershipUser?.id === user.id) {
      setMembershipUser(null);
      return;
    }
    setMembershipBusy(true);
    setError('');
    try {
      const result = await api<{ items: UserMailbox[] }>('GET', `/users/${user.id}/mailboxes`);
      setMembershipUser(user);
      setMemberships(result.items);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setMembershipBusy(false);
    }
  };

  const run = async (action: () => Promise<unknown>, message?: string) => {
    setError('');
    flash('');
    try { await action(); setChecked(new Set()); setMembershipUser(null); await list.reload(); if (message) flash(message); } catch (err) { setError(errorText(err)); }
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
    setChecked((previous) => list.items.length > 0 && list.items.every((user) => previous.has(user.id))
      ? new Set()
      : new Set(list.items.map((user) => user.id)));
  }
  async function bulkStatus(next: 'active' | 'suspended') {
    if (checked.size === 0) return;
    if (next === 'suspended' && !window.confirm(`${checked.size} 件のユーザーを停止しますか？`)) return;
    setBulkBusy(true);
    setError('');
    flash('');
    try {
      const ids = [...checked];
      await runBatched(ids, (id) => api('PATCH', `/users/${id}`, { status: next }));
      setChecked(new Set());
      await list.reload();
      flash(next === 'active' ? `${ids.length}件のユーザーを有効化しました` : `${ids.length}件のユーザーを停止しました`);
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
      await api('POST', '/users', {
        ...form,
        name: form.name || undefined,
        tenant_id: form.tenant_id || undefined,
      });
      setForm(blank);
      setShowCreate(false);
    }, 'ユーザーを作成しました');
  };
  const startEdit = (user: User) => {
    setEditing(user.id);
    setDraft({ name: user.name ?? '', role: user.role, tenant_id: user.tenant_id ?? '' });
  };
  const saveEdit = () => {
    if (!editing) return;
    void run(async () => {
      await api('PATCH', `/users/${editing}`, {
        name: draft.name || null,
        role: draft.role,
        tenant_id: draft.tenant_id || null,
      });
      setEditing(null);
    }, 'ユーザーを更新しました');
  };
  const field = (key: 'oidc_issuer' | 'oidc_subject' | 'email' | 'name', label: string, required = true) => (
    <label>{label}<input value={form[key]} required={required} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>
  );
  const tenantName = (id: string | null) => (id ? tenants.items.find((tenant) => tenant.id === id)?.name : undefined);
  const exportCsv = () => downloadCsv(
    `users-${csvStamp()}.csv`,
    ['メール', '名前', 'テナント', 'ロール', '状態', '作成日時'],
    list.items.map((u) => [u.email, u.name ?? '', tenantName(u.tenant_id) ?? u.tenant_id ?? '', u.role, u.status, formatDateTime(u.created_at)]),
  );

  return (
    <section>
      <PageHeader
        title="ユーザー"
        description="ユーザーのロール・所属テナント・状態を管理します。"
        actions={<>
          <button onClick={() => void list.reload()} disabled={list.loading}>{list.loading ? '更新中…' : '更新'}</button>
          <button onClick={exportCsv} disabled={list.items.length === 0} title={`表示中の${list.items.length}件をCSVで保存`}>CSV</button>
          <button className="primary" onClick={() => setShowCreate((value) => !value)}>{showCreate ? '閉じる' : '＋ 新規作成'}</button>
        </>}
      />
      <div className="list-filters">
        <TenantSelect tenants={tenants.items} value={tenantId} onChange={(id) => { setTenantId(id); setChecked(new Set()); setShowCreate(false); }} placeholder="すべてのテナント" />
        <SearchBox value={query} onChange={setQuery} onSearch={applySearch} placeholder="メール・名前で検索" busy={list.loading} />
        <StatusFilter value={statusFilter} options={STATUSES} onChange={applyStatus} />
      </div>
      {showCreate && <form className="inline-form" onSubmit={create}>
        {field('oidc_issuer', 'OIDC Issuer')}{field('oidc_subject', 'OIDC Subject')}{field('email', 'メール')}{field('name', '名前', false)}
        <label>テナント
          <select value={form.tenant_id} onChange={(e) => setForm({ ...form, tenant_id: e.target.value })}>
            <option value="">（なし・platform_admin 用）</option>
            {tenants.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>ロール
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <button className="primary" type="submit">作成</button>
      </form>}
      <Notice error={error || list.error} status={status} />
      {checked.size > 0 && <BulkBar count={checked.size}>
        <button type="button" onClick={() => void bulkStatus('active')} disabled={bulkBusy}>有効化</button>
        <button type="button" className="danger" onClick={() => void bulkStatus('suspended')} disabled={bulkBusy}>停止</button>
        <button type="button" onClick={() => setChecked(new Set())} disabled={bulkBusy}>解除</button>
      </BulkBar>}
      <TableWrap>
        <table className="stack-table has-check">
          <thead><tr>
            <th className="check-col"><input type="checkbox" checked={list.items.length > 0 && list.items.every((u) => checked.has(u.id))} onChange={toggleCheckAll} disabled={list.loading || list.items.length === 0} aria-label="表示中のユーザーをすべて選択" /></th>
            <th>メール</th><th>名前</th><th>テナント</th><th>ロール</th><th>状態</th><th /></tr></thead>
          <tbody>
            {list.items.map((u) => (editing === u.id ? (
              <tr key={u.id}>
                <td className="check-col"><input type="checkbox" checked={checked.has(u.id)} onChange={() => toggleCheck(u.id)} aria-label={`${u.email}を選択`} /></td>
                <td data-label="メール">{u.email}</td>
                <td data-label="名前"><input autoFocus value={draft.name} title="Enter で保存、Esc でキャンセル" onChange={(e) => setDraft({ ...draft, name: e.target.value })} onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
                  else if (e.key === 'Escape') setEditing(null);
                }} /></td>
                <td data-label="テナント">
                  <select value={draft.tenant_id} onChange={(e) => setDraft({ ...draft, tenant_id: e.target.value })}>
                    <option value="">（なし）</option>
                    {tenants.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </td>
                <td data-label="ロール">
                  <select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })}>
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </td>
                <td data-label="状態">{u.status}</td>
                <td className="actions-col">
                  <div className="row-actions">
                    <button className="primary" onClick={saveEdit}>保存</button>
                    <button onClick={() => setEditing(null)}>キャンセル</button>
                  </div>
                </td>
              </tr>
            ) : (
              <tr key={u.id}>
                <td className="check-col"><input type="checkbox" checked={checked.has(u.id)} onChange={() => toggleCheck(u.id)} aria-label={`${u.email}を選択`} /></td>
                <td data-label="メール">{u.email}</td><td data-label="名前">{u.name ?? ''}</td>
                <td data-label="テナント" title={u.tenant_id ?? undefined}>{u.tenant_id ? (tenantName(u.tenant_id) ?? u.tenant_id.slice(0, 8)) : '—'}</td><td data-label="ロール">{u.role}</td>
                <td data-label="状態"><StatusSelect label={`${u.email} の状態`} value={u.status} options={STATUSES} onChange={(next) => void run(() => api('PATCH', `/users/${u.id}`, { status: next }), 'ユーザーの状態を変更しました')} /></td>
                <td className="actions-col">
                  <div className="row-actions">
                    <button onClick={() => startEdit(u)}>編集</button>
                    <button onClick={() => void openMemberships(u)} disabled={membershipBusy}>{membershipUser?.id === u.id ? '閉じる' : '所属'}</button>
                    <button className="danger" onClick={() => { if (window.confirm(`${u.email} を削除しますか?`)) void run(() => api('DELETE', `/users/${u.id}`), 'ユーザーを削除しました'); }}>削除</button>
                  </div>
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      </TableWrap>
      {!list.loading && list.items.length === 0 && (search || statusFilter
        ? <EmptyState icon="users" title="該当するユーザーがいません。"><button type="button" onClick={clearFilters}>絞り込みを解除</button></EmptyState>
        : <EmptyState icon="users" title="ユーザーがありません。"><button type="button" className="primary" onClick={() => setShowCreate(true)}>＋ 新規作成</button></EmptyState>)}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />

      {membershipUser && (
        <section className="panel" ref={panelRef} aria-label={`所属メールボックス: ${membershipUser.email}`}>
          <div className="panel-heading">
            <h3>所属メールボックス: {membershipUser.email}</h3>
            <button type="button" onClick={() => setMembershipUser(null)}>閉じる</button>
          </div>
          {memberships.length > 0 ? (
            <TableWrap>
              <table className="stack-table">
                <thead><tr><th>アドレス</th><th>ロール</th><th>状態</th></tr></thead>
                <tbody>
                  {memberships.map((item) => (
                    <tr key={item.id}>
                      <td data-label="アドレス">{item.address}</td>
                      <td data-label="ロール">{item.role}</td>
                      <td data-label="状態"><span className={`status ${item.mailbox_status}`}>{item.mailbox_status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : <EmptyState icon="mailboxes" title="所属しているメールボックスはありません。" />}
        </section>
      )}
    </section>
  );
}
