/**
 * Builds the URL of the server-side login endpoint (GET /auth/login).
 * `returnTo` is the current path so the user lands back where they were after logging in.
 * After an explicit logout, returns to "/" and forces the identity provider to show its form.
 */
export function loginRedirectUrl(
  location: { pathname: string; search: string },
  options: { forceLogin?: boolean } = {},
): string {
  const returnTo = options.forceLogin ? '/' : `${location.pathname}${location.search}`;
  const params = new URLSearchParams({ returnTo });
  if (options.forceLogin) params.set('prompt', 'login');
  return `/auth/login?${params}`;
}
