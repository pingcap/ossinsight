import assert from 'node:assert/strict';
import {test} from 'node:test';

// node --test runs each file in its own process, so the mode is read fresh here.
process.env.WIDGET_MODE = 'retired';
process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-private:4242';

test('retired mode serves widget images and redirects everything else to the announcement', async t => {
  const {default: middleware} = await import('../middleware');
  t.mock.method(console, 'info', () => {});
  const served = [
    '/widgets/official/analyze-repo-stars-history/thumbnail.png?repo_id=41986369',
    '/api/thumbnail?__vendor=official&__name=compose-activity-trends&repo_id=1',
    '/robots.txt',
  ];
  for (const path of served) {
    const response = middleware(new Request(`https://example.test${path}`));
    assert.equal(response.headers.get('x-middleware-next'), '1', path);
  }
  for (const path of ['/', '/widgets/official/analyze-repo-stars-history?repo_id=1', '/analyze/pingcap/tidb', '/analyze/fixture-private', '/widgets/official/sample?user_id=4242', '/_next/static/x.js']) {
    const response = middleware(new Request(`https://example.test${path}`));
    assert.equal(response.status, 307, path);
    assert.equal(response.headers.get('location'), 'https://ossinsight.io/blog/ossinsight-is-shutting-down');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
  }
});
