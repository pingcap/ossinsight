import {requestAuditContext} from '@ossinsight/types';
import {auditClientAddress} from './request-audit';

const pageRoutes = [
  '/', '/analyze/:owner', '/analyze/:owner/:repo', '/analyze-user/:login',
  '/compare/:owner/:repo/:owner/:repo', '/collections', '/collections/:collectionSlug',
  '/collections/:collectionSlug/trends', '/languages', '/languages/:language',
  '/trending', '/trending/ai', '/trending/:tab',
].map(route => ({route, parts: route.split('/').filter(Boolean)}));

/** Match analytics HTML and RSC navigation. Never record an arbitrary URL or query string. */
export function analyticsPage(pathname: string) {
  if (!pathname.startsWith('/') || pathname.length > 2048 || pathname.includes('//') ||
      /\/(?:opengraph|twitter)-image(?:[-/]|$)/.test(pathname)) return;
  const parts = pathname.split('/').filter(Boolean);
  const match = pageRoutes.find(candidate => candidate.parts.length === parts.length &&
    candidate.parts.every((part, i) => part.startsWith(':') || part === parts[i]));
  if (!match) return;
  const {resource} = requestAuditContext(match.route, 'https://audit.invalid' + pathname);
  return {route: match.route, resource};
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
