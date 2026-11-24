import { describe, expect, it } from 'vitest';
import { loginRedirectUrl } from './login';

describe('loginRedirectUrl', () => {
  it('returns to the current path and query after login', () => {
    expect(loginRedirectUrl({ pathname: '/mailboxes/a', search: '?folder=sent' }))
      .toBe('/auth/login?returnTo=%2Fmailboxes%2Fa%3Ffolder%3Dsent');
  });
  it('forces the login form after logout', () => {
    expect(loginRedirectUrl({ pathname: '/mailboxes/a', search: '' }, { forceLogin: true }))
      .toBe('/auth/login?returnTo=%2F&prompt=login');
  });
});
