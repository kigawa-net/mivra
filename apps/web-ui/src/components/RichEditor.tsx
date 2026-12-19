import { forwardRef, useEffect, useImperativeHandle, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';

export interface RichEditorHandle {
  getHtml(): string;
  getText(): string;
  focus(): void;
}

/**
 * Small contenteditable composer: bold/italic/underline, lists, quote, link.
 * Paste is forced to plain text, and the server sanitizes the result again
 * before a draft is stored or a message is sent.
 */
export const RichEditor = forwardRef<RichEditorHandle, {
  initialHtml: string;
  onChange: () => void;
  ariaLabel?: string;
  /** Place the caret at the start on mount (new mail / reply). */
  autoFocus?: boolean;
}>(function RichEditor({ initialHtml, onChange, ariaLabel = '本文', autoFocus = false }, ref) {
  const surfaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    if (surface.innerHTML !== initialHtml) surface.innerHTML = initialHtml;
  }, [initialHtml]);

  useEffect(() => {
    if (!autoFocus) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    surface.focus();
    const range = document.createRange();
    range.selectNodeContents(surface);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [autoFocus]);

  useImperativeHandle(ref, () => ({
    getHtml: () => surfaceRef.current?.innerHTML ?? '',
    getText: () => surfaceRef.current?.innerText ?? '',
    focus: () => surfaceRef.current?.focus(),
  }), []);

  function run(command: string, value?: string) {
    surfaceRef.current?.focus();
    document.execCommand(command, false, value);
    onChange();
  }

  function addLink() {
    const url = window.prompt('リンク先の URL（https://…）');
    if (!url) return;
    const trimmed = url.trim();
    if (!/^(https?:|mailto:)/i.test(trimmed)) {
      window.alert('http(s) または mailto: の URL を入力してください。');
      return;
    }
    run('createLink', trimmed);
  }

  function onPaste(event: ClipboardEvent<HTMLDivElement>) {
    event.preventDefault();
    document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
    onChange();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === 'b') { event.preventDefault(); run('bold'); }
    else if (key === 'i') { event.preventDefault(); run('italic'); }
    else if (key === 'u') { event.preventDefault(); run('underline'); }
  }

  const buttons = [
    { label: 'B', title: '太字 (Ctrl+B)', className: 'editor-bold', run: () => run('bold') },
    { label: 'I', title: '斜体 (Ctrl+I)', className: 'editor-italic', run: () => run('italic') },
    { label: 'U', title: '下線 (Ctrl+U)', className: 'editor-underline', run: () => run('underline') },
    { label: '•', title: '箇条書き', className: '', run: () => run('insertUnorderedList') },
    { label: '1.', title: '番号付きリスト', className: '', run: () => run('insertOrderedList') },
    { label: '❝', title: '引用', className: '', run: () => run('formatBlock', 'blockquote') },
    { label: '🔗', title: 'リンク', className: '', run: addLink },
    { label: '消', title: '書式を解除', className: '', run: () => run('removeFormat') },
  ];

  return <div className="rich-editor">
    <div className="editor-toolbar" role="toolbar" aria-label="書式">
      {buttons.map((button) => <button
        key={button.title}
        type="button"
        title={button.title}
        aria-label={button.title}
        className={button.className || undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={button.run}
      >{button.label}</button>)}
    </div>
    <div
      ref={surfaceRef}
      className="editor-surface"
      contentEditable
      role="textbox"
      aria-multiline="true"
      aria-label={ariaLabel}
      data-placeholder="本文を入力…"
      suppressContentEditableWarning
      onInput={onChange}
      onPaste={onPaste}
      onKeyDown={onKeyDown}
    />
  </div>;
});
