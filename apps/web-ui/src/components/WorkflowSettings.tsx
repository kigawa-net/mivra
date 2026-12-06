import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import { api, type WorkflowDelivery, type WorkflowTestResult, type WorkflowToken, type WorkflowWebhook } from '../api/client';
import { useResource } from '../hooks/useResource';
import { Icon } from './Icon';

/**
 * Validate a webhook URL typed by a person. Returns the normalized absolute URL,
 * or an error message. Kept pure so the rules can be tested without a browser.
 */
export function validateWebhookUrl(value: string): { url: string } | { error: string } {
  const trimmed = value.trim();
  if (!trimmed) return { error: 'Webhook の URL を入力してください（https://…）。' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: 'Webhook の URL を入力してください（https://…）。' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { error: 'http または https の URL を指定してください。' };
  }
  return { url: parsed.toString() };
}

/** Events a webhook may subscribe to, in the order they are offered. */
export const WEBHOOK_EVENT_OPTIONS = [
  { value: 'message.received', label: 'メールを受信したとき' },
  { value: 'message.sent', label: 'メールを送信したとき' },
  { value: 'message.bounced', label: 'バウンスしたとき' },
  { value: 'message.complained', label: '苦情（スパム報告）のとき' },
] as const;

/**
 * Workflow tools (n8n / Zapier / Make).
 *
 * Two halves, matching the server:
 * - a tenant token, issued once and used as `Authorization: Bearer` by the tool;
 * - per-mailbox webhooks that POST the events the person subscribed to:
 *   `message.received`, `message.sent`, `message.bounced`, `message.complained`.
 *
 * The token and the signing secret are never shown again after creation, so the
 * panel makes the "copy it now" step impossible to miss.
 */
export function WorkflowSettings({ mailboxId, onClose }: {
  mailboxId: string;
  onClose: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const [tokenName, setTokenName] = useState('');
  const [issued, setIssued] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState<'token' | null>(null);

  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [description, setDescription] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>(['message.received']);
  const [openDeliveries, setOpenDeliveries] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<Record<string, WorkflowDelivery[]>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [testResults, setTestResults] = useState<Record<string, WorkflowTestResult>>({});

  const loadTokens = useCallback((signal: AbortSignal) => api.workflowTokens(signal), [revision]);
  const tokens = useResource(loadTokens, `tokens:${revision}`);

  const loadWebhooks = useCallback((signal: AbortSignal) => api.webhooks(mailboxId, signal), [mailboxId, revision]);
  const hooks = useResource(loadWebhooks, `hooks:${mailboxId}:${revision}`);

  async function issueToken(event: FormEvent) {
    event.preventDefault();
    const name = tokenName.trim();
    if (!name || busy) return;
    setBusy('token');
    setError('');
    try {
      const created = await api.createWorkflowToken(name);
      setIssued({ name: created.name, token: created.token });
      setTokenName('');
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'トークンを発行できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function revoke(t: WorkflowToken) {
    if (busy) return;
    if (!window.confirm(`「${t.name}」を失効します。このトークンを使う連携は止まります。`)) return;
    setBusy(`token:${t.id}`);
    setError('');
    try {
      await api.deleteWorkflowToken(t.id);
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'トークンを失効できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function copyToken() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.token);
      setCopied('token');
      window.setTimeout(() => setCopied(null), 2500);
    } catch {
      setError('クリップボードにコピーできませんでした。表示された値を手で選択してください。');
    }
  }

  async function addWebhook(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const checked = validateWebhookUrl(url);
    if ('error' in checked) {
      setError(checked.error);
      return;
    }
    setBusy('hook');
    setError('');
    try {
      await api.createWebhook(mailboxId, {
        url: checked.url,
        events: selectedEvents,
        secret: secret.trim() || null,
        description: description.trim() || null,
      });
      setUrl('');
      setSecret('');
      setDescription('');
      setSelectedEvents(['message.received']);
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook を登録できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function toggleHook(hook: WorkflowWebhook) {
    if (busy) return;
    setBusy(`hook:${hook.id}`);
    setError('');
    try {
      await api.updateWebhook(mailboxId, hook.id, { enabled: !hook.enabled });
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook を更新できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function rotateSecret(hook: WorkflowWebhook) {
    if (busy) return;
    const value = (secretDrafts[hook.id] ?? '').trim();
    if (value.length < 16) {
      setError('署名の秘密鍵は 16 文字以上にしてください。');
      return;
    }
    setBusy(`hook:${hook.id}`);
    setError('');
    try {
      await api.updateWebhook(mailboxId, hook.id, { secret: value });
      setSecretDrafts((drafts) => ({ ...drafts, [hook.id]: '' }));
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : '署名の秘密鍵を更新できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function changeHookEvents(hook: WorkflowWebhook, value: string, checked: boolean) {
    if (busy) return;
    const next = checked
      ? [...hook.events, value]
      : hook.events.filter((item) => item !== value);
    if (next.length === 0) {
      setError('イベントを 1 つ以上選択してください。');
      return;
    }
    setBusy(`hook:${hook.id}`);
    setError('');
    try {
      await api.updateWebhook(mailboxId, hook.id, { events: next });
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook を更新できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function removeHook(hook: WorkflowWebhook) {
    if (busy) return;
    if (!window.confirm('この Webhook を削除します。')) return;
    setBusy(`hook:${hook.id}`);
    setError('');
    try {
      await api.deleteWebhook(mailboxId, hook.id);
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Webhook を削除できませんでした。');
    } finally {
      setBusy(null);
    }
  }

  async function showDeliveries(hook: WorkflowWebhook) {
    if (openDeliveries === hook.id) {
      setOpenDeliveries(null);
      return;
    }
    setOpenDeliveries(hook.id);
    if (deliveries[hook.id]) return;
    try {
      const result = await api.webhookDeliveries(mailboxId, hook.id);
      setDeliveries((current) => ({ ...current, [hook.id]: result.items }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '配信履歴を読み込めませんでした。');
    }
  }

  async function sendTest(hook: WorkflowWebhook) {
    if (busy) return;
    setBusy(`test:${hook.id}`);
    setError('');
    try {
      const result = await api.testWebhook(mailboxId, hook.id);
      setTestResults((current) => ({ ...current, [hook.id]: result }));
      setRevision((current) => current + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'テスト送信に失敗しました。');
    } finally {
      setBusy(null);
    }
  }

  const tokenItems = tokens.data?.items ?? [];
  const hookItems = hooks.data?.items ?? [];

  return <section className="compose workflow-settings" aria-labelledby="workflow-title">
    <div className="section-heading">
      <h2 id="workflow-title">外部連携（n8n / Zapier / Make）</h2>
      <button type="button" onClick={onClose}><Icon name="close" size={15} />閉じる</button>
    </div>
    <p className="muted">
      メールが届いたら Webhook に通知し、同じトークンで API から本文の取得や返信ができます。
      トークンは発行した瞬間に一度だけ表示されます。安全な場所に保存してください。
    </p>

    {error && <p className="error" role="alert">{error}</p>}

    <h3>API トークン</h3>
    {issued && <div className="workflow-issued" role="status">
      <p><strong>「{issued.name}」を発行しました。</strong>この値は再表示できません。今すぐコピーしてください。</p>
      <code className="workflow-token">{issued.token}</code>
      <div className="workflow-issued-actions">
        <button type="button" onClick={() => void copyToken()}>{copied === 'token' ? 'コピーしました' : 'コピー'}</button>
        <button type="button" onClick={() => setIssued(null)}>閉じる</button>
      </div>
    </div>}

    <form className="filter-form" onSubmit={(event) => void issueToken(event)}>
      <input
        value={tokenName}
        onChange={(event) => setTokenName(event.target.value)}
        maxLength={80}
        placeholder="用途（例: n8n 本番）"
        aria-label="トークンの用途"
      />
      <button type="submit" disabled={!tokenName.trim() || busy === 'token'}>
        {busy === 'token' ? '発行中…' : 'トークンを発行'}
      </button>
    </form>

    {tokens.loading && !tokens.data ? <p className="empty" role="status">トークンを読み込み中…</p>
      : tokens.error ? <p className="error" role="alert">{tokens.error}</p>
        : tokenItems.length === 0 ? <p className="empty">トークンはまだありません。</p>
          : <ul className="workflow-list">
            {tokenItems.map((token) => <li key={token.id}>
              <span className="workflow-name">{token.name}</span>
              <code className="workflow-prefix">{token.prefix}…</code>
              <span className="muted">{token.lastUsedAt ? `最終使用 ${formatDate(token.lastUsedAt)}` : '未使用'}</span>
              <button type="button" onClick={() => void revoke(token)} disabled={busy === `token:${token.id}`}>
                {busy === `token:${token.id}` ? '失効中…' : '失効'}
              </button>
            </li>)}
          </ul>}

    <h3>Webhook（このメールボックス）</h3>
    <form className="filter-form workflow-form" onSubmit={(event) => void addWebhook(event)}>
      <input
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://n8n.example.com/webhook/mivra"
        aria-label="Webhook の URL"
      />
      <input
        value={secret}
        onChange={(event) => setSecret(event.target.value)}
        type="password"
        autoComplete="new-password"
        placeholder="署名の秘密鍵（任意・16 文字以上）"
        aria-label="署名の秘密鍵"
      />
      <input
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        maxLength={200}
        placeholder="メモ（任意）"
        aria-label="Webhook のメモ"
      />
      <div className="workflow-events" role="group" aria-label="通知するイベント">
        {WEBHOOK_EVENT_OPTIONS.map((option) => (
          <label key={option.value}>
            <input
              type="checkbox"
              checked={selectedEvents.includes(option.value)}
              onChange={(event) => setSelectedEvents((current) => (event.target.checked
                ? [...current, option.value]
                : current.filter((value) => value !== option.value)))}
            />
            {option.label}
          </label>
        ))}
      </div>
      <button type="submit" disabled={!url.trim() || selectedEvents.length === 0 || busy === 'hook'}>
        {busy === 'hook' ? '登録中…' : 'Webhook を登録'}
      </button>
    </form>

    {hooks.loading && !hooks.data ? <p className="empty" role="status">Webhook を読み込み中…</p>
      : hooks.error ? <p className="error" role="alert">{hooks.error}</p>
        : hookItems.length === 0 ? <p className="empty">Webhook はまだありません。</p>
          : <ul className="workflow-list">
            {hookItems.map((hook) => <li key={hook.id} className={hook.enabled ? undefined : 'disabled'}>
              <div className="workflow-hook-main">
                <span className="workflow-url">{hook.url}</span>
                {hook.description && <span className="muted">{hook.description}</span>}
                <span className="workflow-meta">
                  {hook.enabled ? '有効' : '停止中'}
                  {hook.hasSecret ? ' / 署名あり' : ' / 署名なし'}
                  {hook.failureCount > 0 && ` / 連続失敗 ${hook.failureCount}`}
                  {hook.lastDeliveryAt && ` / 最終配信 ${formatDate(hook.lastDeliveryAt)}`}
                </span>
                {hook.lastError && <span className="error">{hook.lastError}</span>}
              </div>
              <div className="workflow-hook-actions">
                <button type="button" onClick={() => void sendTest(hook)} disabled={busy === `test:${hook.id}`}>
                  {busy === `test:${hook.id}` ? '送信中…' : 'テスト送信'}
                </button>
                <button type="button" onClick={() => void toggleHook(hook)} disabled={busy === `hook:${hook.id}`}>
                  {hook.enabled ? '停止' : '再開'}
                </button>
                <button type="button" onClick={() => void showDeliveries(hook)}>
                  {openDeliveries === hook.id ? '履歴を閉じる' : '配信履歴'}
                </button>
                <button type="button" onClick={() => void removeHook(hook)} disabled={busy === `hook:${hook.id}`}>削除</button>
              </div>
              {testResults[hook.id] && <div
                className={testResults[hook.id].ok ? 'workflow-test ok' : 'workflow-test failed'}
                role="status"
              >
                {testResults[hook.id].ok
                  ? <>接続できました（{testResults[hook.id].statusCode}・{testResults[hook.id].durationMs} ms）。テスト送信のため <code>test: true</code> が付きます。</>
                  : <>送信できませんでした（{testResults[hook.id].statusCode === 0 ? '接続失敗' : testResults[hook.id].statusCode}）{testResults[hook.id].error && `: ${testResults[hook.id].error}`}</>}
              </div>}
              <div className="workflow-events" role="group" aria-label={`${hook.url} の通知イベント`}>
                {WEBHOOK_EVENT_OPTIONS.map((option) => (
                  <label key={option.value}>
                    <input
                      type="checkbox"
                      checked={hook.events.includes(option.value)}
                      disabled={busy === `hook:${hook.id}`}
                      onChange={(event) => void changeHookEvents(hook, option.value, event.target.checked)}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <div className="workflow-secret-row">
                <input
                  value={secretDrafts[hook.id] ?? ''}
                  onChange={(event) => setSecretDrafts((drafts) => ({ ...drafts, [hook.id]: event.target.value }))}
                  type="password"
                  autoComplete="new-password"
                  placeholder={hook.hasSecret ? '署名の秘密鍵を差し替え' : '署名の秘密鍵を設定'}
                  aria-label={`${hook.url} の署名の秘密鍵`}
                />
                <button
                  type="button"
                  onClick={() => void rotateSecret(hook)}
                  disabled={busy === `hook:${hook.id}` || !(secretDrafts[hook.id] ?? '').trim()}
                >保存</button>
              </div>
              {openDeliveries === hook.id && <div className="workflow-deliveries">
                {!deliveries[hook.id] ? <p className="muted">読み込み中…</p>
                  : deliveries[hook.id].length === 0 ? <p className="muted">配信はまだありません。</p>
                    : <table>
                      <thead><tr><th>日時</th><th>状態</th><th>所要</th></tr></thead>
                      <tbody>{deliveries[hook.id].map((item) => <tr key={item.id}>
                        <td>{formatDate(item.createdAt)}</td>
                        <td className={item.statusCode >= 200 && item.statusCode < 300 ? undefined : 'error'}>
                          {item.statusCode === 0 ? '接続失敗' : item.statusCode}
                          {item.error && <span className="muted"> {item.error}</span>}
                        </td>
                        <td>{item.durationMs === null ? '—' : `${item.durationMs} ms`}</td>
                      </tr>)}</tbody>
                    </table>}
              </div>}
            </li>)}
          </ul>}
    <p className="muted">
      通知は本文を含みません（件名・差出人・リンクのみ）。連続 10 回失敗すると自動で停止します。
      アーカイブや迷惑メールへ振り分けたメールは通知しません。
      受信以外のイベントは SES の送信結果（送信・バウンス・苦情）に対応します。
    </p>
  </section>;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
