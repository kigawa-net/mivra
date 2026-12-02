import { describe, expect, it } from 'vitest';
import { beginReload } from './useResource';

describe('beginReload', () => {
  it('keeps the previous data while the same query refreshes', () => {
    expect(beginReload({ data: ['mail'], loading: false }, false)).toEqual({ data: ['mail'], loading: true });
  });

  it('drops the previous data when the query changes', () => {
    expect(beginReload({ data: ['inbox mail'], loading: false }, true)).toEqual({ data: undefined, loading: true });
  });

  it('clears an old error when a reload starts', () => {
    expect(beginReload({ data: ['mail'], error: 'boom', loading: false }, false)).toEqual({ data: ['mail'], loading: true });
  });
});
