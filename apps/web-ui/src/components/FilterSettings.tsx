import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import { api, type Label, type MailFilter } from '../api/client';
import { useResource } from '../hooks/useResource';
import { Icon } from './Icon';

const COLORS = ['#4f7cff', '#2fa36b', '#d98324', '#c94f8a', '#8a6cf2', '#6b7280'];
const FIELD_LABEL = { from: '差出人', to: '宛先', subject: '件名' } as const;
const MOVE_LABEL = { inbox: '受信トレイ', archive: 'アーカイブ', junk: '迷惑メール' } as const;

/** Label management and simple inbound rules for one mailbox. */
export function FilterSettings({ mailboxId, labels, onClose, onChanged }: {
  mailboxId: string;
  labels: Label[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(COLORS[0]);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelError, setLabelError] = useState('');
  const [filterError, setFilterError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const [field, setField] = useState<'from' | 'to' | 'subject'>('from');
  const [value, setValue] = useState('');
  const [labelId, setLabelId] = useState('');
  const [moveTo, setMoveTo] = useState('');
  const [isStarred, setIsStarred] = useState(false);
  const [isRead, setIsRead] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback((signal: AbortSignal) => api.filters(mailboxId, signal), [mailboxId, revision]);
  const { data, loading, error } = useResource(load, `${mailboxId}:${revision}`);
  const filters = data?.items ?? [];

  async function saveLabel(event: FormEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    setBusy('label');
    setLabelError('');
    try {
      if (editingLabelId) {
        await api.updateLabel(mailboxId, editingLabelId, { name, color: newColor });
      } else {
        await api.createLabel(mailboxId, name, newColor);
      }
      setNewName('');
      setEditingLabelId(null);
      onChanged();
    } catch (err) {
      setLabelError(err instanceof Error ? err.message : 'ラベルを保存できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  function startEditLabel(label: Label) {
    setEditingLabelId(label.id);
    setNewName(label.name);
    setNewColor(label.color);
    setLabelError('');
  }

  function resetLabelForm() {
    setEditingLabelId(null);
    setNewName('');
    setNewColor(COLORS[0]);
  }

  async function removeLabel(label: Label) {
    if (busy) return;
    // Dropping a label also unhooks it from every message and from inbound filters.
    if (!window.confirm(`ラベル「${label.name}」を削除します。付いているメールからも外れ、このラベルを使うフィルタはラベルなしになります。`)) return;
    setBusy(`label:${label.id}`);
    setLabelError('');
    try {
      await api.deleteLabel(mailboxId, label.id);
      if (labelId === label.id) setLabelId('');
      if (editingLabelId === label.id) resetLabelForm();
      onChanged();
    } catch (err) {
      setLabelError(err instanceof Error ? err.message : 'ラベルを削除できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  function resetFilterForm() {
    setField('from');
    setValue('');
    setLabelId('');
    setMoveTo('');
    setIsStarred(false);
    setIsRead(false);
    setEditingId(null);
  }

  function startEdit(filter: MailFilter) {
    setEditingId(filter.id);
    setField(filter.field);
    setValue(filter.value);
    setLabelId(filter.label_id ?? '');
    setMoveTo(filter.move_to ?? '');
    setIsStarred(filter.is_starred === 1);
    setIsRead(filter.is_read === 1);
    setFilterError('');
  }

  async function saveFilter(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!value.trim()) {
      setFilterError('条件の文字を入力してください。');
      return;
    }
    if (!labelId && !moveTo && !isStarred && !isRead) {
      setFilterError('ラベル・移動・スター・既読のいずれかを選んでください。');
      return;
    }
    setBusy('filter');
    setFilterError('');
    const payload = {
      field,
      value: value.trim(),
      label_id: labelId || null,
      move_to: moveTo ? moveTo as 'inbox' | 'archive' | 'junk' : null,
      is_starred: isStarred ? 1 : 0,
      is_read: isRead ? 1 : 0,
    };
    try {
      if (editingId) await api.updateFilter(mailboxId, editingId, payload);
      else await api.createFilter(mailboxId, payload);
      resetFilterForm();
      setRevision((current) => current + 1);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'フィルタを保存できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function toggleFilter(filter: MailFilter) {
    if (busy) return;
    setBusy(`filter-toggle:${filter.id}`);
    setFilterError('');
    try {
      await api.updateFilter(mailboxId, filter.id, { enabled: filter.enabled ? 0 : 1 });
      setRevision((current) => current + 1);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'フィルタを更新できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function removeFilter(id: string, condition: string) {
    if (busy) return;
    if (!window.confirm(`フィルタ「${condition}」を削除します。`)) return;
    setBusy(`filter:${id}`);
    setFilterError('');
    try {
      await api.deleteFilter(mailboxId, id);
      if (editingId === id) resetFilterForm();
      setRevision((current) => current + 1);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'フィルタを削除できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  return <section className="compose filter-settings" aria-labelledby="filters-title">
    <div className="section-heading">
      <h2 id="filters-title">ラベルとフィルタ</h2>
      <button type="button" onClick={onClose}><Icon name="close" size={15} />閉じる</button>
    </div>
    <p className="muted">ラベルはメールに手動で付けられます。フィルタは受信時に条件を照合し、ラベル付け・移動・スター・既読を自動で行います。</p>

    <h3>ラベル{editingLabelId && <span className="muted">（編集中）</span>}</h3>
    <form className="filter-form" onSubmit={(event) => void saveLabel(event)}>
      <input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={50} placeholder="ラベル名" aria-label="ラベルの名前" />
      <select value={newColor} onChange={(event) => setNewColor(event.target.value)} aria-label="ラベルの色">
        {[...new Set([newColor, ...COLORS])].map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
      <button type="submit" disabled={!newName.trim() || busy === 'label'}>{busy === 'label' ? '保存中…' : editingLabelId ? '保存' : '追加'}</button>
      {editingLabelId && <button type="button" onClick={resetLabelForm} disabled={busy === 'label'}>キャンセル</button>}
    </form>
    {labelError && <p className="error" role="alert">{labelError}</p>}
    {labels.length === 0 ? <p className="empty">ラベルはまだありません。</p> : <ul className="label-manage-list">
      {labels.map((label) => <li key={label.id}>
        <span className="label-dot" style={{ background: label.color }} aria-hidden="true" />
        <span className="label-manage-name">{label.name}</span>
        <span className="muted">{label.message_count ?? 0} 件</span>
        <button type="button" onClick={() => startEditLabel(label)} disabled={busy === 'label'}>編集</button>
        <button type="button" aria-label={`ラベル「${label.name}」を削除`} onClick={() => void removeLabel(label)} disabled={busy === `label:${label.id}`}>
          {busy === `label:${label.id}` ? '削除中…' : '削除'}
        </button>
      </li>)}
    </ul>}

    <h3>受信フィルタ{editingId && <span className="muted">（編集中）</span>}</h3>
    <form className="filter-form filter-form-rule" onSubmit={(event) => void saveFilter(event)}>
      <select value={field} onChange={(event) => setField(event.target.value as typeof field)} aria-label="条件の種類">
        <option value="from">差出人</option>
        <option value="to">宛先</option>
        <option value="subject">件名</option>
      </select>
      <span className="muted">に</span>
      <input value={value} onChange={(event) => setValue(event.target.value)} maxLength={200} placeholder="含まれる文字" aria-label="条件の文字" />
      <span className="muted">を含む</span>
      <label>付けるラベル<select value={labelId} onChange={(event) => setLabelId(event.target.value)} disabled={labels.length === 0}>
        <option value="">なし</option>
        {labels.map((label) => <option key={label.id} value={label.id}>{label.name}</option>)}
      </select></label>
      <label>移動先<select value={moveTo} onChange={(event) => setMoveTo(event.target.value)}>
        <option value="">なし</option>
        <option value="inbox">受信トレイ</option>
        <option value="archive">アーカイブ</option>
        <option value="junk">迷惑メール</option>
      </select></label>
      <label className="inline-check"><input type="checkbox" checked={isStarred} onChange={(event) => setIsStarred(event.target.checked)} />スター</label>
      <label className="inline-check"><input type="checkbox" checked={isRead} onChange={(event) => setIsRead(event.target.checked)} />既読</label>
      <button type="submit" disabled={busy === 'filter'}>{busy === 'filter' ? '保存中…' : editingId ? '保存' : 'ルールを追加'}</button>
      {editingId && <button type="button" onClick={resetFilterForm} disabled={busy === 'filter'}>キャンセル</button>}
    </form>
    {filterError && <p className="error" role="alert">{filterError}</p>}
    {loading && !data ? <p className="empty" role="status">フィルタを読み込み中…</p>
      : error ? <p className="error" role="alert">{error}</p>
        : filters.length === 0 ? <p className="empty">受信フィルタはまだありません。</p>
          : <ul className="filter-list">
            {filters.map((filter) => {
              const actions = [
                filter.label_id ? `ラベル「${labels.find((label) => label.id === filter.label_id)?.name ?? '削除済み'}」` : '',
                filter.move_to ? `${MOVE_LABEL[filter.move_to]}へ移動` : '',
                filter.is_starred ? 'スター' : '',
                filter.is_read ? '既読' : '',
              ].filter(Boolean);
              return <li key={filter.id} className={filter.enabled ? undefined : 'disabled'}>
                <span className="filter-condition"><strong>{FIELD_LABEL[filter.field]}</strong>に「{filter.value}」を含む{!filter.enabled && <span className="filter-state">停止中</span>}</span>
                <span className="filter-actions">{actions.join(' / ')}</span>
                <button type="button" onClick={() => startEdit(filter)} disabled={busy === 'filter' || busy === `filter-toggle:${filter.id}`}>編集</button>
                <button type="button" onClick={() => void toggleFilter(filter)} disabled={busy === `filter-toggle:${filter.id}` || busy === 'filter'}>
                  {busy === `filter-toggle:${filter.id}` ? '更新中…' : filter.enabled ? '停止' : '再開'}
                </button>
                <button type="button" aria-label={`フィルタ「${FIELD_LABEL[filter.field]}に「${filter.value}」を含む」を削除`} onClick={() => void removeFilter(filter.id, `${FIELD_LABEL[filter.field]}に「${filter.value}」を含む`)} disabled={busy === `filter:${filter.id}`}>
                  {busy === `filter:${filter.id}` ? '削除中…' : '削除'}
                </button>
              </li>;
            })}
          </ul>}
    <p className="muted">フィルタは受信した時点で適用されます（過去のメールには遡りません）。</p>
  </section>;
}
