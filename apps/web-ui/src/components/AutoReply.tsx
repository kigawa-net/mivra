import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type Mailbox as MailboxInfo } from '../api/client';
import { useResource } from '../hooks/useResource';
import { Icon } from './Icon';

/** Per-mailbox vacation auto-reply settings. */
export function AutoReply({ mailbox, onClose }: { mailbox: MailboxInfo; onClose: () => void }) {
  const load = useCallback((signal: AbortSignal) => api.autoReply(mailbox.id, signal), [mailbox.id]);
  const { data, loading, error } = useResource(load, mailbox.id);
  const [enabled, setEnabled] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setSubject(data.subject);
    setBody(data.body);
  }, [data]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setSaved(false);
    setSaveError('');
    try {
      await api.updateAutoReply(mailbox.id, { enabled, subject, body });
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存に失敗しました。');
    } finally {
      setSaving(false);
    }
  }

  return <section className="compose auto-reply" aria-labelledby="autoreply-title">
    <div className="section-heading">
      <h2 id="autoreply-title">不在通知（自動返信）</h2>
      <button type="button" onClick={onClose}><Icon name="close" size={15} />閉じる</button>
    </div>
    {loading && !data ? <p role="status" className="empty">設定を読み込み中…</p>
      : error ? <p className="error" role="alert">{error}</p>
        : <form onSubmit={(event) => void save(event)}>
          <p className="muted">このメールボックスに届いたメールへ自動返信します。同じ送信者には 24 時間に 1 回だけ返信し、自動送信されたメール（Auto-Submitted など）には返信しません。</p>
          <label className="inline-check"><input type="checkbox" checked={enabled} onChange={(event) => { setEnabled(event.target.checked); setSaved(false); }} />不在通知を有効にする</label>
          <label>件名<input value={subject} maxLength={200} placeholder="（空なら Re: 元の件名）" onChange={(event) => { setSubject(event.target.value); setSaved(false); }} /></label>
          <label>本文<textarea rows={7} maxLength={5000} value={body} onChange={(event) => { setBody(event.target.value); setSaved(false); }} required={enabled} /></label>
          {saveError && <p className="error" role="alert">{saveError}</p>}
          <div className="compose-actions">
            <button className="primary" type="submit" disabled={saving}>{saving ? '保存中…' : '保存'}</button>
            {saved && <span className="muted" role="status">保存しました</span>}
          </div>
        </form>}
  </section>;
}
