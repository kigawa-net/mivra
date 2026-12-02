import { useState } from 'react';
import { api, type R2SweepResult, type TrashPurgeResult } from '../api';
import { PageHeader } from '../components';
import { errorText } from '../hooks';
import { Icon } from '../Icon';

export default function Maintenance() {
  const [sweep, setSweep] = useState<{ running: boolean; result: R2SweepResult | null; error: string }>({ running: false, result: null, error: '' });
  const [purge, setPurge] = useState<{ running: boolean; result: TrashPurgeResult | null; error: string }>({ running: false, result: null, error: '' });

  const runSweep = () => {
    if (sweep.running) return;
    if (!window.confirm('参照の切れた R2 オブジェクト（24 時間より古いもの）を削除します。実行しますか？')) return;
    setSweep({ running: true, result: null, error: '' });
    api<R2SweepResult>('POST', '/maintenance/r2-sweep')
      .then((result) => setSweep({ running: false, result, error: '' }))
      .catch((err) => setSweep({ running: false, result: null, error: errorText(err) }));
  };

  const runPurge = () => {
    if (purge.running) return;
    if (!window.confirm('保存期間を過ぎたゴミ箱のメールを削除します。実行しますか？')) return;
    setPurge({ running: true, result: null, error: '' });
    api<TrashPurgeResult>('POST', '/maintenance/trash-purge')
      .then((result) => setPurge({ running: false, result, error: '' }))
      .catch((err) => setPurge({ running: false, result: null, error: errorText(err) }));
  };

  return (
    <section>
      <PageHeader
        title="メンテナンス"
        description="日次 cron で自動実行される整理処理を、必要に応じて手動で実行できます。"
      />

      <div className="maintenance-grid">
        <article className="stat maintenance-card">
          <span className="stat-icon"><Icon name="trash" size={19} /></span>
          <div className="stat-body">
            <span className="stat-label">R2 の孤児オブジェクト</span>
            <p className="muted">
              メッセージや送信ジョブの行が無い R2 オブジェクトを削除します。24 時間以内に
              アップロードされたものは対象外。1 回 500 件まで走査します。
            </p>
            <button type="button" className="danger" onClick={runSweep} disabled={sweep.running}>
              {sweep.running ? '実行中…' : 'R2 を掃除する'}
            </button>
            {sweep.error && <p className="error" role="alert">{sweep.error}</p>}
            {sweep.result && <dl className="maintenance-result" aria-live="polite">
              <div><dt>走査</dt><dd>{sweep.result.scanned} 件</dd></div>
              <div><dt>削除</dt><dd>{sweep.result.deleted} 件</dd></div>
              <div><dt>保持</dt><dd>{sweep.result.kept} 件</dd></div>
              <div><dt>対象外</dt><dd>{sweep.result.ignored} 件</dd></div>
              <div><dt>失敗</dt><dd>{sweep.result.failed} 件</dd></div>
            </dl>}
          </div>
        </article>

        <article className="stat maintenance-card">
          <span className="stat-icon"><Icon name="inbox" size={19} /></span>
          <div className="stat-body">
            <span className="stat-label">ゴミ箱の保存期間</span>
            <p className="muted">
              ゴミ箱に入ってから保存期間（既定 30 日）を過ぎたメールを削除します。他の
              メールボックスが参照しているメッセージは残します。1 回 200 件まで。
            </p>
            <button type="button" className="danger" onClick={runPurge} disabled={purge.running}>
              {purge.running ? '実行中…' : '期限切れのゴミ箱を削除する'}
            </button>
            {purge.error && <p className="error" role="alert">{purge.error}</p>}
            {purge.result && <dl className="maintenance-result" aria-live="polite">
              <div><dt>保存期間</dt><dd>{purge.result.retentionDays === 0 ? '無効' : `${purge.result.retentionDays} 日`}</dd></div>
              <div><dt>削除した配置</dt><dd>{purge.result.deleted} 件</dd></div>
              <div><dt>削除したメール</dt><dd>{purge.result.messagesDeleted} 件</dd></div>
            </dl>}
          </div>
        </article>
      </div>
    </section>
  );
}
