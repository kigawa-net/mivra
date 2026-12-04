import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

/** Cmd/Ctrl+K palette: filter actions and run one with Enter. */
export function CommandPalette({ open, onClose, actions, title = 'コマンド' }: {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
  title?: string;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((action) => `${action.label} ${action.keywords ?? ''}`.toLowerCase().includes(q));
  }, [actions, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;

  function run(action: PaletteAction | undefined) {
    if (!action) return;
    onClose();
    action.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((value) => Math.min(filtered.length - 1, value + 1)); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((value) => Math.max(0, value - 1)); return; }
    if (event.key === 'Enter') { event.preventDefault(); run(filtered[index]); }
  }

  return <div className="palette-overlay" onMouseDown={onClose}>
    <div className="palette" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => event.stopPropagation()}>
      <input
        ref={inputRef}
        className="palette-input"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="コマンドを検索…"
        aria-label="コマンドを検索"
        aria-controls="palette-list"
        aria-activedescendant={filtered[index] ? `palette-${filtered[index].id}` : undefined}
      />
      <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
        {filtered.length === 0 && <p className="palette-empty">該当するコマンドがありません</p>}
        {filtered.map((action, position) => <button
          key={action.id}
          id={`palette-${action.id}`}
          type="button"
          role="option"
          aria-selected={position === index}
          className={position === index ? 'selected' : undefined}
          onMouseEnter={() => setIndex(position)}
          onClick={() => run(action)}
        >
          <span>{action.label}</span>
          {action.hint && <kbd>{action.hint}</kbd>}
        </button>)}
      </div>
    </div>
  </div>;
}
