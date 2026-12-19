import { describe, expect, it } from 'vitest';
import {
  MAX_SEARCH_TERM_LENGTH,
  MAX_SEARCH_TERMS,
  formatSearchTerms,
  parseSearchQuery,
  tokenizeSearch,
} from './search.js';

describe('tokenizeSearch', () => {
  it('splits on whitespace and keeps quoted spans together', () => {
    expect(tokenizeSearch('from:a@b.c "two words" plain')).toEqual(['from:a@b.c', 'two words', 'plain']);
  });

  it('ignores empty tokens and unbalanced quotes', () => {
    expect(tokenizeSearch('   ')).toEqual([]);
    expect(tokenizeSearch('"open quote')).toEqual(['open quote']);
  });
});

describe('parseSearchQuery', () => {
  it('maps prefixes to fields and leaves bare terms as any', () => {
    expect(parseSearchQuery('from:billing to:me cc:boss subject:請求 四半期')).toEqual([
      { field: 'from', value: 'billing' },
      { field: 'to', value: 'me' },
      { field: 'cc', value: 'boss' },
      { field: 'subject', value: '請求' },
      { field: 'any', value: '四半期' },
    ]);
  });

  it('treats unknown prefixes and empty values as free text', () => {
    expect(parseSearchQuery('label:foo from:')).toEqual([{ field: 'any', value: 'label:foo' }]);
  });

  it('is case-insensitive for the field name', () => {
    expect(parseSearchQuery('FROM:Example.COM')).toEqual([{ field: 'from', value: 'Example.COM' }]);
  });

  it('caps the number and length of terms', () => {
    const many = Array.from({ length: 20 }, (_, index) => `t${index}`).join(' ');
    expect(parseSearchQuery(many)).toHaveLength(MAX_SEARCH_TERMS);
    const long = parseSearchQuery('x'.repeat(500))[0];
    expect(long.value).toHaveLength(MAX_SEARCH_TERM_LENGTH);
  });

  it('formats terms back into a query string', () => {
    expect(formatSearchTerms([
      { field: 'from', value: 'a@b.c' },
      { field: 'any', value: '請求' },
    ])).toBe('from:a@b.c 請求');
  });
});
