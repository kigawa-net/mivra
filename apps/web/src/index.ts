import { handleApiRequest, handleStaticRequest, type Env } from './routes.js';
import { contentSecurityPolicy, corsHeaders, securityHeaders } from '@mivra/api';
import { handleAuthRequest, isAuthPath } from './auth-routes.js';

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const origin = request.headers.get('Origin') ?? '*';

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin),
      });
    }

    const path = new URL(request.url).pathname;
    const isApi = path === '/health' || path === '/api' || path.startsWith('/api/');
    const response = isApi
      ? await handleApiRequest(request, env)
      : isAuthPath(path)
        ? await handleAuthRequest(request, env)
        : await handleStaticRequest(request, env);

    // Attach CORS and security headers to every response (API and static SPA alike).
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries({ ...securityHeaders, ...corsHeaders(origin) })) {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    }

    // Report-only for now: violations surface in the console without blocking the app.
    if ((headers.get('Content-Type') ?? '').includes('text/html')) {
      headers.set('Content-Security-Policy-Report-Only', contentSecurityPolicy);
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
