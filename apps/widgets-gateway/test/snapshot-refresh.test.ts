import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { refreshSnapshots, snapshotInventory } from '../scripts/refresh-snapshots';

const widget = '/widgets/official/analyze-repo-stars-history/thumbnail.png';
const png = createCanvas(8, 8).toBuffer('image/png');

test('reviewed inventory preserves old keys and omits duplicates and removed accounts', () => {
  const rows = snapshotInventory([
    widget + '?repo_id=42&color_scheme=light',
    'https://next.ossinsight.io' + widget + '?color_scheme=light&repo_id=42',
    widget + '?user_id=7',
  ], 'fixture:7');
  assert.equal(rows.length, 1);
  const key = Buffer.from('color_scheme=light&repo_id=42').toString('base64url');
  assert.equal(rows[0].snapshotPath, `snapshots/analyze-repo-stars-history/${key}.png`);
  assert.throws(() => snapshotInventory(Array(501).fill(widget)), /500/);
});

test('operator refresh fetches from the configured renderer and writes the existing path', async t => {
  const urls: string[] = [];
  let valid = true;
  const renderer = createServer((req, res) => {
    urls.push(req.url ?? '');
    res.writeHead(200, {'Content-Type': valid ? 'image/png' : 'text/plain'});
    res.end(valid ? png : 'temporarily unavailable');
  });
  renderer.listen(0, '127.0.0.1');
  await once(renderer, 'listening');
  t.after(() => renderer.close());
  const addr = renderer.address();
  assert.ok(addr && typeof addr === 'object');
  const base = `http://127.0.0.1:${addr.port}`;
  const rows = snapshotInventory([widget + '?repo_id=42'], '');
  const written = new Map<string, Buffer>();
  const write = async (key: string, body: Buffer) => { written.set(key, body); };
  const result = await refreshSnapshots(rows, base, write);
  assert.deepEqual(result, {count: 1, bytes: png.length});
  assert.deepEqual(written.get(rows[0].snapshotPath), png);
  assert.deepEqual(urls, [widget + '?repo_id=42']);
  written.clear();
  valid = false;
  await assert.rejects(refreshSnapshots(rows, base, write), /PNG/);
  assert.equal(written.size, 0);
});

test('public thumbnail GET and HEAD serve live images and never invoke the writer', async t => {
  const handlerSource = readFileSync(join(__dirname, '../api/thumbnail.ts'), 'utf8');
  assert.doesNotMatch(handlerSource, /@vercel\/blob|refresh-snapshots|waitUntil/);
  const {default: handler} = await import('../api/thumbnail');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(png), {headers: {'Content-Type': 'image/png'}}));
  for (const method of ['GET','HEAD']) {
    const headers = new Map<string,string>();
    let status = 0;
    let body: Buffer | string | undefined;
    const response = {
      status(code: number) {status = code; return this;},
      setHeader(key: string, value: string) {headers.set(key,value);},
      send(value: Buffer | string) {body=value; return this;},
    };
    await handler({method,url:widget} as IncomingMessage, response as unknown as Parameters<typeof handler>[1]);
    assert.equal(status,200);
    assert.equal(headers.get('X-Widget-Gateway'),'live');
    assert.ok(Buffer.isBuffer(body));
  }
  assert.equal(fetch.mock.calls.length,2);
});
