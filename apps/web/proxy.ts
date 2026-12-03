import {contentSecurityPolicy} from './lib/content-security';
import {isGitHubDataPath, noStoreHeaders} from './lib/data-cache';
import { NextResponse, type NextRequest } from 'next/server';
import { Redis } from '@upstash/redis';
import { Ratelimit } from '@upstash/ratelimit';
import {quotaAddress} from '@ossinsight/types';
import {analyticsPage, pageAuditRecord, writePageAudit} from './lib/server/page-audit';
import {auditClientAddress} from './lib/server/request-audit';
import { budgetFailure, publicBudgetKind, publicClientIdentity, isPublicBudgetPath, type PublicBudgetKind } from './lib/request-policy';
import { suppressedRequestKind } from './lib/suppressed-profiles';
import { ARCHIVED_ENDPOINT_MESSAGE, archivedRouteKind, isArchiveMode, isArchiveOnlyPath } from './lib/site-mode';

const limiters = new Map<string, Ratelimit>();

function limiter(kind: PublicBudgetKind) {
  const existing = limiters.get(kind);
  if (existing) return existing;
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('Public request quota is not configured');
  const configured = Number(kind === 'image' ? process.env.PUBLIC_IMAGE_HOURLY_RATE_LIMIT : kind === 'realtime' ? process.env.PUBLIC_REALTIME_HOURLY_RATE_LIMIT : process.env.PUBLIC_API_HOURLY_RATE_LIMIT);
  const defaults: Record<PublicBudgetKind, number> = {query: 600, image: 60, realtime: 3600};
  const maximum = Number.isSafeInteger(configured) && configured > 0 && configured <= 100000 ? configured : defaults[kind];
  const value = new Ratelimit({
    redis: new Redis({url, token}),
    limiter: Ratelimit.slidingWindow(maximum, '1 h'),
    prefix: `ossinsight:${process.env.VERCEL_ENV || process.env.NODE_ENV}:public:${kind}`,
    timeout: 2500,
  });
  limiters.set(kind, value);
  return value;
}

const REMOVED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Page not available</title></head><body style="margin:0;background:#1a1a1b;color:#e9eaee;font:16px/1.6 system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center"><main><h1 style="font-size:22px;margin:0 0 8px">This page is not available</h1><p style="margin:0;color:#a0a0a8">The page you are looking for has been removed.</p></main></body></html>`;

function suppressedResponse(kind: 'page' | 'data') {
  // 410 tells search engines the page is gone for good, so they drop it quickly.
  const headers = {...noStoreHeaders, 'X-Robots-Tag': 'noindex'};
  if (kind === 'page') {
    return new NextResponse(REMOVED_PAGE, {status: 410, headers: {...headers, 'Content-Type': 'text/html; charset=utf-8'}});
  }
  return NextResponse.json({message: 'Not found.'}, {status: 404, headers});
}

// Only static labels enter policy logs. A removal decision must never publish
// the removed account, a resource identifier, a query value or an unknown path.
const dataRouteFamilies = ['/collections/api', '/trending/ai/api', '/api/avatar', '/api/explorer',
  '/api/q', '/api/queries', '/gh/user', '/gh/users', '/gh/repo', '/gh/repos', '/gh/repositories',
  '/gh/organizations', '/api', '/q', '/gh'];
const fixedRoutes = new Set(['/explore', '/privacy', '/llms.txt', '/llms-full.txt', '/sitemap.xml']);

function policyAuditRoute(path: string) {
  const page = analyticsPage(path);
  if (page) return page.route;
  if (fixedRoutes.has(path)) return path;
  const family = dataRouteFamilies.find(prefix => path === prefix || path.startsWith(prefix + '/'));
  return family ? family + '/*' : 'other';
}

function policyRequestContext(request: NextRequest) {
  const method = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(request.method) ? request.method : 'other';
  return {route: policyAuditRoute(request.nextUrl.pathname), method, ...auditClientAddress(request.headers)};
}

function auditPolicyDecision(request: NextRequest, decision: 'account_removal' | 'archive_gone' | 'archive_redirect' | 'archive_only_rewrite',
  kind: 'page' | 'data', statusCode?: number) {
  console.info(JSON.stringify({
    event: 'web_policy_decision', requestId: crypto.randomUUID(), decision, kind,
    ...policyRequestContext(request), statusCode,
  }));
}

// Older Explore pages used Next Image for these seven bundled assets.
const legacyArtwork = new Set(['img1', 'img2', 'ads-prompts', 'ads-2', 'footer-icon-1', 'footer-icon-2', 'footer-icon-3']
  .map(name => '/img/explore/' + name + '.png'));

export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === '/_next/image') {
    const sources = request.nextUrl.searchParams.getAll('url');
    if (sources.length === 1 && legacyArtwork.has(sources[0]) && ['GET', 'HEAD'].includes(request.method)) {
      return NextResponse.redirect(new URL(sources[0], request.url), {status: 307, headers: noStoreHeaders});
    }
    return new NextResponse(null, {status: 404, headers: noStoreHeaders});
  }

  // Accounts whose owners asked to be removed are answered here, before any page renders or any query runs.
  const suppressed = suppressedRequestKind(request.nextUrl.pathname, request.nextUrl.searchParams);
  if (suppressed) {
    const response = suppressedResponse(suppressed);
    auditPolicyDecision(request, 'account_removal', suppressed, response.status);
    return response;
  }

  const archive = isArchiveMode();
  if (archive) {
    const archived = archivedRouteKind(request.nextUrl.pathname);
    if (archived === 'data') {
      const response = NextResponse.json({message: ARCHIVED_ENDPOINT_MESSAGE}, {
        status: 410,
        headers: {
          ...(isGitHubDataPath(request.nextUrl.pathname) ? noStoreHeaders : {'Cache-Control': 'public, max-age=3600'}),
          'X-Robots-Tag': 'noindex',
        },
      });
      auditPolicyDecision(request, 'archive_gone', archived, response.status);
      return response;
    }
    if (archived === 'page') {
      const home = request.nextUrl.clone();
      home.pathname = '/';
      home.search = '';
      const response = NextResponse.redirect(home, 302);
      auditPolicyDecision(request, 'archive_redirect', archived, response.status);
      return response;
    }
  }

  const development = process.env.NODE_ENV === 'development';
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const csp = contentSecurityPolicy(nonce, development);
  const headers = new Headers(request.headers);
  // Replace caller-supplied security metadata before the renderer sees it.
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp);
  // Rewrite live archive-only pages to a missing route for a real 404. Its
  // renderer needs the same trusted request headers as a regular page.
  const rewrite = !archive && isArchiveOnlyPath(request.nextUrl.pathname);
  const options = {request: {headers}};
  const next = rewrite
    ? NextResponse.rewrite(new URL('/_archive-only-page', request.url), options)
    : NextResponse.next(options);
  next.headers.set('Content-Security-Policy', csp);
  if (!development) next.headers.set('Strict-Transport-Security', 'max-age=31536000');
  if (rewrite) {
    next.headers.set('Cache-Control', 'private, no-store');
    // Next renders the final HTTP status after this rewrite.
    auditPolicyDecision(request, 'archive_only_rewrite', 'page');
    return next;
  }
  // The archive queries nothing, so it needs no request quota (and no Redis).
  if (request.method === 'OPTIONS' || archive || !isPublicBudgetPath(request.nextUrl.pathname)) return next;
  const requestId = crypto.randomUUID();
  const admit = () => {
    const page = (request.method === 'GET' || request.method === 'HEAD') && analyticsPage(request.nextUrl.pathname);
    if (page) {
      next.headers.set('X-Request-Id', requestId);
      // Vercel supplies the delivery status and cache outcome in its platform logs.
      if (process.env.VERCEL === '1') {
        writePageAudit({event: 'web_page_admitted', ...pageAuditRecord(page, request.method, request.headers, requestId)});
      }
    }
    return next;
  };
  if (development) return admit();
  try {
    const kind = publicBudgetKind(request.nextUrl.pathname);
    const identity = publicClientIdentity(request.headers, process.env.VERCEL === '1');
    const result = await limiter(kind).limit(quotaAddress(identity));
    const failure = budgetFailure(result);
    if (failure) {
      console.warn(JSON.stringify({event: 'public_request_denied', requestId, kind, status: failure.status, ...policyRequestContext(request)}));
      return NextResponse.json({message: failure.message, requestId}, {
        status: failure.status,
        headers: {...noStoreHeaders, 'Retry-After': String(failure.retryAfter)},
      });
    }
    next.headers.set('X-RateLimit-Limit', String(result.limit));
    next.headers.set('X-RateLimit-Remaining', String(result.remaining));
    return admit();
  } catch {
    console.error(JSON.stringify({event: 'public_request_quota_unavailable', requestId, status: 503, ...policyRequestContext(request)}));
    return NextResponse.json({message: 'Request quota temporarily unavailable.', requestId}, {
      status: 503, headers: {...noStoreHeaders, 'Retry-After': '5'},
    });
  }
}

export const config = {
  // Docs/blog are rewritten to the separate docs deployment. Static assets do
  // not render a document; all other web routes receive a fresh nonce.
  matcher: ['/_next/image', '/((?!_next/static|_next/image|favicon.ico|blog(?:/|$)|docs(?:/|$)|blog-assets(?:/|$)).*)'],
};
