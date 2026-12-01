import { useCallback } from 'react';
import { api } from '../api/client';
import { useResource } from '../hooks/useResource';
import type { ComposeDraft } from './Compose';

export function MessageView({ id, onReply }: { id: string; onReply: (draft: ComposeDraft) => void }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const [details, body] = await Promise.all([api.details(id, signal), api.body(id, signal)]);
    return { details, body };
  }, [id]);
  const { data, loading, error } = useResource(load);
  if (loading) return <p role="status" className="empty">メールを読み込み中…</p>;
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!data) return null;
  const { details, body } = data;
  return <article className="reader">
    <span className="eyebrow">MESSAGE</span>
    <div className="reader-heading">
      <h2>{details.message.subject || '（件名なし）'}</h2>
      <button onClick={() => onReply(replyDraft(details, body.content))}>返信</button>
    </div>
    <time>{new Date(details.message.created_at).toLocaleString('ja-JP')}</time>
    <dl>{['from', 'to', 'cc'].map(type => {
      const addresses = details.addresses.filter(address => address.type === type);
      return addresses.length > 0 && <div key={type}><dt>{type.toUpperCase()}</dt><dd>{addresses.map(a => a.display_name ? `${a.display_name} <${a.address}>` : a.address).join(', ')}</dd></div>;
    })}</dl>
    <pre className="message-body">{body.content || 'テキスト本文はありません。'}</pre>
    {details.attachments.length > 0 && <section className="attachments"><h3>添付ファイル</h3>
      <ul>{details.attachments.map(file => <li key={file.id}>
        <a href={`/api/v1/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(file.id)}`} download={file.filename}>{file.filename}</a> <small>({Math.ceil(file.size_bytes / 1024)} KB)</small>
      </li>)}</ul>
    </section>}
  </article>;
}

function replyDraft(
  details: { message: { subject: string | null; created_at: string }; addresses: { type: string; address: string; display_name: string | null }[] },
  body: string,
): ComposeDraft {
  const from = details.addresses.find(address => address.type === 'from');
  const subject = details.message.subject ?? '';
  const quoted = body ? body.split('\n').map(line => `> ${line}`).join('\n') : '';
  return {
    to: from?.address ?? '',
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    text: `\n\n${new Date(details.message.created_at).toLocaleString('ja-JP')} に ${from?.display_name || from?.address || ''} さんが書きました:\n${quoted}`,
  };
}
