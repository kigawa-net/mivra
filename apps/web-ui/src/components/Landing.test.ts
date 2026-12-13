import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Landing } from './Landing';

// The root vitest include only picks up *.test.ts, so build the element without JSX.
const html = renderToStaticMarkup(createElement(Landing));

describe('Landing', () => {
  it('links to the login endpoint instead of requiring an API call', () => {
    expect(html).toContain('href="/auth/login"');
  });

  it('explains that access is invite-only and links to the source', () => {
    expect(html).toContain('招待制');
    expect(html).toContain('https://github.com/kigawa-net/mivra');
  });
});
