import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BODY, respond } from '../lib/gone';

test('every method gets 410 with the JSON notice', () => {
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'get']) {
    const r = respond(method, false);
    assert.equal(r.status, 410);
    assert.equal(r.body, BODY);
    assert.equal(r.headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(r.headers['Access-Control-Allow-Origin'], '*');
    assert.equal(r.headers.Sunset, 'Fri, 04 Dec 2026 00:00:00 GMT');
  }
});

test('the notice names the shutdown date and links the data and announcement', () => {
  const body = JSON.parse(BODY);
  assert.equal(body.error, 'gone');
  assert.match(body.message, /December 4, 2026/);
  assert.equal(body.data, 'https://ossinsight.io/data');
  assert.equal(body.announcement, 'https://ossinsight.io/blog/ossinsight-is-shutting-down');
});

test('HEAD gets 410 without a body', () => {
  const r = respond('HEAD', false);
  assert.equal(r.status, 410);
  assert.equal(r.body, null);
});

test('a CORS preflight gets 204 so the browser goes on to read the 410', () => {
  const r = respond('OPTIONS', true);
  assert.equal(r.status, 204);
  assert.equal(r.body, null);
  assert.equal(r.headers['Access-Control-Allow-Origin'], '*');
  assert.ok(r.headers['Access-Control-Allow-Methods'].includes('POST'));
});

test('OPTIONS that is not a preflight gets 410', () => {
  assert.equal(respond('OPTIONS', false).status, 410);
});

test('the JSON notice and the bodyless responses carry the API browser headers', () => {
  for (const [method, preflight] of [['GET', false], ['HEAD', false], ['OPTIONS', true]] as const) {
    const { headers } = respond(method, preflight);
    assert.equal(headers['Content-Security-Policy'], "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(headers['X-Frame-Options'], 'DENY');
    assert.equal(headers['Strict-Transport-Security'], 'max-age=63072000');
  }
});
