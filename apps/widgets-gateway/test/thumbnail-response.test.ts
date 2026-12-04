import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer, type ServerResponse} from 'node:http';
import {test} from 'node:test';
import {createCanvas, loadImage} from '@napi-rs/canvas';

test('live gateway returns a composed image or a local plain-text response', async t => {
  const image = createCanvas(24, 24).toBuffer('image/png');
  const originPaths: string[] = [];
  const origin = createServer((req, res) => {
    originPaths.push(req.url ?? '');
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

  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-private:4242';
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
  for (const method of ['GET', 'HEAD']) {
    const path = base + '/widgets/official/missing/thumbnail.png?user_id=';
    const unseen = await fetch(path + '9898', {method});
    const calls = originPaths.length;
    const hidden = await fetch(path + '4242', {method});
    assert.equal(originPaths.length, calls);
    for (const response of [hidden, unseen]) {
      assert.equal(response.status, 404);
      assert.equal(response.headers.has('x-widget-gateway'), false);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    assert.equal(await hidden.text(), await unseen.text());
    assert.equal(hidden.headers.get('content-type'), unseen.headers.get('content-type'));
  }
  originPaths.length = 0;
  const canonical = '/widgets/official/ready/thumbnail.png?color_scheme=light&repo_id=42';
  for (const path of [
    '/widgets/official/ready/thumbnail.png?repo_id=42&utm_source=profile&color_scheme=light&__name=another',
    '/api/thumbnail?__vendor=official&__name=ready&repo_id=42&color_scheme=light',
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  }
  assert.deepEqual(originPaths, [canonical, canonical]);

  for (const path of [
    '/widgets/community/ready/thumbnail.png',
    '/widgets/official/Uppercase/thumbnail.png',
    '/widgets/official/ready/thumbnail.png?repo_id=' + '1'.repeat(121),
    '/widgets/official/ready/thumbnail.png?repo_id=42&repo_id=43',
    '/api/thumbnail?__vendor=official&__name=ready&__name=another',
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(base + path, {method});
      assert.equal(response.status, 400);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(await response.text(), method === 'HEAD' ? '' : 'Invalid widget request');
    }
  }
  assert.deepEqual(originPaths, [canonical, canonical]);
});
