import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { initialOf, senderLabel } from '../format';
import { useResource } from '../hooks/useResource';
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

export function MessageView({ id, mailboxId, selfAddress, aliasAddresses, isRead, onReply }: { id: string; mailboxId: string; selfAddress: string; aliasAddresses?: string[]; isRead?: number | boolean | null; onReply: (draft: ComposeDraft) => void }) {
  const [showHtml, setShowHtml] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [loadingHtml, setLoadingHtml] = useState(false);
  const [allowImages, setAllowImages] = useState(false);
  const load = useCallback(async (signal: AbortSignal) => {
    const [details, body, thread] = await Promise.all([
      api.details(id, signal),
      api.body(id, 'text', signal),
      api.thread(id, signal).catch(() => []),
    ]);
    return { details, body, thread };
  }, [id]);
  const { data, loading, error } = useResource(load);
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
      setHtml(await inlineCidImages(id, result.content, data?.details.attachments ?? []));
    } catch {
      setHtml('');
    } finally {
      setLoadingHtml(false);
    }
  }
  if (loading) return <p role="status" className="empty">メールを読み込み中…</p>;
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!data) return null;
  const { details, body, thread } = data;
  const from = details.addresses.find(address => address.type === 'from');
  const fromLabel = from ? (from.display_name || senderLabel(from.address)) : '（差出人不明）';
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
      </div>
      <time dateTime={details.message.created_at}>{new Date(details.message.created_at).toLocaleString('ja-JP')}</time>
      <span className="reader-actions">
        <button onClick={() => onReply(replyDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="reply" size={14} />返信</button>
        <button onClick={() => onReply(replyAllDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="replyAll" size={14} />全員に返信</button>
        <button onClick={() => onReply(forwardDraft(details, body.content, selfAddress, aliasAddresses ?? []))}><Icon name="forward" size={14} />転送</button>
      </span>
    </div>
    {(to || cc) && <div className="reader-recipients">
      {to && <div><span>宛先</span>{to}</div>}
      {cc && <div><span>Cc</span>{cc}</div>}
    </div>}
    {thread.length > 1 && <section className="thread-list">
      <h3>スレッド ({thread.length})</h3>
      <ul>{thread.filter((item) => item.id !== id).map((item) => <li key={item.id}>
        <Link to={`/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(item.id)}`}>{item.subject || '（件名なし）'}</Link>
        <small>{new Date(item.created_at).toLocaleString('ja-JP')}{item.from_address ? ` · ${item.from_address}` : ''}</small>
      </li>)}</ul>
    </section>}
    <div className="body-toolbar">
      <button onClick={() => void toggleHtml()}>{showHtml ? 'テキストで表示' : 'HTMLで表示'}</button>
      {showHtml && <label className="inline-check"><input type="checkbox" checked={allowImages} onChange={(e) => setAllowImages(e.target.checked)} />外部画像を読み込む</label>}
    </div>
    {showHtml
      ? (loadingHtml
        ? <p className="empty" role="status">HTML を読み込み中…</p>
        : html
          ? <iframe className="message-html" sandbox="" title="HTML 本文" srcDoc={sandboxedHtml(html, allowImages)} />
          : <p className="empty">HTML 本文はありません。</p>)
      : <pre className="message-body">{body.content || 'テキスト本文はありません。'}</pre>}
    {details.attachments.length > 0 && <section className="attachments"><h3>添付ファイル</h3>
      <ul>{details.attachments.map(file => <li key={file.id}>
        <Icon name="paperclip" size={14} />
        <a href={`/api/v1/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(file.id)}`} download={file.filename}>{file.filename}</a> <small>{Math.ceil(file.size_bytes / 1024)} KB</small>
      </li>)}</ul>
    </section>}
  </article>;
}

const quote = (body: string) => (body ? body.split('\n').map(line => `> ${line}`).join('\n') : '');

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
