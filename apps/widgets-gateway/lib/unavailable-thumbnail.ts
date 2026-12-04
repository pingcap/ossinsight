import { parseWidgetRequest, type WidgetRequest } from './widget-request';
import notices from './retired-notice.json';

interface ThumbnailReply {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array<ArrayBuffer>;
}

function textReply(status: number, body: string, headers: Record<string, string> = {}): ThumbnailReply {
  return { status, body, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': String(body.length), ...headers } };
}

/** The routing middleware and the image function validate requests before applying account policy. */
export function thumbnailInput(method: string | undefined, url: URL, retired: boolean): { error: ThumbnailReply } | { widget: WidgetRequest | null } {
  if (method !== 'GET' && method !== 'HEAD') return { error: textReply(405, 'Method Not Allowed', { Allow: 'GET, HEAD' }) };
  const path = url.pathname.match(/^\/widgets\/([^/]+)\/([^/]+)\/thumbnail\.png$/);
  const params = url.searchParams;
  const rewritten = url.pathname === '/api/thumbnail' && params.getAll('__vendor').length === 1 && params.getAll('__name').length === 1;
  const vendor = path?.[1] ?? (rewritten ? params.get('__vendor') ?? undefined : undefined);
  let name: string | undefined;
  try {
    name = path ? decodeURIComponent(path[2]) : rewritten ? params.get('__name') ?? undefined : undefined;
  } catch {
    return { error: textReply(400, 'Invalid widget name') };
  }
  const widget = parseWidgetRequest(vendor, name, params);
  if (!retired && !widget) return { error: textReply(400, 'Invalid widget request') };
  return { widget };
}

/** Both runtimes serve the same notice bytes without reading the renderer, cache or snapshot. */
export function unavailableThumbnail(url: URL, retired: boolean, cacheControl = 'no-store'): ThumbnailReply {
  if (!retired) return textReply(404, 'Widget image unavailable');
  const scheme = url.searchParams.get('color_scheme') === 'light' ? 'light' : 'dark';
  const body = Uint8Array.from(atob(notices[scheme]), char => char.charCodeAt(0));
  return { status: 200, body, headers: { 'Content-Type': 'image/png', 'Content-Length': String(body.byteLength), 'Cache-Control': cacheControl, 'X-Widget-Gateway': 'retired-notice' } };
}
