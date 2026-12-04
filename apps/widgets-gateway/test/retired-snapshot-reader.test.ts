import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createCanvas } from '@napi-rs/canvas';
import { parseWidgetRequest } from '../lib/widget-request';

test('retired gateway serves archived images over HTTP without a store write credential', async t => {
  const image = createCanvas(24, 24).toBuffer('image/png');
  const absentSnapshot = '/' + parseWidgetRequest('official', 'sample', new URLSearchParams({user_id: '9898'}))!.snapshotPath;
  const paths: (string | undefined)[] = [];
  const store = createServer((req, res) => {
    paths.push(req.url);
    assert.equal(req.method, 'GET');
    if (req.url === absentSnapshot) {res.writeHead(404).end(); return;}
    res.writeHead(200, {'Content-Type': 'image/png'});
    res.end(image);
  });
  store.listen(0, '127.0.0.1');
  await once(store, 'listening');
  t.after(() => store.close());
  const address = store.address();
  assert.ok(address && typeof address === 'object');
  process.env.WIDGET_MODE = 'retired';
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-private:4242';
  process.env.SNAPSHOT_BASE_URL = `http://127.0.0.1:${address.port}`;
  delete process.env.BLOB_READ_WRITE_TOKEN;

  const {default: middleware} = await import('../middleware');
  const {default: handler} = await import('../api/thumbnail');
  const gateway = createServer((req, res) => {
    const response = Object.assign(res, {
      status(this: ServerResponse, code: number) { this.statusCode = code; return this; },
      send(this: ServerResponse, body: Buffer | string) { this.end(body); return this; },
    });
    void handler(req, response as Parameters<typeof handler>[1]);
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const gatewayAddress = gateway.address();
  assert.ok(gatewayAddress && typeof gatewayAddress === 'object');
  const response = await fetch(`http://127.0.0.1:${gatewayAddress.port}/widgets/official/sample/thumbnail.png`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Widget-Gateway'), 'retired-snapshot');
  assert.ok((await response.arrayBuffer()).byteLength > 0);
  const base = `http://127.0.0.1:${gatewayAddress.port}`;
  for (const prefix of ['/widgets/official/sample/thumbnail.png?user_id=', '/api/thumbnail?__vendor=official&__name=sample&user_id=']) {
    const missing = await fetch(base + prefix + '9898');
    const reads = paths.length;
    const hidden = await fetch(base + prefix + '4242');
    const edge = middleware(new Request(base + prefix + '4242'));
    assert.equal(edge.headers.has('x-middleware-next'), false);
    assert.equal(paths.length, reads);
    for (const item of [edge, hidden, missing]) {
      assert.equal(item.status, 200);
      assert.equal(item.headers.get('X-Widget-Gateway'), 'retired-notice');
      assert.equal(item.headers.get('Content-Type'), 'image/png');
      assert.equal(item.headers.get('Cache-Control'), 'no-store');
    }
    const expected = Buffer.from(await missing.arrayBuffer());
    assert.deepEqual(Buffer.from(await hidden.arrayBuffer()), expected);
    assert.deepEqual(Buffer.from(await edge.arrayBuffer()), expected);
  }
  assert.equal(paths[0], '/snapshots/sample/_.png');
  assert.deepEqual(paths.slice(1), [absentSnapshot, absentSnapshot]);
});
