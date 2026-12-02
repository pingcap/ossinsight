import { responseHeaders } from './lib/response-headers';
import { next } from '@vercel/functions/middleware';
import { isSuppressedRequest, parseSuppressedAccounts } from './lib/suppression';

const suppressedAccounts = parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS);
const RETIRED = process.env.WIDGET_MODE === 'retired';
const ANNOUNCEMENT_URL = 'https://ossinsight.io/blog/ossinsight-is-shutting-down';
const THUMBNAIL_PATH = /^\/widgets\/[^/]+\/[^/]+\/thumbnail\.png$/;

/** In retired mode only widget images and robots.txt are served; everything else was the widget service. */
function servedWhenRetired(pathname: string): boolean {
  return THUMBNAIL_PATH.test(pathname) || pathname === '/api/thumbnail' || pathname === '/robots.txt';
}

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
  const redirected = !removed && RETIRED && !servedWhenRetired(url.pathname);
  const method = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? request.method : 'other';
  console.info(JSON.stringify({
    event: 'widget_gateway_request', requestId: crypto.randomUUID(), method, route,
    decision: removed ? 'not_found' : redirected ? 'redirected' : 'forwarded',
  }));
  if (removed) {
    return new Response('Not found', {
      status: 404,
      headers: { ...responseHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'X-Widget-Gateway': 'removed' },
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
