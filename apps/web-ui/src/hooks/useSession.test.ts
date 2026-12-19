import { describe, expect, it } from 'vitest';
import { showsPublicLanding } from './useSession';

describe('showsPublicLanding', () => {
  it('keeps the root path public so visitors can read the landing page', () => {
    expect(showsPublicLanding('/')).toBe(true);
  });

  it('redirects every other path to the identity provider', () => {
    expect(showsPublicLanding('/mailboxes/box')).toBe(false);
    expect(showsPublicLanding('/mailboxes/box/messages/1')).toBe(false);
  });
});
