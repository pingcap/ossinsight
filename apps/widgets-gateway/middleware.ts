import { responseHeaders } from './lib/response-headers';
import { thumbnailInput, unavailableThumbnail } from './lib/unavailable-thumbnail';
import { next } from '@vercel/functions/middleware';
import { isSuppressedRequest, isThumbnailPath, parseSuppressedAccounts } from './lib/suppression';

const suppressedAccounts = parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS);
const RETIRED = process.env.WIDGET_MODE === 'retired';
const ANNOUNCEMENT_URL = 'https://ossinsight.io/blog/ossinsight-is-shutting-down';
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
  const thumbnailPath = isThumbnailPath(url.pathname);
  const redirected = RETIRED && !thumbnailPath && url.pathname !== '/robots.txt';
  const removed = !redirected && route !== 'other' && isSuppressedRequest(url, suppressedAccounts);
  const method = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? request.method : 'other';
  console.info(JSON.stringify({
    event: 'widget_gateway_request', requestId: crypto.randomUUID(), method, route,
    decision: redirected ? 'redirected' : removed ? 'unavailable' : 'forwarded',
  }));
  if (removed && thumbnailPath) {
    const input = thumbnailInput(request.method, url, RETIRED);
    const reply = 'error' in input ? input.error : unavailableThumbnail(url, RETIRED);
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
  if (redirected) {
    // Widget pages and the rest of the old widget service redirect to the shutdown announcement.
    return new Response(null, {
      status: 307,
      headers: { ...responseHeaders, Location: ANNOUNCEMENT_URL, 'Cache-Control': 'public, max-age=3600' },
    });
  }
  return next({headers: responseHeaders});
}
