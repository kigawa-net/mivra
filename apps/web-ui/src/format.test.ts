import { describe, expect, it } from 'vitest';
import { highlightParts } from './format';

describe('highlightParts', () => {
  it('splits matches case-insensitively', () => {
    expect(highlightParts('Hello hello HELLO', 'hello')).toEqual([
      { text: 'Hello', match: true },
      { text: ' ', match: false },
      { text: 'hello', match: true },
      { text: ' ', match: false },
      { text: 'HELLO', match: true },
    ]);
  });

  it('keeps surrounding text and handles no match', () => {
    expect(highlightParts('Re: Budget report', 'budget')).toEqual([
      { text: 'Re: ', match: false },
      { text: 'Budget', match: true },
      { text: ' report', match: false },
    ]);
    expect(highlightParts('nothing here', 'zzz')).toEqual([{ text: 'nothing here', match: false }]);
  });

  it('treats the query literally (no regex semantics) and ignores blank queries', () => {
    expect(highlightParts('a.b*c', '.')).toEqual([
      { text: 'a', match: false },
      { text: '.', match: true },
      { text: 'b*c', match: false },
    ]);
    expect(highlightParts('unchanged', '   ')).toEqual([{ text: 'unchanged', match: false }]);
  });

  it('highlights every occurrence regardless of position', () => {
    expect(highlightParts('abab', 'ab').map((part) => [part.text, part.match])).toEqual([
      ['ab', true], ['ab', true],
    ]);
  });
});
