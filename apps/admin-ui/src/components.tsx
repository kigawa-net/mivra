import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Tenant } from './api';
import { Icon, type IconName } from './Icon';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="page-heading">
        <p className="eyebrow">ADMIN CONSOLE</p>
        <h1>{title}</h1>
        {description && <p className="page-desc">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function TenantSelect({ tenants, value, onChange, placeholder = '選択してください' }: { tenants: Tenant[]; value: string; onChange: (id: string) => void; placeholder?: string }) {
  return (
    <label className="tenant-picker">テナント
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {tenants.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.id.slice(0, 8)})</option>)}
      </select>
    </label>
  );
}

export function StatusSelect<S extends string>({ value, options, onChange, label }: { value: S; options: readonly S[]; onChange: (status: S) => void; label?: string }) {
  return (
    <select className={`status ${value}`} value={value} onChange={(e) => onChange(e.target.value as S)} aria-label={label ?? '状態'}>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

export function Notice({ error, status }: { error?: string; status?: string }) {
  if (error) return <p className="error" role="alert"><Icon name="alert" size={15} />{error}</p>;
  if (status) return <p className="success" role="status"><Icon name="check" size={15} />{status}</p>;
  return null;
}

export function EmptyState({ icon = 'inbox', title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={20} /></span>
      <p>{title}</p>
      {children}
    </div>
  );
}

export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="table-wrap">{children}</div>;
}

export function SearchBox({ value, onChange, onSearch, placeholder = '検索', busy = false }: {
  value: string;
  onChange: (value: string) => void;
  onSearch: (value: string) => void;
  placeholder?: string;
  busy?: boolean;
}) {
  return (
    <form className="search-box" role="search" onSubmit={(event) => { event.preventDefault(); onSearch(value.trim()); }}>
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
      <button type="submit" disabled={busy}>検索</button>
      {value && <button type="button" onClick={() => { onChange(''); onSearch(''); }}>解除</button>}
    </form>
  );
}

export function StatusFilter({ value, options, onChange }: { value: string; options: readonly string[]; onChange: (value: string) => void }) {
  return (
    <select className="status-filter" aria-label="状態で絞り込み" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">すべての状態</option>
      {options.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  );
}

export function BulkBar({ count, children }: { count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <div className="bulk-bar" role="status">
      <strong>{count}件選択中</strong>
      {children}
    </div>
  );
}

/** Code-styled value that copies itself to the clipboard when clicked. */
export function CopyCode({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  function markCopied() {
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      markCopied();
    } catch {
      // Fallback for browsers without the async clipboard API.
      const area = document.createElement('textarea');
      area.value = value;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      markCopied();
    }
  }

  return (
    <button type="button" className="copy-code" onClick={() => void copy()} title={copied ? 'コピーしました' : 'クリックでコピー'}>
      <code>{label ?? value}</code>
      {copied && <span className="copy-hint" role="status">コピー済み</span>}
    </button>
  );
}

export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick: () => void }) {
  if (loading) return <p className="load-state" role="status"><span className="spinner" aria-hidden="true" />読み込み中…</p>;
  return hasMore ? <button className="load-more" onClick={onClick}>さらに読み込む</button> : null;
}
