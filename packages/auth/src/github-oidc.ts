/**
 * GitHub Actions OIDC token verification.
 *
 * GitHub Actions can request an OIDC token for a job (`permissions: id-token: write`).
 * This module verifies the JWT against GitHub's JWKS so CI jobs can call Mivra's
 * admin API without a long-lived shared secret.
 *
 * Relevant issuer: https://token.actions.githubusercontent.com
 */

const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;

export interface GitHubOidcClaims {
  iss: string;
  aud: string | string[];
  exp: number;
  nbf?: number;
  iat: number;
  sub: string;
  repository: string;
  repository_owner: string;
  ref: string;
  workflow_ref?: string;
  workflow_sha?: string;
  environment?: string;
  [key: string]: unknown;
}

export interface GitHubOidcVerifyOptions {
  /** Required repository, e.g. "project-fusha/infra". */
  repository?: string;
  /** Required ref, e.g. "refs/heads/main". */
  ref?: string;
  /** Required audience, if the workflow requests a custom one. */
  audience?: string;
  /** Current time in seconds; defaults to Date.now()/1000. */
  now?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

interface Jwk extends JsonWebKey {
  kid?: string;
  alg?: string;
}

interface JwksResponse {
  keys: Jwk[];
}

let cachedJwks: { keys: Jwk[]; expiresAt: number } | null = null;

function base64UrlToBytes(value: string): Uint8Array {
  let base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) base64 += '=';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(value))) as T;
}

async function loadJwks(fetchImpl: typeof fetch, nowMs: number): Promise<Jwk[]> {
  if (cachedJwks && cachedJwks.expiresAt > nowMs) return cachedJwks.keys;
  const response = await fetchImpl(GITHUB_JWKS_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`GitHub JWKS fetch failed: ${response.status}`);
  const body = (await response.json()) as JwksResponse;
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedJwks = { keys, expiresAt: nowMs + 5 * 60 * 1000 };
  return keys;
}

/** Verifies a GitHub Actions OIDC JWT and returns its claims, or null. */
export async function verifyGitHubOidc(
  token: string,
  options: GitHubOidcVerifyOptions = {},
): Promise<GitHubOidcClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];

  let header: { alg?: string; kid?: string };
  let claims: GitHubOidcClaims;
  try {
    header = decodeJson(encodedHeader);
    claims = decodeJson(encodedPayload);
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
  if (typeof claims.iat !== 'number' || claims.iat > now + 300) return null;
  if (claims.nbf !== undefined && claims.nbf > now + 300) return null;
  if (claims.iss !== GITHUB_OIDC_ISSUER) return null;
  if (options.repository && claims.repository !== options.repository) return null;
  if (options.ref && claims.ref !== options.ref) return null;
  if (options.audience) {
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(options.audience)) return null;
  }

  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const keys = await loadJwks(fetchImpl, now * 1000);
    const jwk = keys.find((key) => key.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlToBytes(encodedSignature),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );
    return valid ? claims : null;
  } catch {
    return null;
  }
}
