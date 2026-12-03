import assert from 'node:assert/strict';
import {test} from 'node:test';

test('the gateway reports its routing decision without request data', async t => {
  const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'example:42';
  t.after(() => {
    if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
  });
  const {default: middleware} = await import('../middleware');
  const log = t.mock.method(console, 'info', () => {});
  const forwarded = middleware(new Request('https://example.test/widgets/vendor/name?sample=value'));
  const removed = middleware(new Request('https://example.test/api/thumbnail?__vendor=official&__name=sample&user_id=42'));
  assert.equal(forwarded.headers.get('x-middleware-next'), '1');
  assert.equal(removed.status, 404);
  assert.equal(await removed.text(), 'Widget image unavailable');
  assert.equal(removed.headers.has('x-middleware-next'), false);
  assert.equal(removed.headers.has('x-widget-gateway'), false);
  const missingPage = middleware(new Request('https://example.test/analyze/example'));
  assert.equal(missingPage.status, 404);
  assert.equal(missingPage.headers.has('x-widget-gateway'), false);
  for (const response of [forwarded, removed, missingPage]) {
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
    assert.match(response.headers.get('strict-transport-security') || '', /max-age=/);
  }
  assert.equal(log.mock.calls.length, 3);
  for (const [index, [route, decision]] of [['widgets', 'forwarded'], ['thumbnail', 'unavailable'], ['analyze', 'unavailable']].entries()) {
    const record = JSON.parse(log.mock.calls[index].arguments[0]);
    assert.equal(typeof record.requestId, 'string');
    assert.deepEqual(record, {event: 'widget_gateway_request', requestId: record.requestId, method: 'GET', route, decision});
  }
});
