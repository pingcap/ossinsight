import { responseHeaders } from './lib/response-headers';
import { thumbnailInput, unavailableThumbnail } from './lib/unavailable-thumbnail';
import { next } from '@vercel/functions/middleware';
import { isSuppressedRequest, isThumbnailPath, parseSuppressedAccounts } from './lib/suppression';

const suppressedAccounts = parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS);

export const config = {
  matcher: ['/:path*'],
};

/**
 * Runs before the rewrites in vercel.json, so it covers widget images, which the gateway renders,
 * and widget pages, which are passed through to the widget service.
 */
export default function middleware(request: Request) {
  const url = new URL(request.url);
  const section = url.pathname.split('/')[1];
  const thumbnail = url.pathname === '/api/thumbnail';
  const route = thumbnail ? 'thumbnail' : section === 'widgets' || section === 'analyze' ? section : 'other';
  const removed = (route !== 'other') && isSuppressedRequest(url, suppressedAccounts);
  const method = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? request.method : 'other';
  console.info(JSON.stringify({
    event: 'widget_gateway_request', requestId: crypto.randomUUID(), method, route,
    decision: removed ? 'unavailable' : 'forwarded',
  }));
  if (removed && isThumbnailPath(url.pathname)) {
    const retired = process.env.WIDGET_MODE === 'retired';
    const input = thumbnailInput(request.method, url, retired);
    const reply = 'error' in input ? input.error : unavailableThumbnail(url, retired);
    return new Response(request.method === 'HEAD' ? null : reply.body, {
      status: reply.status,
      headers: { ...responseHeaders, ...reply.headers },
    });
  }
  if (removed) {
    return new Response('Not found', {
      status: 404,
      headers: { ...responseHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  return next({headers: responseHeaders});
}
