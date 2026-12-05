import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, type Mailbox, type MailboxAlias, type SendAttachment } from '../api/client';
import { formatBytes } from '../format';
import { textToHtml } from '../html';
import { formatSnooze, inHours, nextMonday, tomorrowMorning } from '../snooze';
import { useResource } from '../hooks/useResource';
import { Icon } from './Icon';
import { RichEditor, type RichEditorHandle } from './RichEditor';

export interface ComposeDraft {
  from?: string;
  /** Message-ID of the message being replied to, for threading headers. */
  inReplyTo?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  text?: string;
  /** Rich body saved with a draft (already sanitized by the server). */
  html?: string;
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
  const [saveNote, setSaveNote] = useState('');
  const draftIdRef = useRef<string | undefined>(draftMailboxMessageId);
  const autosaveTimer = useRef<number | undefined>(undefined);
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<void> | null>(null);
  const [from, setFrom] = useState(initial?.from ?? mailbox.address);
  const [files, setFiles] = useState<File[]>([]);
  const [suggestions, setSuggestions] = useState<{ address: string; display_name: string | null }[]>([]);
  const suggestTimer = useRef<number | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  // Cc/Bcc stay folded unless the draft already has them, so the form is short on phones.
  const [showCcBcc, setShowCcBcc] = useState(Boolean(initial?.cc || initial?.bcc));
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [sentJobId, setSentJobId] = useState<string | null>(null);
  const [canCancel, setCanCancel] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [cancelState, setCancelState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [sendPreset, setSendPreset] = useState('');
  const [scheduledAt, setScheduledAt] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const editorRef = useRef<RichEditorHandle>(null);
  const initialHtml = useMemo(() => {
    if (initial?.html) return initial.html;
    // A stored draft already contains the signature it was saved with.
    const bodyText = initial?.text ?? '';
    const text = withSignature(bodyText, draftMailboxMessageId ? null : signature);
    const html = textToHtml(text);
    // Keep a signature-only body on its own block, with room to type above it.
    return !bodyText && signature && !draftMailboxMessageId ? `<p><br></p>${html}` : html;
  }, [initial?.html, initial?.text, draftMailboxMessageId, signature]);
  useEffect(() => () => window.clearTimeout(autosaveTimer.current), []);
  // Undo countdown while the send job still sits in the queue.
  useEffect(() => {
    if (!canCancel || scheduledAt) return;
    const timer = window.setInterval(() => {
      setSecondsLeft(previous => {
        if (previous <= 1) {
          setCanCancel(false);
          return 0;
        }
        return previous - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [canCancel]);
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
    const text = editorRef.current?.getText() ?? '';
    const html = editorRef.current?.getHtml() ?? '';
    if (!text.trim()) {
      setError('本文を入力してください。');
      editorRef.current?.focus();
      return;
    }
    clearAutosave();
    // Let an in-flight autosave finish so the send deletes the right draft and no
    // second draft is created behind the sent message.
    if (savePromiseRef.current) {
      try { await savePromiseRef.current; } catch { /* the autosave set its own error */ }
    }
    setSending(true);
    setError('');
    const scheduledIso = scheduleIso(sendPreset);
    try {
      const attachments = await Promise.all(files.map(async (file) => ({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        data: await fileToBase64(file),
      })));
      const result = await api.send({
        mailboxId: mailbox.id,
        from,
        to: addresses('to'),
        cc: addresses('cc'),
        bcc: addresses('bcc'),
        subject: String(form.get('subject')),
        text,
        ...(html.trim() ? { html } : {}),
        ...(scheduledIso ? { scheduledAt: scheduledIso } : {}),
        clientRequestId: crypto.randomUUID(),
        draftMailboxMessageId: draftIdRef.current,
        inReplyTo: initial?.inReplyTo,
        ...(attachments.length ? { attachments } : {}),
      });
      setDirty(false);
      setSent(true);
      setSentJobId(result.sendJobId);
      if (result.status === 'scheduled') {
        setScheduledAt(result.scheduledAt ?? scheduledIso);
        setCanCancel(true);
        setCancelState('idle');
      } else {
        setSecondsLeft(result.undoSeconds ?? 10);
        setCanCancel(true);
        setCancelState('idle');
      }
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

  function clearAutosave() {
    window.clearTimeout(autosaveTimer.current);
  }

  function scheduleAutosave() {
    clearAutosave();
    autosaveTimer.current = window.setTimeout(() => { void saveDraft(true); }, 3000);
  }

  async function saveDraft(auto = false) {
    const form = formRef.current;
    if (!form || sent || sending) return;
    if (savingRef.current) {
      if (auto) scheduleAutosave();
      return;
    }
    const data = new FormData(form);
    const addresses = (name: string) => String(data.get(name) ?? '').split(',').map(value => value.trim()).filter(Boolean);
    const text = editorRef.current?.getText() ?? '';
    const html = editorRef.current?.getHtml() ?? '';
    if (auto) {
      // Don't create a draft from an untouched composer (the signature alone doesn't count).
      const trimmedSignature = signature?.trim();
      const trimmedText = text.trimEnd();
      const body = trimmedSignature && trimmedText.endsWith(trimmedSignature)
        ? trimmedText.slice(0, trimmedText.length - trimmedSignature.length)
        : trimmedText;
      const meaningful = files.length > 0
        || String(data.get('subject')).trim().length > 0
        || body.trim().length > 0
        || addresses('to').length > 0
        || addresses('cc').length > 0
        || addresses('bcc').length > 0;
      if (!meaningful) return;
    }
    if (attachmentBytes > MAX_ATTACHMENT_BYTES) {
      setError('添付ファイルは合計 10 MB までです。');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    savePromiseRef.current = (async () => {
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
          text,
          ...(html.trim() ? { html } : {}),
          inReplyTo: initial?.inReplyTo,
          // Always send the array so removing the last attachment clears it server-side.
          attachments,
        };
        const currentDraftId = draftIdRef.current;
        const result = currentDraftId
          ? await api.updateDraft(mailbox.id, currentDraftId, payload)
          : await api.createDraft(mailbox.id, payload);
        draftIdRef.current = result.mailboxMessageId;
        setSaveNote(auto ? '自動保存しました' : '下書きを保存しました');
        setDirty(false);
        clearAutosave();
      } catch (err) { setError(err instanceof Error ? err.message : '下書きの保存に失敗しました。'); }
    })();
    try {
      await savePromiseRef.current;
    } finally {
      savingRef.current = false;
      savePromiseRef.current = null;
      setSaving(false);
    }
  }
  function addFiles(selected: File[]) {
    setFiles(previous => [...previous, ...selected]);
    markDirty();
  }
  function removeFile(index: number) {
    setFiles(previous => previous.filter((_, position) => position !== index));
    markDirty();
  }
  function markDirty() {
    setSaveNote('');
    setDirty(true);
    scheduleAutosave();
  }
  async function cancelSend() {
    if (!sentJobId || cancelState === 'busy') return;
    setCancelState('busy');
    setError('');
    try {
      await api.cancelSend(sentJobId);
      setCancelState('done');
      setCanCancel(false);
    } catch (err) {
      setCancelState('idle');
      setError(err instanceof Error ? err.message : '送信を取り消せませんでした。');
    }
  }
  function requestClose() {
    clearAutosave();
    if (!sent && dirty && !window.confirm('入力内容を破棄して閉じますか？')) {
      scheduleAutosave();
      return;
    }
    onClose();
  }

  return <section className="compose" aria-labelledby="compose-title">
    <div className="section-heading"><h2 id="compose-title">{title ?? '新しいメール'}</h2><button type="button" onClick={requestClose} disabled={sending}><Icon name="close" size={15} />閉じる</button></div>
    {sent ? <div className="empty" role="status">
      <span className="empty-icon"><Icon name={cancelState === 'done' ? 'close' : scheduledAt ? 'clock' : 'sent'} size={22} /></span>
      <h3>{cancelState === 'done' ? (scheduledAt ? '予約を取り消しました' : '送信を取り消しました') : scheduledAt ? '送信を予約しました' : '送信を受け付けました'}</h3>
      <p>{cancelState === 'done' ? (scheduledAt ? '予約はキャンセルされました。' : 'メールは送信されていません。') : scheduledAt ? `${formatSnooze(scheduledAt)} に送信します。` : canCancel ? `あと ${secondsLeft} 秒以内なら送信を取り消せます。` : 'メールは送信キューに登録されました。'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="sent-actions">
        {canCancel && cancelState !== 'done' && <button type="button" onClick={() => void cancelSend()} disabled={cancelState === 'busy'}>{cancelState === 'busy' ? '取り消し中…' : scheduledAt ? '予約を取り消す' : '送信を取り消す'}</button>}
        <button className="primary" onClick={onClose}>メールボックスに戻る</button>
      </div>
    </div> :
      <form ref={formRef} onSubmit={event => void submit(event)} onChange={markDirty} onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          formRef.current?.requestSubmit();
        }
      }}>
        <fieldset disabled={sending}>
          <label>差出人
            {fromOptions.length > 1
              ? <select value={from} onChange={(e) => setFrom(e.target.value)}>{fromOptions.map((address) => <option key={address} value={address}>{address}</option>)}</select>
              : <input value={mailbox.address} readOnly />}
            {aliasesError && <small role="alert">エイリアス一覧の取得に失敗しました（{aliasesError}）。再読み込みしてください。</small>}
          </label>
          <datalist id="compose-contacts">{suggestions.map((contact) => <option key={contact.address} value={contact.address}>{contact.display_name ?? ''}</option>)}</datalist>
          <label>宛先<input name="to" type="email" multiple required placeholder="name@example.com" defaultValue={initial?.to ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /><small>複数の宛先はカンマで区切ってください。</small></label>
          <button type="button" className="cc-toggle" aria-expanded={showCcBcc} onClick={() => setShowCcBcc(value => !value)}>{showCcBcc ? 'Cc / Bcc を隠す' : 'Cc / Bcc を追加'}</button>
          {/* Kept mounted while folded so typed addresses are not lost or dropped on send. */}
          <div className="field-row" hidden={!showCcBcc}>
            <label>Cc<input name="cc" type="email" multiple defaultValue={initial?.cc ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /></label>
            <label>Bcc<input name="bcc" type="email" multiple defaultValue={initial?.bcc ?? ''} list="compose-contacts" onChange={(event) => suggest(event.target.value)} /></label>
          </div>
          <label>件名<input name="subject" required maxLength={998} defaultValue={initial?.subject ?? ''} /></label>
          <div className="compose-field">
            <span className="compose-label">本文</span>
            <RichEditor ref={editorRef} initialHtml={initialHtml} onChange={markDirty} autoFocus />
          </div>
          <div className="attach-field">
            <span className="compose-label" id="attach-label">添付ファイル</span>
            <div className="attach-picker">
              <label className="attach-button">
                <input className="sr-only" type="file" multiple aria-labelledby="attach-label" onChange={(event) => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
                <span><Icon name="paperclip" size={14} />ファイルを選択</span>
              </label>
              <small>{files.length > 0 ? `${files.length}件・${formatBytes(attachmentBytes)} / 10 MB` : '合計 10 MB まで'}</small>
            </div>
          </div>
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
            <select className="schedule-select" aria-label="送信予約" value={sendPreset} onChange={(event) => setSendPreset(event.target.value)}>
              <option value="">今すぐ送信</option>
              <option value="1h">1時間後</option>
              <option value="3h">3時間後</option>
              <option value="tomorrow">明日の朝</option>
              <option value="monday">来週の月曜</option>
            </select>
            <button className="primary" type="submit">{sending ? (sendPreset ? '予約中…' : '送信中…') : sendPreset ? '予約送信' : 'メールを送信'}</button>
            <button type="button" onClick={() => void saveDraft()} disabled={saving}>{saving ? '保存中…' : '下書き保存'}</button>
            {saveNote && <span className="muted" role="status">{saveNote}</span>}
            <small className="compose-hint">⌘ / Ctrl + Enter で送信</small>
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

/** Map the composer's schedule preset to an ISO timestamp (computed at send time). */
function scheduleIso(preset: string): string | null {
  if (preset === '1h') return inHours(1);
  if (preset === '3h') return inHours(3);
  if (preset === 'tomorrow') return tomorrowMorning();
  if (preset === 'monday') return nextMonday();
  return null;
}

/** Appends the user's signature below the current body (or uses it as the whole body). */function withSignature(text: string, signature?: string | null): string {
  if (!signature) return text;
  const trimmed = signature.replace(/\s+$/, '');
  if (!trimmed) return text;
  return text ? `${text}\n\n${trimmed}` : trimmed;
}
