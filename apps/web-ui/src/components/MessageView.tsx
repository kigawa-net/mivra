import { Fragment, useCallback, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Label } from '../api/client';
import { FOLDERS } from '../folders';
import { formatBytes, initialOf, senderLabel } from '../format';
import { useResource } from '../hooks/useResource';
import { inHours, nextMonday, tomorrowMorning } from '../snooze';
import type { ComposeDraft } from './Compose';
import { Icon } from './Icon';

/**
 * Pick the From address for a reply: the To/Cc address the message arrived at,
 * when it is this mailbox or one of its aliases. Otherwise the mailbox address.
 */
export function resolveReplyFrom(
  addresses: { type: string; address: string }[],
  mailboxAddress: string,
  aliasAddresses: string[],
): string {
  const canonical = new Map<string, string>();
  for (const candidate of [mailboxAddress, ...aliasAddresses]) {
    const key = candidate.toLowerCase();
    if (!canonical.has(key)) canonical.set(key, candidate);
  }
  for (const item of addresses) {
    if (item.type !== 'to' && item.type !== 'cc') continue;
    const hit = canonical.get(item.address.toLowerCase());
    if (hit) return hit;
  }
  return mailboxAddress;
}

export function MessageView({ id, mailboxId, folder, selfAddress, aliasAddresses, isRead, isStarred, snoozedUntil, labels, assignedLabelIds, onToggleLabel, rawHref, onToggleRead, onToggleStar, onMove, onDuplicate, onSnooze, onReply, onPrev, onNext }: {
  id: string;
  mailboxId: string;
  folder?: string;
  selfAddress: string;
  aliasAddresses?: string[];
  isRead?: number | boolean | null;
  isStarred?: number | boolean | null;
  snoozedUntil?: string | null;
  labels?: Label[];
  assignedLabelIds?: string[];
  onToggleLabel?: (label: Label) => void;
  /** Download URL for the original RFC 5322 message. */
  rawHref?: string;
  onToggleRead?: () => void;
  onToggleStar?: () => void;
  onMove?: (folder: string) => void;
  /** Copies the message into a new draft, for editing and sending it again. */
  onDuplicate?: () => void;
  onSnooze?: (until: string | null) => void;
  onReply: (draft: ComposeDraft) => void;
  /** Move through the loaded list without going back to it. */
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const [showHtml, setShowHtml] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [loadingHtml, setLoadingHtml] = useState(false);
  const [allowImages, setAllowImages] = useState(false);
  const [preview, setPreview] = useState<{ id: string; filename: string; kind: 'image' | 'text'; text?: string } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [rawHeaders, setRawHeaders] = useState<string | null>(null);
  const [headersLoading, setHeadersLoading] = useState(false);
  const [headersError, setHeadersError] = useState('');
  const [contactAdded, setContactAdded] = useState(false);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState('');
  const load = useCallback(async (signal: AbortSignal) => {
    const [details, body, thread] = await Promise.all([
      api.details(id, signal),
      api.body(id, 'text', signal),
      api.thread(id, signal).catch(() => []),
    ]);
    return { details, body, thread };
  }, [id]);
  const { data, loading, error } = useResource(load, id);
  const loadContacts = useCallback((signal: AbortSignal) => api.contacts(signal).catch(() => []), []);
  const { data: contacts } = useResource(loadContacts, 'contacts');
  async function toggleHtml() {
    if (showHtml) {
      setShowHtml(false);
      return;
    }
    setShowHtml(true);
    if (html !== null) return;
    setLoadingHtml(true);
    try {
      const result = await api.body(id, 'html');
      const withImages = await inlineCidImages(id, result.content, data?.details.attachments ?? []);
      setHtml(externalizeAnchors(withImages));
    } catch {
      setHtml('');
    } finally {
      setLoadingHtml(false);
    }
  }
  async function openPreview(file: { id: string; filename: string; content_type?: string }) {
    const type = file.content_type ?? '';
    const kind = type.startsWith('image/') ? 'image'
      : (type.startsWith('text/') || type === 'application/json' || type === 'application/xml') ? 'text'
        : null;
    if (!kind) return;
    setPreviewError('');
    if (kind === 'image') {
      setPreview({ id: file.id, filename: file.filename, kind });
      return;
    }
    setPreviewLoading(true);
    try {
      const blob = await api.attachment(id, file.id);
      if (blob.size > 512 * 1024) {
        throw new Error('テキストのプレビューは 512 KB までです。ダウンロードしてください。');
      }
      setPreview({ id: file.id, filename: file.filename, kind, text: await blob.text() });
    } catch (err) {
      setPreview(null);
      setPreviewError(err instanceof Error ? err.message : 'プレビューを表示できませんでした。');
    } finally {
      setPreviewLoading(false);
    }
  }
  function printMessage() {
    // Text printing is reliable; an HTML iframe may not render in the print flow.
    setShowHtml(false);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => window.print()));
  }

  async function loadHeaders(open: boolean) {
    if (!open || rawHeaders !== null || headersLoading) return;
    setHeadersLoading(true);
    setHeadersError('');
    try {
      setRawHeaders((await api.headers(id)).headers);
    } catch (err) {
      setHeadersError(err instanceof Error ? err.message : 'ヘッダーを読み込めませんでした。');
    } finally {
      setHeadersLoading(false);
    }
  }

  async function addSenderToContacts() {
    if (!from || contactBusy) return;
    setContactBusy(true);
    setContactError('');
    try {
      await api.addContact(from.address, from.display_name ?? null);
      setContactAdded(true);
    } catch (err) {
      setContactError(err instanceof Error ? err.message : '連絡先に追加できませんでした。');
    } finally {
      setContactBusy(false);
    }
  }

  const previewable = (type?: string) => Boolean(type && (
    type.startsWith('image/') || type.startsWith('text/') || type === 'application/json' || type === 'application/xml'
  ));

  if (loading) return <p role="status" className="empty">メールを読み込み中…</p>;
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!data) return null;
  const { details, body, thread } = data;
  const from = details.addresses.find(address => address.type === 'from');
  const fromLabel = from ? (from.display_name || senderLabel(from.address)) : '（差出人不明）';
  const fromIsContact = contactAdded || Boolean(from && contacts?.some(contact => contact.email.toLowerCase() === from.address.toLowerCase()));
  const recipients = (type: string) => details.addresses
    .filter(address => address.type === type)
    .map(address => address.display_name ? `${address.display_name} <${address.address}>` : address.address)
    .join(', ');
  const to = recipients('to');
  const cc = recipients('cc');
  return <article className="reader">
    <div className="reader-title">
      <div className="reader-kicker">
        <span className="eyebrow">MESSAGE</span>
        {isRead !== undefined && isRead !== null && <span className={`read-state ${isRead ? 'is-read' : 'is-unread'}`}>{isRead ? '既読' : '未読'}</span>}
      </div>
      <h2>{details.message.subject || '（件名なし）'}</h2>
    </div>
    <div className="reader-meta">
      <span className="avatar large" aria-hidden="true">{initialOf(fromLabel)}</span>
      <div className="reader-meta-main">
        <strong>{fromLabel}</strong>
        {from && from.display_name && <span>{from.address}</span>}
        {from && !fromIsContact && <button type="button" onClick={() => void addSenderToContacts()} disabled={contactBusy} title="この送信者をアドレス帳に追加">{contactBusy ? '追加中…' : '連絡先に追加'}</button>}
        {from && fromIsContact && contactAdded && <span className="contact-added" role="status">連絡先に追加しました</span>}
        {contactError && <span className="error" role="alert">{contactError}</span>}
      </div>
      <time dateTime={details.message.created_at}>{new Date(details.message.created_at).toLocaleString('ja-JP')}</time>
      {(onPrev || onNext) && <span className="reader-pager" role="group" aria-label="前後のメール">
        <button type="button" onClick={onPrev} disabled={!onPrev} title="前のメール（新しい方）・K" aria-label="前のメール" aria-keyshortcuts="k"><Icon name="back" size={14} /></button>
        <button type="button" onClick={onNext} disabled={!onNext} title="次のメール（古い方）・J" aria-label="次のメール" aria-keyshortcuts="j"><Icon name="forwardArrow" size={14} /></button>
      </span>}
    </div>
    {/* Sits after the body on phones so the message is readable without scrolling past the actions. */}
    <span className="reader-actions">
        <button type="button" onClick={printMessage} title="このメールを印刷"><Icon name="print" size={14} />印刷</button>
        {rawHref && <a href={rawHref} download title="元のメール（.eml）をダウンロード"><Icon name="download" size={14} />元のメール</a>}
        {onToggleRead && <button type="button" onClick={onToggleRead} title={isRead ? '未読に戻す' : '既読にする'}><Icon name={isRead ? 'mail' : 'mailOpen'} size={14} />{isRead ? '未読にする' : '既読にする'}</button>}
        {onToggleStar && <button type="button" onClick={onToggleStar} aria-pressed={Boolean(isStarred)} className={isStarred ? 'starred' : ''} title={isStarred ? 'スターを外す' : 'スターを付ける'}><Icon name={isStarred ? 'starFilled' : 'star'} size={14} />{isStarred ? 'スター解除' : 'スター'}</button>}
        {onMove && <span className="move-control" title="フォルダへ移動"><Icon name="move" size={14} /><select aria-label="フォルダへ移動" value="" onChange={(event) => { const target = event.target.value; if (target) onMove(target); }}><option value="">移動…</option>{FOLDERS.filter((item) => item.key !== folder && item.key !== 'drafts' && !item.virtual).map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></span>}
        {onSnooze && <span className="move-control" title="スヌーズ"><Icon name="clock" size={14} /><select aria-label="スヌーズ" value="" onChange={(event) => { const value = event.target.value; if (!value) return; onSnooze(value === 'clear' ? null : value); event.target.value = ''; }}><option value="">スヌーズ…</option><option value={inHours(1)}>1時間後</option><option value={inHours(3)}>3時間後</option><option value={tomorrowMorning()}>明日の朝</option><option value={nextMonday()}>来週の月曜</option>{snoozedUntil ? <option value="clear">スヌーズ解除</option> : null}</select></span>}
        {onDuplicate && <button type="button" onClick={onDuplicate} title="このメールの内容で下書きを作成"><Icon name="copy" size={14} />下書きとして複製</button>}
        <button onClick={() => onReply(replyDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="reply" size={14} />返信</button>
        <button onClick={() => onReply(replyAllDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="replyAll" size={14} />全員に返信</button>
        <button onClick={() => onReply(forwardDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="forward" size={14} />転送</button>
      </span>
    {(to || cc) && <div className="reader-recipients">
      {to && <div><span>宛先</span>{to}</div>}
      {cc && <div><span>Cc</span>{cc}</div>}
    </div>}
    {labels && labels.length > 0 && <div className="reader-labels" aria-label="ラベル">
      <span>ラベル</span>
      {labels.map((label) => {
        const assigned = assignedLabelIds?.includes(label.id) ?? false;
        return <button
          key={label.id}
          type="button"
          className={`label-chip ${assigned ? 'on' : ''}`}
          style={{ '--label-color': label.color } as CSSProperties}
          aria-pressed={assigned}
          onClick={() => onToggleLabel?.(label)}
          disabled={!onToggleLabel}
        >{assigned && <Icon name="check" size={11} />}{label.name}</button>;
      })}
    </div>}
    {thread.length > 1 && <section className="thread-list">
      <h3>スレッド ({thread.length})</h3>
      <ul>{thread.filter((item) => item.id !== id).map((item) => <li key={item.id}>
        <Link to={`/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(item.id)}${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`}>{item.subject || '（件名なし）'}</Link>
        <small>{new Date(item.created_at).toLocaleString('ja-JP')}{item.from_address ? ` · ${item.from_address}` : ''}</small>
      </li>)}</ul>
    </section>}
    <div className="body-toolbar">
      <button onClick={() => void toggleHtml()}>{showHtml ? 'テキストで表示' : 'HTMLで表示'}</button>
      {showHtml && html ? <label className="inline-check"><input type="checkbox" checked={allowImages} onChange={(e) => setAllowImages(e.target.checked)} />外部画像を読み込む</label> : null}
      {loadingHtml && <span className="muted" role="status">HTML を読み込み中…</span>}
    </div>
    {showHtml && html !== null
      ? (html
        ? <iframe className="message-html" sandbox="allow-popups allow-popups-to-escape-sandbox" title="HTML 本文" srcDoc={sandboxedHtml(html, allowImages)} />
        : <p className="empty">HTML 本文はありません。</p>)
      : body.content
        ? <pre className="message-body">{renderLinkified(body.content)}</pre>
        : <pre className="message-body">テキスト本文はありません。</pre>}
    <details className="raw-headers" onToggle={(event) => void loadHeaders(event.currentTarget.open)}>
      <summary>ヘッダー情報</summary>
      {headersLoading ? <p className="muted" role="status">読み込み中…</p>
        : headersError ? <p className="error" role="alert">{headersError}</p>
          : rawHeaders !== null ? <pre>{rawHeaders}</pre> : null}
    </details>
    {details.attachments.length > 0 && <section className="attachments"><h3>添付ファイル</h3>
      <ul>{details.attachments.map(file => <li key={file.id}>
        <Icon name="paperclip" size={14} />
        <a href={`/api/v1/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(file.id)}`} download={file.filename}>{file.filename}</a> <small>{formatBytes(file.size_bytes)}</small>
        {previewable(file.content_type) && <button type="button" onClick={() => void openPreview(file)} disabled={previewLoading}>プレビュー</button>}
      </li>)}</ul>
      {previewLoading && <p className="muted" role="status">プレビューを読み込み中…</p>}
      {previewError && <p className="error" role="alert">{previewError}</p>}
      {preview && <div className="attachment-preview">
        <div className="attachment-preview-head">
          <strong>{preview.filename}</strong>
          <button type="button" onClick={() => { setPreview(null); setPreviewError(''); }}><Icon name="close" size={13} />閉じる</button>
        </div>
        {preview.kind === 'image'
          ? <img src={`/api/v1/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(preview.id)}?inline=1`} alt={preview.filename} />
          : <pre>{preview.text}</pre>}
      </div>}
    </section>}
  </article>;
}

const quote = (body: string) => (body ? body.split('\n').map(line => `> ${line}`).join('\n') : '');

/** A URL found in plain text, rendered as an anchor by renderLinkified. */
export type TextPart = string | { url: string };

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g;

/** Split plain text into strings and link parts. Trailing punctuation and unbalanced closers stay outside the link. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let rest = text;
  for (;;) {
    URL_PATTERN.lastIndex = 0;
    const match = URL_PATTERN.exec(rest);
    if (!match || match.index === undefined) {
      parts.push(rest);
      break;
    }
    const raw = match[0];
    const url = trimUrlEnd(raw);
    const head = rest.slice(0, match.index);
    const tail = raw.slice(url.length) + rest.slice(match.index + raw.length);
    if (head) parts.push(head);
    if (url) parts.push({ url });
    rest = tail;
    if (!rest) break;
  }
  return parts.filter(part => part !== '');
}

function trimUrlEnd(raw: string): string {
  let url = raw.replace(/[.,;:!?]+$/, '');
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']] as const) {
    while (url.endsWith(close)) {
      const opens = url.split(open).length - 1;
      const closes = url.split(close).length - 1;
      if (closes > opens) url = url.slice(0, -1);
      else break;
    }
  }
  return url;
}

function renderLinkified(text: string) {
  return splitLinks(text).map((part, index) =>
    typeof part === 'string'
      ? <Fragment key={index}>{part}</Fragment>
      : <a key={index} href={part.url} target="_blank" rel="noopener noreferrer">{part.url}</a>
  );
}

/** Schemes that must never become a clickable link inside mail HTML. */
const DANGEROUS_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file']);

/**
 * Rewrite anchors in untrusted mail HTML so every link opens in a new tab:
 * add target/rel, and drop hrefs with dangerous schemes. Attribute-aware so
 * `>` inside quoted values does not end the tag early.
 */
export function externalizeAnchors(html: string): string {
  return html.replace(/<a\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi, (_tag, attrs: string) => {
    let next = attrs as string;
    const href = /href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i.exec(next);
    if (href) {
      const raw = href[1];
      const quoted = raw[0] === '"' || raw[0] === "'";
      const value = quoted ? raw.slice(1, -1) : raw;
      const scheme = value.replace(/\s+/g, '').split(':')[0]?.toLowerCase() ?? '';
      if (DANGEROUS_SCHEMES.has(scheme)) {
        next = next.replace(href[0], ' ').replace(/\s{2,}/g, ' ');
      }
    }
    if (/target\s*=/i.test(next)) {
      next = next.replace(/target\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, 'target="_blank"');
    } else {
      next += ' target="_blank"';
    }
    if (!/rel\s*=/i.test(next)) next += ' rel="noopener noreferrer"';
    return `<a${next}>`;
  });
}

function replyDraft(
  details: { message: { subject: string | null; created_at: string; message_id_header: string | null }; addresses: { type: string; address: string; display_name: string | null }[] },
  body: string,
  mailboxAddress: string,
  aliasAddresses: string[],
): ComposeDraft {
  const from = details.addresses.find(address => address.type === 'from');
  const subject = details.message.subject ?? '';
  return {
    from: resolveReplyFrom(details.addresses, mailboxAddress, aliasAddresses),
    to: from?.address ?? '',
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    text: `\n\n${new Date(details.message.created_at).toLocaleString('ja-JP')} に ${from?.display_name || from?.address || ''} さんが書きました:\n${quote(body)}`,
  };
}

function replyAllDraft(
  details: { message: { subject: string | null; created_at: string; message_id_header: string | null }; addresses: { type: string; address: string; display_name: string | null }[] },
  body: string,
  selfAddress: string,
  aliasAddresses: string[],
): ComposeDraft {
  const from = details.addresses.find(address => address.type === 'from');
  const recipients = details.addresses
    .filter(address => address.type === 'to' || address.type === 'cc')
    .map(address => address.address);
  const own = new Set([selfAddress.toLowerCase(), ...aliasAddresses.map(address => address.toLowerCase())]);
  const seen = new Set<string>();
  const to = [from?.address, ...recipients]
    .filter((address): address is string => Boolean(address))
    .filter(address => {
      const key = address.toLowerCase();
      if (own.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const subject = details.message.subject ?? '';
  return {
    from: resolveReplyFrom(details.addresses, selfAddress, aliasAddresses),
    to: to.join(', '),
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    text: `\n\n${new Date(details.message.created_at).toLocaleString('ja-JP')} に ${from?.display_name || from?.address || ''} さんが書きました:\n${quote(body)}`,
  };
}

function forwardDraft(
  details: {
    message: { subject: string | null; created_at: string; message_id_header: string | null };
    addresses: { type: string; address: string; display_name: string | null }[];
  },
  body: string,
  mailboxAddress: string,
  aliasAddresses: string[],
): ComposeDraft {
  const describe = (type: string) => details.addresses
    .filter(address => address.type === type)
    .map(address => address.display_name ? `${address.display_name} <${address.address}>` : address.address)
    .join(', ');
  const subject = details.message.subject ?? '';
  const header = [
    '---------- 転送されたメッセージ ----------',
    `日時: ${new Date(details.message.created_at).toLocaleString('ja-JP')}`,
    `差出人: ${describe('from')}`,
    `宛先: ${describe('to')}`,
    describe('cc') ? `Cc: ${describe('cc')}` : '',
    `件名: ${subject}`,
    '',
  ].filter(line => line !== '').join('\n');

  return {
    from: resolveReplyFrom(details.addresses, mailboxAddress, aliasAddresses),
    to: '',
    subject: /^fwd:/i.test(subject) ? subject : `Fwd: ${subject}`,
    text: `\n\n${header}\n${quote(body)}`,
  };
}

/**
 * HTML mail is untrusted. Render it in a sandboxed iframe (no scripts, no same-origin)
 * and block every remote resource unless the reader opts into loading images.
 * Links are rewritten to open in a new tab (see externalizeAnchors) and the
 * sandbox allows popups so they can escape the frame.
 */
function sandboxedHtml(html: string, allowImages: boolean): string {
  const images = allowImages ? 'https: data:' : 'data:';
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src ${images}; font-src data:`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body>${html}</body></html>`;
}

/**
 * Inline images are referenced as `cid:<content-id>` and cannot be fetched by a sandboxed
 * iframe. Fetch them with the session cookie and embed them as data: URLs instead.
 */
async function inlineCidImages(
  messageId: string,
  html: string,
  attachments: { id: string; content_id: string | null }[],
): Promise<string> {
  let output = html;
  let budget = 2 * 1024 * 1024;
  for (const attachment of attachments) {
    if (!attachment.content_id || budget <= 0) continue;
    const marker = `cid:${attachment.content_id}`;
    if (!output.includes(marker)) continue;
    try {
      const response = await fetch(
        `/api/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}`,
        { credentials: 'include' }
      );
      if (!response.ok) continue;
      const blob = await response.blob();
      if (blob.size > budget) continue;
      budget -= blob.size;
      const dataUrl = await blobToDataUrl(blob);
      output = output.split(marker).join(dataUrl);
    } catch {
      // Leave the cid reference alone; the image simply will not render.
    }
  }
  return output;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
