import { useCallback, useState } from 'react';
import { api, type ScheduledSend } from '../api/client';
import { useResource } from '../hooks/useResource';
import { formatSnooze } from '../snooze';
import { Icon } from './Icon';

/** Scheduled sends for a mailbox, with a cancel action. */
export function ScheduledSends({ mailboxId, onClose, onChanged }: {
  mailboxId: string;
  onClose: () => void;
  /** Refresh mailbox counts and the message list after a cancellation. */
  onChanged: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState('');
  const load = useCallback((signal: AbortSignal) => api.scheduled(mailboxId, signal), [mailboxId, revision]);
  const { data, loading, error } = useResource(load, `${mailboxId}:${revision}`);
  const items: ScheduledSend[] = data?.items ?? [];

  async function cancel(item: ScheduledSend) {
    if (busyId) return;
    // A cancelled send cannot be restored, so confirm the subject before dropping it.
    if (!window.confirm(`「${item.subject || '（件名なし）'}」の予約を取り消しますか？取り消すと送信されません。`)) return;
    setBusyId(item.id);
    setCancelError('');
    try {
      await api.cancelSend(item.id);
      setRevision((value) => value + 1);
      onChanged();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : '予約を取り消せませんでした。');
    } finally {
      setBusyId(null);
    }
  }

  return <section className="compose scheduled-sends" aria-labelledby="scheduled-title">
    <div className="section-heading">
      <h2 id="scheduled-title">送信予約</h2>
      <button type="button" onClick={onClose}><Icon name="close" size={15} />閉じる</button>
    </div>
    <p className="muted">予約したメールは指定時刻に送信されます。送信されるまではここから取り消せます。</p>
    {cancelError && <p className="error" role="alert">{cancelError}</p>}
    {loading && !data ? <p className="empty" role="status">予約を読み込み中…</p>
      : error ? <p className="error" role="alert">{error}</p>
        : items.length === 0 ? <p className="empty">予約された送信はありません。</p>
          : <ul className="scheduled-list">
            {items.map((item) => <li className="scheduled-item" key={item.id}>
              <div className="scheduled-item-main">
                <strong>{item.subject || '（件名なし）'}</strong>
                <span>{item.recipients || '宛先なし'}</span>
              </div>
              <span className="scheduled-time"><Icon name="clock" size={12} />{formatSnooze(item.scheduled_at)}</span>
              <button type="button" onClick={() => void cancel(item)} disabled={busyId === item.id}>
                {busyId === item.id ? '取消中…' : '取り消す'}
              </button>
            </li>)}
          </ul>}
  </section>;
}
