export const ANNOUNCEMENT_URL = 'https://ossinsight.io/blog/ossinsight-is-shutting-down';
export const DATA_URL = 'https://ossinsight.io/data';

export const BODY = JSON.stringify({
  error: 'gone',
  message: 'The OSSInsight API was shut down on December 4, 2026. The data behind it is available for download.',
  data: DATA_URL,
  announcement: ANNOUNCEMENT_URL,
});

// The same notice headers nginx on ng1/ng2 added to API responses before the shutdown.
// Deprecation is RFC 9745 (a Unix time, here 2026-11-20), Sunset is RFC 8594.
const NOTICE_HEADERS: Record<string, string> = {
  Deprecation: '@1795132800',
  Sunset: 'Fri, 04 Dec 2026 00:00:00 GMT',
  Link: `<${ANNOUNCEMENT_URL}>; rel="deprecation"; type="text/html", <${ANNOUNCEMENT_URL}>; rel="sunset"; type="text/html"`,
};

const COMMON_HEADERS: Record<string, string> = {
  ...NOTICE_HEADERS,
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=63072000',
  // Any site that called the API from a browser can read the notice.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Deprecation, Sunset, Link',
  // Every path gets the same answer, so browsers and the Vercel CDN may keep it.
  'Cache-Control': 'public, max-age=3600',
  'CDN-Cache-Control': 'public, max-age=86400',
  'X-Robots-Tag': 'noindex',
};

export interface GoneResponse {
  status: number;
  headers: Record<string, string>;
  body: string | null;
}

/**
 * The answer to any request. A CORS preflight gets 204 instead of 410: a browser treats a
 * preflight that is not 2xx as a network error and never sends the real request, so the
 * calling page could not see the 410 and its notice.
 */
export function respond(method: string, isPreflight: boolean): GoneResponse {
  const upper = method.toUpperCase();
  if (upper === 'OPTIONS' && isPreflight) {
    return {
      status: 204,
      headers: {
        ...COMMON_HEADERS,
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
      body: null,
    };
  }
  return {
    status: 410,
    headers: { ...COMMON_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
    body: upper === 'HEAD' ? null : BODY,
  };
}
