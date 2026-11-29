import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createCanvas } from '@napi-rs/canvas';

test('retired gateway serves archived images over HTTP without a store write credential', async t => {
  const image = createCanvas(24, 24).toBuffer('image/png');
  const paths: (string | undefined)[] = [];
  const store = createServer((req, res) => {
    paths.push(req.url);
    assert.equal(req.method, 'GET');
    res.writeHead(200, {'Content-Type': 'image/png'});
    res.end(image);
  });
  store.listen(0, '127.0.0.1');
  await once(store, 'listening');
  t.after(() => store.close());
  const address = store.address();
  assert.ok(address && typeof address === 'object');
  process.env.WIDGET_MODE = 'retired';
  process.env.SNAPSHOT_BASE_URL = `http://127.0.0.1:${address.port}`;
  delete process.env.BLOB_READ_WRITE_TOKEN;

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
  assert.deepEqual(paths, ['/snapshots/sample/_.png']);
});
