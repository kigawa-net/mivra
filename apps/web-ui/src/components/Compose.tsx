import { useState, type FormEvent } from 'react';
import { api, type Mailbox } from '../api/client';

export interface ComposeDraft {
  to?: string;
  cc?: string;
  subject?: string;
  text?: string;
}

export function Compose({ mailbox, onClose, initial, title }: { mailbox: Mailbox; onClose: () => void; initial?: ComposeDraft; title?: string }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || sent) return;
    const form = new FormData(event.currentTarget);
    const addresses = (name: string) => String(form.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    setSending(true);
    setError('');
    try {
      await api.send({ mailboxId: mailbox.id, to: addresses('to'), cc: addresses('cc'), subject: String(form.get('subject')), text: String(form.get('text')), clientRequestId: crypto.randomUUID() });
      setSent(true);
    } catch (err) { setError(err instanceof Error ? err.message : '送信に失敗しました。'); }
    finally { setSending(false); }
  }
  return <section className="compose" aria-labelledby="compose-title">
    <div className="section-heading"><h2 id="compose-title">{title ?? '新しいメール'}</h2><button onClick={onClose} disabled={sending}>閉じる</button></div>
    {sent ? <div role="status"><h3>送信を受け付けました</h3><p>メールは送信キューに登録されました。</p><button onClick={onClose}>メールボックスに戻る</button></div> :
      <form onSubmit={event => void submit(event)}>
        <fieldset disabled={sending}>
          <label>差出人<input value={mailbox.address} readOnly /></label>
          <label>宛先<input name="to" type="email" multiple required placeholder="name@example.com" defaultValue={initial?.to ?? ''} /><small>複数の宛先はカンマで区切ってください。</small></label>
          <label>Cc<input name="cc" type="email" multiple defaultValue={initial?.cc ?? ''} /></label>
          <label>件名<input name="subject" required maxLength={998} defaultValue={initial?.subject ?? ''} /></label>
          <label>本文<textarea name="text" rows={14} required defaultValue={initial?.text ?? ''} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" type="submit">{sending ? '送信中…' : 'メールを送信'}</button>
        </fieldset>
      </form>}
  </section>;
}
