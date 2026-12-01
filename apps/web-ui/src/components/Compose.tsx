import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Mailbox, type MailboxAlias } from '../api/client';
import { useResource } from '../hooks/useResource';

export interface ComposeDraft {
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  text?: string;
}

export function Compose({ mailbox, fromOptions: propFromOptions, onClose, initial, title, draftMailboxMessageId }: {
  mailbox: Mailbox;
  /** Sender candidates fetched by the parent; when omitted the composer loads them itself. */
  fromOptions?: string[];
  onClose: () => void;
  initial?: ComposeDraft;
  title?: string;
  draftMailboxMessageId?: string;
}) {
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [draftId, setDraftId] = useState<string | undefined>(draftMailboxMessageId);
  const [from, setFrom] = useState(initial?.from ?? mailbox.address);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const loadAliases = useCallback((signal: AbortSignal): Promise<MailboxAlias[]> =>
    propFromOptions ? Promise.resolve([]) : api.aliases(mailbox.id, signal),
  [mailbox.id, propFromOptions]);
  const { data: aliases } = useResource(loadAliases);
  useEffect(() => { setFrom(initial?.from ?? mailbox.address); }, [initial?.from, mailbox.address]);
  const fromOptions = propFromOptions ?? [mailbox.address, ...(aliases ?? []).map((a) => a.source_address)];
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || sent) return;
    const form = new FormData(event.currentTarget);
    const addresses = (name: string) => String(form.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    if (files.reduce((total, file) => total + file.size, 0) > 10 * 1024 * 1024) {
      setError('添付ファイルは合計 10 MB までです。');
      return;
    }
    setSending(true);
    setError('');
    try {
      const attachments = await Promise.all(files.map(async (file) => ({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        data: await fileToBase64(file),
      })));
      await api.send({
        mailboxId: mailbox.id,
        from,
        to: addresses('to'),
        cc: addresses('cc'),
        subject: String(form.get('subject')),
        text: String(form.get('text')),
        clientRequestId: crypto.randomUUID(),
        draftMailboxMessageId: draftId,
        ...(attachments.length ? { attachments } : {}),
      });
      setSent(true);
    } catch (err) { setError(err instanceof Error ? err.message : '送信に失敗しました。'); }
    finally { setSending(false); }
  }
  async function saveDraft() {
    const form = formRef.current;
    if (!form || saving) return;
    const data = new FormData(form);
    const addresses = (name: string) => String(data.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    const payload = {
      from,
      to: addresses('to'),
      cc: addresses('cc'),
      subject: String(data.get('subject')),
      text: String(data.get('text')),
    };
    setSaving(true);
    setError('');
    try {
      const result = draftId
        ? await api.updateDraft(mailbox.id, draftId, payload)
        : await api.createDraft(mailbox.id, payload);
      setDraftId(result.mailboxMessageId);
      setSaved(true);
    } catch (err) { setError(err instanceof Error ? err.message : '下書きの保存に失敗しました。'); }
    finally { setSaving(false); }
  }

  return <section className="compose" aria-labelledby="compose-title">
    <div className="section-heading"><h2 id="compose-title">{title ?? '新しいメール'}</h2><button onClick={onClose} disabled={sending}>閉じる</button></div>
    {sent ? <div role="status"><h3>送信を受け付けました</h3><p>メールは送信キューに登録されました。</p><button onClick={onClose}>メールボックスに戻る</button></div> :
      <form ref={formRef} onSubmit={event => void submit(event)} onChange={() => setSaved(false)}>
        <fieldset disabled={sending}>
          <label>差出人
            {fromOptions.length > 1
              ? <select value={from} onChange={(e) => setFrom(e.target.value)}>{fromOptions.map((address) => <option key={address} value={address}>{address}</option>)}</select>
              : <input value={mailbox.address} readOnly />}
          </label>
          <label>宛先<input name="to" type="email" multiple required placeholder="name@example.com" defaultValue={initial?.to ?? ''} /><small>複数の宛先はカンマで区切ってください。</small></label>
          <label>Cc<input name="cc" type="email" multiple defaultValue={initial?.cc ?? ''} /></label>
          <label>件名<input name="subject" required maxLength={998} defaultValue={initial?.subject ?? ''} /></label>
          <label>本文<textarea name="text" rows={14} required defaultValue={initial?.text ?? ''} /></label>
          <label>添付ファイル
            <input type="file" multiple onChange={(event) => setFiles(Array.from(event.target.files ?? []))} />
            <small>合計 10 MB まで。{files.length > 0 ? files.map(file => file.name).join(', ') : ''}</small>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="compose-actions">
            <button className="primary" type="submit">{sending ? '送信中…' : 'メールを送信'}</button>
            <button type="button" onClick={() => void saveDraft()} disabled={saving}>{saving ? '保存中…' : '下書き保存'}</button>
            {saved && <span className="muted" role="status">下書きを保存しました</span>}
          </div>
        </fieldset>
      </form>}
  </section>;
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}
