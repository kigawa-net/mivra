import { useCallback } from 'react';
import { api } from '../api/client';
import { useResource } from '../hooks/useResource';

export function MessageView({ id }: { id: string }) {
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
    <h2>{details.message.subject || '（件名なし）'}</h2>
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
