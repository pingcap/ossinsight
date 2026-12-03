import {accountSafeAuditContext} from '../suppressed-profiles';
import {auditClientAddress} from './request-audit';

// Next appends a hash to metadata routes inside the (org) and (repo) route
// groups. Match their exact public paths before the dynamic repository page.
// The route tests verify these paths against Next's metadata URL generator.
const socialImageRoutes = [
  ...['opengraph-image', 'twitter-image'].flatMap(name => [
    `/analyze/:owner/${name}-1okd1f`,
    `/analyze/:owner/:repo/${name}-1k31zp`,
    `/analyze-user/:login/${name}`,
    `/collections/:collectionSlug/${name}`,
  ]),
  '/compare/:owner/:repo/:owner/:repo/opengraph-image',
];

const pageRoutes = [
  '/', '/analyze/:owner', '/analyze/:owner/:repo', '/analyze-user/:login',
  '/compare/:owner/:repo/:owner/:repo', '/collections', '/collections/:collectionSlug',
  '/collections/:collectionSlug/trends', '/languages', '/languages/:language',
  '/trending', '/trending/ai', '/trending/:tab',
];
const auditedRoutes = [
  ...socialImageRoutes.map(route => ({route, surface: 'social_image' as const})),
  ...pageRoutes.map(route => ({route, surface: 'page' as const})),
].map(entry => ({...entry, parts: entry.route.split('/').filter(Boolean)}));

/** Match analytics HTML, RSC navigation and data-backed social images. Never record an arbitrary URL or query string. */
export function analyticsPage(pathname: string) {
  if (!pathname.startsWith('/') || pathname.length > 2048 || pathname.includes('//')) return;
  // The static API index wins over [slug]/page, including its trailing-slash form.
  if (pathname === '/collections/api' || pathname === '/collections/api/') return;
  const parts = pathname.split('/').filter(Boolean);
  const match = auditedRoutes.find(candidate => candidate.parts.length === parts.length &&
    candidate.parts.every((part, i) => part.startsWith(':') || part === parts[i]));
  if (!match) return;
  const {resource} = accountSafeAuditContext(match.route, 'https://audit.invalid' + pathname);
  return {route: match.route, surface: match.surface, resource};
}

export function pageAuditRecord(page: NonNullable<ReturnType<typeof analyticsPage>>,
  method: string, headers: Pick<Headers, 'get'>, requestId: string) {
  return {requestId, actor: 'public', method, ...page, ...auditClientAddress(headers)};
}

export function writePageAudit(record: ReturnType<typeof pageAuditRecord> & {
  event: 'web_page_response' | 'web_page_admitted'; statusCode?: number; durationMs?: number;
}) {
  try {
    console.info(JSON.stringify(record));
  } catch {
    // A failing log sink must not change a public response or escape a diagnostics subscriber.
    try { console.warn('Analytics page audit write failed'); } catch { /* both output streams unavailable */ }
  }
}
