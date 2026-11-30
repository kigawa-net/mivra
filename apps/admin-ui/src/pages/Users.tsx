import { useState, type FormEvent } from 'react';
import { api, ROLES, type Status, type User } from '../api';
import { LoadMore, Notice, StatusSelect, TenantSelect } from '../components';
import { errorText, usePagedList, useTenants } from '../hooks';

const STATUSES: readonly Status[] = ['active', 'suspended', 'deleted'];
const blank = { oidc_issuer: '', oidc_subject: '', email: '', name: '', role: 'viewer' as string };

export default function Users() {
  const tenants = useTenants();
  const [tenantId, setTenantId] = useState('');
  const list = usePagedList<User>('/users', { tenantId: tenantId || undefined, limit: '50' });
  const [form, setForm] = useState(blank);
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); await list.reload(); } catch (err) { setError(errorText(err)); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await api('POST', '/users', { ...form, name: form.name || undefined }); setForm(blank); });
  };
  const field = (key: keyof typeof blank, label: string, required = true) => (
    <label>{label}<input value={form[key]} required={required} onChange={(e) => setForm({ ...form, [key]: e.target.value })} /></label>
  );

  return (
    <section>
      <h2>ユーザー</h2>
      <TenantSelect tenants={tenants.items} value={tenantId} onChange={setTenantId} />
      <form className="inline-form" onSubmit={create}>
        {field('oidc_issuer', 'OIDC Issuer')}{field('oidc_subject', 'OIDC Subject')}{field('email', 'メール')}{field('name', '名前', false)}
        <label>ロール
          <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <button className="primary" type="submit">作成</button>
      </form>
      <Notice error={error || list.error} />
      <table>
        <thead><tr><th>メール</th><th>名前</th><th>ロール</th><th>状態</th><th /></tr></thead>
        <tbody>
          {list.items.map((u) => (
            <tr key={u.id}>
              <td>{u.email}</td><td>{u.name ?? ''}</td><td>{u.role}</td>
              <td><StatusSelect value={u.status} options={STATUSES} onChange={(status) => void run(() => api('PATCH', `/users/${u.id}`, { status }))} /></td>
              <td><button onClick={() => { if (window.confirm(`${u.email} を削除しますか?`)) void run(() => api('DELETE', `/users/${u.id}`)); }}>削除</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {!list.loading && list.items.length === 0 && <p className="empty">ユーザーがありません。</p>}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.more()} />
    </section>
  );
}
