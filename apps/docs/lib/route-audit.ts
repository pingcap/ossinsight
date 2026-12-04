import {isIP} from 'node:net';
import {unstable_rethrow} from 'next/navigation';

type DocsRoute = '/api/search' | '/docs/search' | '/blog/feed.xml' | '/llms-full.txt' | '/llms.mdx/api'
  | '/llms.mdx/api/[slug]' | '/llms.mdx/docs/[[...slug]]';

function clientAddress(headers: Headers) {
  const vercel = process.env.VERCEL === '1';
  const name = vercel ? 'x-vercel-forwarded-for' : process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER;
  const sourceIPSource = vercel ? 'vercel' : name ? 'trusted-proxy' : 'unconfigured';
  const value = name && /^x-[a-z0-9-]{1,60}$/.test(name) ? headers.get(name) : null;
  const sourceIP = value && value.length <= 45 && !value.includes('%') && isIP(value) ? value : 'unavailable';
  return {sourceIP, sourceIPSource};
}

export function auditedDocsGet<Args extends unknown[]>(route: DocsRoute, handle: (request: Request, ...args: Args) => Promise<Response>) {
  return async (request: Request, ...args: Args): Promise<Response> => {
    const started = performance.now();
    const requestId = crypto.randomUUID();
    const address = clientAddress(request.headers);
    let response: Response;
    try {
      response = await handle(request, ...args);
    } catch (error) {
      unstable_rethrow(error);
      response = new Response('Internal Server Error', {status: 500});
    }
    const headers = new Headers(response.headers);
    headers.set('X-Request-ID', requestId);
    for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) headers.set(name, 'private, no-store');
    console.info(JSON.stringify({event: 'docs_route_response', requestId, route,
      method: request.method === 'HEAD' ? 'HEAD' : 'GET', statusCode: response.status,
      durationMs: Math.round(performance.now() - started), ...address}));
    return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
  };
}

// Only for fixed, public documents with no request inputs. Share in-flight work and retry failures.
export function cachedDocument(render: () => Promise<string>, lifetimeMs = Infinity) {
  let pending: Promise<string> | undefined;
  let expires = 0;
  return () => {
    if (process.env.NODE_ENV === 'development') return render();
    if (!pending || Date.now() >= expires) {
      expires = Infinity;
      pending = render().then(text => {
        expires = Date.now() + lifetimeMs;
        return text;
      }, error => {
        pending = undefined;
        throw error;
      });
    }
    return pending;
  };
}
