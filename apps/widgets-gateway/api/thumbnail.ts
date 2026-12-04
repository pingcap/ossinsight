import type { IncomingMessage, ServerResponse } from 'node:http';
import { responseHeaders } from '../lib/response-headers';
import { hasAccountSelector, isSuppressedRequest, parseSuppressedAccounts } from '../lib/suppression';
import { readPng } from '../lib/read-png';
import { thumbnailInput, unavailableThumbnail } from '../lib/unavailable-thumbnail';
import { composeWithBar } from '../lib/compose';
import { noticeText, retiredSnapshotText, widgetThumbnailUrl, type WidgetRequest } from '../lib/widget-request';

/**
 * `notice`: the widget service is still running. Fetch the live image and attach a shutdown notice.
 * `retired`: the widget service is gone. Serve the stored copy with a retired notice, or the notice alone.
 */
const suppressedAccounts = parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS);
const MODE = process.env.WIDGET_MODE === 'retired' ? 'retired' : 'notice';
const ORIGIN = (process.env.WIDGET_ORIGIN ?? 'https://ossinsight-next-pingcap.vercel.app').replace(/\/$/, '');
const ORIGIN_TIMEOUT_MS = 50_000;
const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;

/** The response object Vercel passes to Node.js functions: Node's own, plus two helpers. */
type FunctionResponse = ServerResponse & {
  status(code: number): FunctionResponse;
  send(body: Buffer | string): FunctionResponse;
};

function snapshotBaseUrl(): string | null {
  if (process.env.SNAPSHOT_BASE_URL) {
    return process.env.SNAPSHOT_BASE_URL.replace(/\/$/, '');
  }
  // A read-write token looks like `vercel_blob_rw_<storeId>_<secret>`; public files live under the store id.
  const storeId = process.env.BLOB_READ_WRITE_TOKEN?.split('_')[3];
  return storeId ? `https://${storeId.toLowerCase()}.public.blob.vercel-storage.com` : null;
}

async function readSnapshot(widget: WidgetRequest): Promise<{ png: Buffer; date: Date | null } | null> {
  const base = snapshotBaseUrl();
  if (!base) {
    return null;
  }
  try {
    const response = await fetch(`${base}/${widget.snapshotPath}`, { signal: AbortSignal.timeout(10_000) });
    const modified = response.headers.get('last-modified');
    const date = modified ? new Date(modified) : null;
    return {
      png: await readPng(response, MAX_THUMBNAIL_BYTES),
      date: date && !Number.isNaN(date.getTime()) ? date : null,
    };
  } catch {
    console.error('snapshot read failed');
    return null;
  }
}

function sendPng(res: FunctionResponse, png: Buffer, cacheControl: string, source: string) {
  res.status(200);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('X-Widget-Gateway', source);
  res.send(png);
}

export default async function handler(req: IncomingMessage, res: FunctionResponse) {
  for (const [key, value] of Object.entries(responseHeaders)) res.setHeader(key, value);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url ?? '/', 'https://next.ossinsight.io');
  const retired = MODE === 'retired';
  const input = thumbnailInput(req.method, url, retired);
  function sendReply(reply: ReturnType<typeof unavailableThumbnail>) {
    for (const [key, value] of Object.entries(reply.headers)) res.setHeader(key, value);
    res.statusCode = reply.status;
    res.end(req.method === 'HEAD' ? undefined : reply.body);
  }
  if ('error' in input) {
    sendReply(input.error);
    return;
  }
  const { widget } = input;
  const scheme = url.searchParams.get('color_scheme') === 'light' ? 'light' : 'dark';

  const removed = isSuppressedRequest(url, suppressedAccounts);
  // The same cache policy applies to every account-bound image, including missing ones.
  const cachePolicy = (value: string) => hasAccountSelector(url) ? 'no-store' : value;

  if (retired) {
    const snapshot = widget && !removed ? await readSnapshot(widget) : null;
    if (snapshot) {
      try {
        const png = await composeWithBar(snapshot.png, scheme, retiredSnapshotText(snapshot.date));
        sendPng(res, png, cachePolicy('public, max-age=86400, s-maxage=2592000'), 'retired-snapshot');
        return;
      } catch {
        console.error('compose failed for snapshot');
      }
    }
    sendReply(unavailableThumbnail(url, true, cachePolicy('public, max-age=86400, s-maxage=86400')));
    return;
  }

  if (!widget) {
    res.status(400).send('Invalid widget request');
    return;
  }

  if (removed) {
    sendReply(unavailableThumbnail(url, false));
    return;
  }
  let upstream: Response | null = null;
  try {
    upstream = await fetch(widgetThumbnailUrl(widget, ORIGIN), { redirect: 'error', signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS) });
    const original = await readPng(upstream, MAX_THUMBNAIL_BYTES);
    const png = await composeWithBar(original, scheme, noticeText());
    sendPng(res, png, cachePolicy('public, max-age=3600, s-maxage=3600'), 'live');
    return;
  } catch {
    console.error('live widget image unavailable');
  }

  // The widget service failed. Show the last good image for this address if there is one.
  const snapshot = await readSnapshot(widget);
  if (snapshot) {
    try {
      const png = await composeWithBar(snapshot.png, scheme, noticeText());
      sendPng(res, png, cachePolicy('public, max-age=600, s-maxage=600'), 'snapshot');
      return;
    } catch {
      console.error('compose failed for snapshot');
    }
  }

  // Error documents belong to the upstream origin. Keep its error status when applicable.
  const status = upstream?.status ?? 502;
  if (status === 404) {
    sendReply(unavailableThumbnail(url, false));
    return;
  }
  res.setHeader('X-Widget-Gateway', 'origin-error');
  res.status(status >= 400 && status < 600 ? status : 502).send('Widget image unavailable');
}
