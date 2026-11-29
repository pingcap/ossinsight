/** Run locally with an operator-reviewed inventory before retiring the renderer. */
import { readFile, stat } from 'node:fs/promises';
import { put } from '@vercel/blob';
import { loadImage } from '@napi-rs/canvas';
import { isSuppressedRequest, parseSuppressedAccounts } from '../lib/suppression';
import { parseWidgetRequest, type WidgetRequest } from '../lib/widget-request';

const GATEWAY = 'https://next.ossinsight.io';
const DEFAULT_RENDERER = 'https://ossinsight-next-pingcap.vercel.app';
const MAX_ITEMS = 500;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function snapshotInventory(entries: unknown, suppressed = process.env.SUPPRESSED_GITHUB_ACCOUNTS): WidgetRequest[] {
  if (!Array.isArray(entries) || entries.length > MAX_ITEMS) {
    throw new Error('Expected a JSON list with up to 500 widget addresses');
  }
  const accounts = parseSuppressedAccounts(suppressed);
  const widgets = new Map<string, WidgetRequest>();
  for (const [index, entry] of entries.entries()) {
    if (typeof entry !== 'string' || entry.length > 2048) throw new Error(`Invalid widget at entry ${index + 1}`);
    const url = new URL(entry, GATEWAY);
    const match = /^\/widgets\/official\/([a-z0-9-]+)\/thumbnail\.png$/.exec(url.pathname);
    const widget = match && parseWidgetRequest('official', match[1], url.searchParams);
    if (url.origin !== GATEWAY || url.username || url.password || url.hash || !widget) {
      throw new Error(`Invalid widget at entry ${index + 1}`);
    }
    if (!isSuppressedRequest(url, accounts)) widgets.set(widget.snapshotPath, widget);
  }
  return [...widgets.values()];
}

async function readPng(response: Response, remaining: number): Promise<Buffer> {
  const limit = Math.min(MAX_IMAGE_BYTES, remaining);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Renderer returned an empty response');
  let length = 0;
  const chunks: Buffer[] = [];
  try {
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/png') {
      throw new Error('Renderer did not return a PNG');
    }
    if (Number(response.headers.get('content-length')) > limit) throw new Error('Snapshot byte limit exceeded');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error('Snapshot byte limit exceeded');
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const png = Buffer.concat(chunks, length);
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Renderer returned an invalid PNG');
  }
  const pixels = png.readUInt32BE(16) * png.readUInt32BE(20);
  if (pixels === 0 || pixels > MAX_IMAGE_PIXELS) throw new Error('Image dimensions exceed the snapshot limit');
  await loadImage(png); // Preserve the existing snapshot if the replacement cannot be decoded.
  return png;
}

export async function refreshSnapshots(
  widgets: WidgetRequest[], renderer: string, write: (path: string, png: Buffer) => Promise<unknown>,
) {
  const origin = new URL(renderer);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('Invalid widget renderer URL');
  }
  let bytes = 0;
  for (const widget of widgets) {
    if (bytes >= MAX_BATCH_BYTES) throw new Error('Snapshot batch byte limit exceeded');
    const address = new URL(`widgets/official/${widget.name}/thumbnail.png`, origin.href.replace(/\/?$/, '/'));
    address.search = widget.query;
    const response = await fetch(address, {redirect: 'error', signal: AbortSignal.timeout(50_000)});
    const png = await readPng(response, MAX_BATCH_BYTES - bytes);
    await write(widget.snapshotPath, png);
    bytes += png.length;
  }
  return {count: widgets.length, bytes};
}

async function main(args: string[]) {
  const [file, mode] = args;
  if (!file || args.length > 2 || (mode !== undefined && mode !== '--apply')) {
    console.error('Usage: refresh-snapshots <inventory.json> [--apply]');
    process.exitCode = 1;
    return;
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Expected an inventory file up to 1 MiB');
  const widgets = snapshotInventory(JSON.parse(await readFile(file, 'utf8')));
  if (mode !== '--apply') {
    console.info(`Validated ${widgets.length} distinct eligible snapshots`);
    return;
  }
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error('Set BLOB_READ_WRITE_TOKEN in the writer environment');
  const result = await refreshSnapshots(widgets, process.env.WIDGET_ORIGIN ?? DEFAULT_RENDERER, (path, png) =>
    put(path, png, {
      token, access: 'public', addRandomSuffix: false, allowOverwrite: true,
      contentType: 'image/png', cacheControlMaxAge: 300,
    }),
  );
  console.info(`Stored ${result.count} snapshots (${result.bytes} bytes)`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Snapshot refresh failed. Check the inventory, renderer and writer configuration.');
    process.exitCode = 1;
  });
}
