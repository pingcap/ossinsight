import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer, type ServerResponse} from 'node:http';
import {test} from 'node:test';
import {createCanvas, loadImage} from '@napi-rs/canvas';

test('live gateway returns a composed image or a local plain-text response', async t => {
  const image = createCanvas(24, 24).toBuffer('image/png');
  const origin = createServer((req, res) => {
    if (req.url?.includes('/ready/')) {
      res.writeHead(200, {'Content-Type': 'image/png'}).end(image);
    } else if (req.url?.includes('/missing/')) {
      res.writeHead(404, {'Content-Type': 'text/html'}).end('<p>Upstream maintenance page</p>');
    } else {
      res.writeHead(200, {'Content-Type': 'image/png'}).end('Preview not ready');
    }
  });
  origin.listen(0, '127.0.0.1');
  await once(origin, 'listening');
  t.after(() => origin.close());
  const upstream = origin.address();
  assert.ok(upstream && typeof upstream === 'object');
  process.env.WIDGET_MODE = 'notice';
  process.env.WIDGET_ORIGIN = 'http://127.0.0.1:' + upstream.port;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.SNAPSHOT_BASE_URL;

  const {default: handler} = await import('../api/thumbnail');
  const gateway = createServer((req, res) => {
    const response = Object.assign(res, {
      status(this: ServerResponse, code: number) {this.statusCode = code; return this;},
      send(this: ServerResponse, body: Buffer | string) {this.end(body); return this;},
    });
    void handler(req, response as Parameters<typeof handler>[1]);
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const address = gateway.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port;
  for (const [name, status] of [['ready', 200], ['missing', 404], ['incomplete', 502]] as const) {
    const url = base + '/widgets/official/' + name + '/thumbnail.png';
    const response = await fetch(url);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy') || '', /object-src 'none'/);
    if (status === 200) {
      assert.equal(response.headers.get('content-type'), 'image/png');
      const output = await loadImage(Buffer.from(await response.arrayBuffer()));
      assert.equal(output.width, 24);
      assert.ok(output.height > 24);
    } else {
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(await response.text(), 'Widget image unavailable');
      const head = await fetch(url, {method: 'HEAD'});
      assert.equal(head.status, status);
      assert.equal(await head.text(), '');
    }
  }
});
