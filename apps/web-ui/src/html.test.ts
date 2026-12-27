import { describe, expect, it } from 'vitest';
import { sandboxedHtml, textToHtml } from './html';

describe('textToHtml', () => {
  it('escapes markup so pasted text cannot inject tags', () => {
    expect(textToHtml('<b>x</b> & y')).toBe('<p>&lt;b&gt;x&lt;/b&gt; &amp; y</p>');
  });

  it('turns blank lines into paragraphs and single newlines into breaks', () => {
    expect(textToHtml('one\ntwo\n\nthree')).toBe('<p>one<br>two</p><p>three</p>');
  });

  it('returns an empty string for an empty body', () => {
    expect(textToHtml('')).toBe('');
  });
});

describe('sandboxedHtml', () => {
  const mail = '<table width="600"><tr><td>hi</td></tr></table>';

  it('keeps the CSP that blocks scripts and remote resources', () => {
    const doc = sandboxedHtml(mail, false);
    expect(doc).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"`);
    expect(doc).toContain(mail);
  });

  it('lets images through only when the reader opted in', () => {
    expect(sandboxedHtml(mail, false)).toContain('img-src data:');
    expect(sandboxedHtml(mail, true)).toContain('img-src https: data:');
  });

  it('pulls fixed-width mail back to the frame on phones only', () => {
    const doc = sandboxedHtml(mail, false);
    // The frame keys the media query off its own width, so desktop is untouched.
    expect(doc).toContain('@media (max-width: 760px)');
    expect(doc).toContain('img { max-width: 100% !important; height: auto !important; }');
    // A table's own width and its cells' fixed widths both set the floor, so
    // clamping alone would still let the table overflow by its columns' sum.
    expect(doc).toContain('table { width: auto !important; max-width: 100% !important; }');
    expect(doc).toContain('table td, table th { width: auto !important; max-width: 100% !important; }');
    // Long URLs are the other thing that makes a phone scroll sideways.
    expect(doc).toContain('overflow-wrap: anywhere');
  });
});
