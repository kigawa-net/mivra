import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Mailbox, type MailboxAlias, type SendAttachment } from '../api/client';
import { formatBytes } from '../format';
import { useResource } from '../hooks/useResource';
import { Icon } from './Icon';

export interface ComposeDraft {
  from?: string;
  /** Message-ID of the message being replied to, for threading headers. */
  inReplyTo?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  text?: string;
  /** Attachments stored with the draft; loaded into the file picker when the draft is reopened. */
  attachments?: SendAttachment[];
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export function Compose({ mailbox, fromOptions: propFromOptions, aliasesError: propAliasesError, onClose, initial, title, draftMailboxMessageId, signature }: {
  mailbox: Mailbox;
  /** Sender candidates fetched by the parent; when omitted the composer loads them itself. */
  fromOptions?: string[];
  /** Alias list load failure from the parent (shown as a warning, not fatal). */
  aliasesError?: string | null;
  onClose: () => void;
  initial?: ComposeDraft;
  title?: string;
  draftMailboxMessageId?: string;
  /** Per-user signature appended below the body. */
  signature?: string | null;
}) {
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [draftId, setDraftId] = useState<string | undefined>(draftMailboxMessageId);
  const [from, setFrom] = useState(initial?.from ?? mailbox.address);
  const [files, setFiles] = useState<File[]>([]);
  const [suggestions, setSuggestions] = useState<{ address: string; display_name: string | null }[]>([]);
  const suggestTimer = useRef<number | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const loadAliases = useCallback((signal: AbortSignal): Promise<MailboxAlias[]> =>
    propFromOptions ? Promise.resolve([]) : api.aliases(mailbox.id, signal),
  [mailbox.id, propFromOptions]);
  const { data: aliases, error: ownAliasesError } = useResource(loadAliases, mailbox.id);
  useEffect(() => { setFrom(initial?.from ?? mailbox.address); }, [initial?.from, mailbox.address]);
  // A reopened draft carries its attachments back into the picker.
  useEffect(() => {
    setFiles((initial?.attachments ?? []).map(base64ToFile));
  }, [initial?.attachments]);
  const fromOptions = propFromOptions ?? [mailbox.address, ...(aliases ?? []).map((a) => a.source_address)];
  const aliasesError = propAliasesError ?? ownAliasesError;
  const attachmentBytes = files.reduce((total, file) => total + file.size, 0);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || sent) return;
    const form = new FormData(event.currentTarget);
    const addresses = (name: string) => String(form.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    if (attachmentBytes > MAX_ATTACHMENT_BYTES) {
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
      await api.send({        mailboxId: mailbox.id,
        from,
        to: addresses('to'),
        cc: addresses('cc'),
        bcc: addresses('bcc'),
        subject: String(form.get('subject')),
        text: String(form.get('text')),
        clientRequestId: crypto.randomUUID(),
        draftMailboxMessageId: draftId,
        inReplyTo: initial?.inReplyTo,
        ...(attachments.length ? { attachments } : {}),
      });
      setDirty(false);
      setSent(true);
    } catch (err) { setError(err instanceof Error ? err.message : '送信に失敗しました。'); }
    finally { setSending(false); }
  }
  function suggest(value: string) {
    window.clearTimeout(suggestTimer.current);
    const query = value.split(',').pop()?.trim() ?? '';
    if (query.length < 2) {
      setSuggestions([]);
      return;
    }
    suggestTimer.current = window.setTimeout(() => {
      api.suggestContacts(mailbox.id, query).then(setSuggestions, () => setSuggestions([]));
    }, 250);
  }

  async function saveDraft() {
    const form = formRef.current;
    if (!form || saving) return;
    if (attachmentBytes > MAX_ATTACHMENT_BYTES) {
      setError('添付ファイルは合計 10 MB までです。');
      return;
    }
    const data = new FormData(form);
    const addresses = (name: string) => String(data.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    setSaving(true);
    setError('');
    try {
      const attachments = await Promise.all(files.map(async (file) => ({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        data: await fileToBase64(file),
      })));
      const payload = {
        from,
        to: addresses('to'),
        cc: addresses('cc'),
        bcc: addresses('bcc'),
        subject: String(data.get('subject')),
        text: String(data.get('text')),
        // Always send the array so removing the last attachment clears it server-side.
        attachments,
      };
      const result = draftId
        ? await api.updateDraft(mailbox.id, draftId, payload)
        : await api.createDraft(mailbox.id, payload);
      setDraftId(result.mailboxMessageId);
      setSaved(true);
      setDirty(false);
    } catch (err) { setError(err instanceof Error ? err.message : '下書きの保存に失敗しました。'); }
    finally { setSaving(false); }
  }
  function addFiles(selected: File[]) {
    setFiles(previous => [...previous, ...selected]);
    setSaved(false);
    setDirty(true);
  }
  function removeFile(index: number) {
    setFiles(previous => previous.filter((_, position) => position !== index));
    setDirty(true);
  }
  function markDirty() {
    setSaved(false);
    setDirty(true);
  }
  function requestClose() {
    if (!sent && dirty && !window.confirm('入力内容を破棄して閉じますか？')) return;
    onClose();
  }

  return <section className="compose" aria-labelledby="compose-title">
    <div className="section-heading"><h2 id="compose-title">{title ?? '新しいメール'}</h2><button type="button" onClick={requestClose} disabled={sending}><Icon name="close" size={15} />閉じる</button></div>
    {sent ? <div className="empty" role="status"><span className="empty-icon"><Icon name="sent" size={22} /></span><h3>送信を受け付けました</h3><p>メールは送信キューに登録されました。</p><button className="primary" onClick={onClose}>メールボックスに戻る</button></div> :
      <form ref={formRef} onSubmit={event => void submit(event)} onChange={markDirty}>
        <fieldset disabled={sending}>
          <label>差出人
            {fromOptions.length > 1
              ? <select value={from} onChange={(e) => setFrom(e.target.value)}>{fromOptions.map((address) => <option key={address} value={address}>{address}</option>)}</select>
              : <input value={mailbox.address} readOnly />}
            {aliasesError && <small role="alert">エイリアス一覧の取得に失敗しました（{aliasesError}）。再読み込みしてください。</small>}
          </label>
          <datalist id="compose-contacts">{suggestions.map((contact) => <option key={contact.address} value={contact.address}>{contact.display_name ?? ''}</option>)}</datalist>
          <label>宛先<input name="to" type="email" multiple required placeholder="name@example.com" defaultValue={initial?.to ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /><small>複数の宛先はカンマで区切ってください。</small></label>
          <div className="field-row">
            <label>Cc<input name="cc" type="email" multiple defaultValue={initial?.cc ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /></label>
            <label>Bcc<input name="bcc" type="email" multiple defaultValue={initial?.bcc ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /></label>
          </div>
          <label>件名<input name="subject" required maxLength={998} defaultValue={initial?.subject ?? ''} /></label>
          <label>本文<textarea name="text" rows={6} required defaultValue={withSignature(initial?.text ?? '', signature)} /></label>
          <label>添付ファイル
            <input type="file" multiple onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
            <small>合計 10 MB まで。選択すると下に追加されます。</small>
          </label>
          {files.length > 0 && <div className="attachment-list" aria-label="添付ファイル">
            {files.map((file, index) => <span className="attachment-chip" key={`${file.name}-${index}`}>
              <Icon name="paperclip" size={13} />
              {file.name} <small>{formatBytes(file.size)}</small>
              <button type="button" aria-label={`${file.name} を削除`} title="削除" onClick={() => removeFile(index)}><Icon name="close" size={12} /></button>
            </span>)}
          </div>}
          {attachmentBytes > MAX_ATTACHMENT_BYTES && <p className="error" role="alert">添付ファイルの合計が 10 MB を超えています。</p>}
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

/** Rebuilds a File from a draft attachment so the composer can send and re-save it. */
function base64ToFile(attachment: SendAttachment): File {
  const binary = atob(attachment.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], attachment.filename, { type: attachment.contentType });
}

/** Appends the user's signature below the current body (or uses it as the whole body). */
function withSignature(text: string, signature?: string | null): string {
  if (!signature) return text;
  const trimmed = signature.replace(/\s+$/, '');
  if (!trimmed) return text;
  return text ? `${text}\n\n${trimmed}` : trimmed;
}
