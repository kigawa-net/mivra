import { describe, expect, it } from 'vitest';
import { htmlToPlainText, sanitizeEmailHtml } from './html.js';

describe('sanitizeEmailHtml', () => {
  it('removes scripts together with their content', () => {
    expect(sanitizeEmailHtml('<p>hi</p><script>alert(1)</script>')).toBe('<p>hi</p>');
  });

  it('drops dangerous tags and event handler attributes', () => {
    expect(sanitizeEmailHtml('<img src=x onerror="alert(1)">')).toBe('');
    expect(sanitizeEmailHtml('<iframe src="https://evil"></iframe>')).toBe('');
    expect(sanitizeEmailHtml('<p onclick="alert(1)">ok</p>')).toBe('<p>ok</p>');
  });

  it('keeps safe formatting tags', () => {
    expect(sanitizeEmailHtml('<p><strong>bold</strong> <em>italic</em><br></p>'))
      .toBe('<p><strong>bold</strong> <em>italic</em><br></p>');
    expect(sanitizeEmailHtml('<ul><li>one</li></ul>')).toBe('<ul><li>one</li></ul>');
  });

  it('only keeps http, mailto and tel links', () => {
    expect(sanitizeEmailHtml('<a href="https://example.com">x</a>'))
      .toBe('<a href="https://example.com" rel="noopener noreferrer" target="_blank">x</a>');
    expect(sanitizeEmailHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeEmailHtml('<a href="data:text/html,x">x</a>')).toBe('<a>x</a>');
  });

  it('escapes stray angle brackets and strips comments', () => {
    expect(sanitizeEmailHtml('1 < 2 <!-- secret -->')).toBe('1 &lt; 2 ');
  });
});

describe('htmlToPlainText', () => {
  it('turns breaks and paragraphs into newlines', () => {
    expect(htmlToPlainText('<p>a</p><p>b<br>c</p>')).toBe('a\nb\nc');
  });

  it('decodes the entities the composer can produce', () => {
    expect(htmlToPlainText('a &amp; b &lt;c&gt; &quot;d&quot;')).toBe('a & b <c> "d"');
  });
});
