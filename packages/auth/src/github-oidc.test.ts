import { beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyGitHubOidc } from './github-oidc.js';

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

interface TestJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface Fixture {
  jwks: { keys: TestJwk[] };
  sign: (claims: Record<string, unknown>) => Promise<string>;
}

let fixture: Fixture;

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair;
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey) as TestJwk;
  fixture = {
    jwks: { keys: [{ ...publicJwk, kid: 'test-kid', alg: 'RS256' }] },
    async sign(claims) {
      const header = encodeJson({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' });
      const payload = encodeJson(claims);
      const signature = await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        pair.privateKey,
        new TextEncoder().encode(`${header}.${payload}`),
      );
      return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`;
    },
  };
});

function jwksFetch(): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(fixture.jwks), { status: 200 })) as unknown as typeof fetch;
}

const now = 1_790_000_000;

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://github.com/project-fusha',
    exp: now + 600,
    iat: now - 10,
    sub: 'repo:project-fusha/infra:ref:refs/heads/main',
    repository: 'project-fusha/infra',
    repository_owner: 'project-fusha',
    ref: 'refs/heads/main',
    ...overrides,
  };
}

describe('verifyGitHubOidc', () => {
  it('accepts a valid token for the allowed repository and ref', async () => {
    const token = await fixture.sign(claims());
    const result = await verifyGitHubOidc(token, {
      repository: 'project-fusha/infra',
      ref: 'refs/heads/main',
      now,
      fetchImpl: jwksFetch(),
    });
    expect(result?.repository).toBe('project-fusha/infra');
  });

  it('rejects a different repository', async () => {
    const token = await fixture.sign(claims({ repository: 'attacker/repo' }));
    expect(await verifyGitHubOidc(token, {
      repository: 'project-fusha/infra',
      now,
      fetchImpl: jwksFetch(),
    })).toBeNull();
  });

  it('rejects an expired token', async () => {
    const token = await fixture.sign(claims({ exp: now - 1 }));
    expect(await verifyGitHubOidc(token, {
      repository: 'project-fusha/infra',
      now,
      fetchImpl: jwksFetch(),
    })).toBeNull();
  });

  it('rejects a tampered signature', async () => {
    const token = await fixture.sign(claims());
    const [header, payload] = token.split('.');
    expect(await verifyGitHubOidc(`${header}.${payload}.AAAA`, {
      repository: 'project-fusha/infra',
      now,
      fetchImpl: jwksFetch(),
    })).toBeNull();
  });

  it('rejects a wrong issuer', async () => {
    const token = await fixture.sign(claims({ iss: 'https://example.com' }));
    expect(await verifyGitHubOidc(token, {
      repository: 'project-fusha/infra',
      now,
      fetchImpl: jwksFetch(),
    })).toBeNull();
  });
});
