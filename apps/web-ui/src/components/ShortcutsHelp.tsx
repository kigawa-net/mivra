const SHORTCUTS: [string, string][] = [
  ['c', '新しいメール'],
  ['/', '検索'],
  ['j / k', '次のメール / 前のメール'],
  ['⌘K / Ctrl+K', 'コマンドパレット'],
  ['⌘Enter / Ctrl+Enter', '送信（作成中）'],
  ['?', 'このショートカット一覧'],
  ['Esc', 'ダイアログを閉じる'],
];

export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <div className="palette-overlay" onMouseDown={onClose}>
    <div className="palette shortcuts-dialog" role="dialog" aria-modal="true" aria-label="キーボードショートカット" onMouseDown={(event) => event.stopPropagation()}>
      <div className="shortcuts-head">
        <h2>キーボードショートカット</h2>
        <button type="button" onClick={onClose} aria-label="閉じる">閉じる</button>
      </div>
      <dl className="shortcuts-list">
        {SHORTCUTS.map(([key, label]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>)}
      </dl>
    </div>
  </div>;
}
