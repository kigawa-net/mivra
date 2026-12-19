import { describe, expect, it } from 'vitest';
import { textToHtml } from './html';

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
