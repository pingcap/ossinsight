import {createServer, type Server} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readdirSync} from 'node:fs';
import {join, posix, sep} from 'node:path';
import {normalizeAppPath} from 'next/dist/shared/lib/router/utils/app-paths';
import {fillMetadataSegment} from 'next/dist/lib/metadata/get-metadata-route';
import {NextRequest} from 'next/server';
import {proxy} from '../../proxy';
import {analyticsPage} from '../server/page-audit';

const mockLimit = jest.fn();
jest.mock('@upstash/redis', () => ({Redis: class {}}));
jest.mock('@upstash/ratelimit', () => ({Ratelimit: class {
  static slidingWindow() { return {}; }
  limit = mockLimit;
}}));

const original = process.env;
beforeEach(() => {
  process.env = {...original, VERCEL: '1', NODE_ENV: 'production', OSSINSIGHT_SITE_MODE: 'live',
    UPSTASH_REDIS_REST_URL: 'https://fixture.invalid', UPSTASH_REDIS_REST_TOKEN: 'fixture'};
  mockLimit.mockReset().mockResolvedValue({success: true, limit: 10, remaining: 9});
});
afterEach(() => { process.env = original; jest.restoreAllMocks(); });

test('admitted analytics pages record a generated ID and reviewed resource fields', async () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const request = new NextRequest('https://web.invalid/analyze/pingcap/tidb?private=fixture-private', {
    headers: {'x-request-id': 'fixture-private', 'x-forwarded-for': '192.0.2.5', cookie: 'fixture-private'}});
  const response = await proxy(request);
  expect(log).toHaveBeenCalledTimes(1);
  const record = JSON.parse(log.mock.calls[0][0]);
  expect(record).toMatchObject({event: 'web_page_admitted', actor: 'public', route: '/analyze/:owner/:repo',
    resource: '/analyze/pingcap/tidb', method: 'GET', sourceIP: '192.0.2.5', requestId: response.headers.get('X-Request-Id')});
  expect(record.requestId).toMatch(/^[a-f0-9-]{36}$/);
  const next = await proxy(request);
  expect(next.headers.get('X-Request-Id')).not.toBe(record.requestId);
  expect(record).not.toHaveProperty('statusCode');
  expect(JSON.stringify(record)).not.toContain('fixture-private');
});

test('cacheable page paths are recognized and unrelated paths produce no page event', () => {
  expect(analyticsPage('/collections/web-frameworks/trends/')?.resource).toBe('/collections/web-frameworks/trends');
  expect(analyticsPage('/collections/api/trends')?.route).toBe('/collections/:collectionSlug/trends');
  expect(analyticsPage('/languages/secret%20marker')?.resource).toBe('/languages/[redacted]');
  expect(analyticsPage('/analyze/acme/a%2Fb')?.resource).toBe('/analyze/acme/[redacted]');
  expect(analyticsPage('/analyze/acme/ghp_synthetic')?.resource).toBe('/analyze/acme/[redacted]');
  for (const path of ['/api/q/activity', '/collections/api', '/collections/api/', '/analyze-user/acme/unregistered-image', '/analyze/u/r/x', '/docs', '/privacy']) {
    expect(analyticsPage(path)).toBeUndefined();
  }
});

// These informational pages and bundled illustrations do not load analytics.
const informationalRenderers = new Set([
  'data/page.tsx', 'privacy/page.tsx', 'explore/page.tsx',
  'opengraph-image.tsx', 'explore/opengraph-image.tsx',
]);
const renderers = readdirSync(join(__dirname, '../../app'), {recursive: true, encoding: 'utf8'})
  .map(file => file.split(sep).join('/'))
  .filter(file => !file.split('/').some(part => part.startsWith('_')))
  .filter(file => /(?:^|\/)(?:page|opengraph-image|twitter-image)\.(?:tsx?|mdx)$/.test(file))
  .sort();

test.each(renderers)('%s has reviewed analytics audit coverage', async file => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const parent = posix.dirname('/' + file);
  const name = posix.parse(file).name;
  const params = Object.fromEntries(Array.from(parent.matchAll(/\[([a-zA-Z0-9_]+)\]/g),
    ([, key]) => [key, 'sample-' + key.toLowerCase()]));
  const pathname = name === 'page'
    ? normalizeAppPath('/' + file.slice(0, -posix.extname(file).length)).replace(/\[([^\]]+)\]/g, (_, key) => params[key])
    : fillMetadataSegment(parent, params, name, false);
  if (informationalRenderers.has(file)) {
    expect(analyticsPage(pathname)).toBeUndefined();
    return;
  }

  const response = await proxy(new NextRequest('https://web.invalid' + pathname + '?v=private-fixture', {
    method: 'HEAD', headers: {'x-forwarded-for': '192.0.2.5'},
  }));
  expect(log).toHaveBeenCalledTimes(1);
  const record = JSON.parse(log.mock.calls[0][0]);
  expect(record).toMatchObject({event: 'web_page_admitted', surface: name === 'page' ? 'page' : 'social_image',
    method: 'HEAD', sourceIP: '192.0.2.5', requestId: response.headers.get('X-Request-Id')});
  expect(record.requestId).toMatch(/^[a-f0-9-]{36}$/);
  // A new static route must not silently inherit a sibling's dynamic resource policy.
  const values = new Set(Object.values(params));
  expect(record.route.replace(/:[^/]+/g, '*')).toBe(pathname.split('/').map(part => values.has(part) ? '*' : part).join('/'));
  if (name !== 'page') expect(record.resource).toBe(pathname);
  expect(JSON.stringify(record)).not.toContain('private-fixture');
});

test('metadata routes keep ordinary repository names and private values distinct', () => {
  expect(analyticsPage('/analyze/acme/opengraph-image-tool')?.surface).toBe('page');
  expect(analyticsPage('/opengraph-image')).toBeUndefined();
  expect(analyticsPage('/explore/opengraph-image')).toBeUndefined();
  expect(analyticsPage('/compare/a/one/b/two/twitter-image')).toBeUndefined();
  expect(analyticsPage('/analyze/acme/ghp_synthetic/twitter-image-1k31zp')?.resource)
    .toBe('/analyze/acme/[redacted]/twitter-image-1k31zp');
});

test('quota denials and archive redirects do not claim a page admission', async () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockLimit.mockResolvedValue({success: false, reset: Date.now() + 1000});
  const request = new NextRequest('https://web.invalid/analyze/acme/repo', {headers: {'x-forwarded-for': '192.0.2.5'}});
  expect((await proxy(request)).status).toBe(429);
  process.env.OSSINSIGHT_SITE_MODE = 'archive';
  expect((await proxy(request)).status).toBe(302);
  expect(log.mock.calls.some(([s]) => String(s).includes('web_page_admitted'))).toBe(false);
});

test.each([
  ['/collections/api', 'public_request_denied', 429, '/collections/api/*'],
  ['/analyze/acme/repo/twitter-image-1k31zp', 'public_request_quota_unavailable', 503, '/analyze/:owner/:repo/twitter-image-1k31zp'],
] as const)('quota failure for %s records trusted context without resource values', async (path, event, status, route) => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  if (status === 429) mockLimit.mockResolvedValue({success: false, reset: Date.now() + 1000});
  else mockLimit.mockRejectedValue(new Error('local-fixture-error'));
  const request = new NextRequest('https://web.invalid' + path + '?note=local-fixture-note',
    {headers: {'x-forwarded-for': '192.0.2.8', cookie: 'local-fixture-cookie'}});
  const response = await proxy(request);
  expect(response.status).toBe(status);
  const entries = [...warn.mock.calls, ...error.mock.calls];
  expect(entries).toHaveLength(1);
  const record = JSON.parse(entries[0][0]);
  expect(record).toMatchObject({event, route, method: 'GET', sourceIP: '192.0.2.8',
    sourceIPSource: 'vercel', status, requestId: (await response.json()).requestId});
  expect(record).not.toHaveProperty('resource');
  expect(entries[0][0]).not.toContain('local-fixture');
});

test('a log sink failure preserves the quota-approved response', async () => {
  jest.spyOn(console, 'info').mockImplementation(() => { throw new Error('unavailable'); });
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const request = new NextRequest('https://web.invalid/collections', {headers: {'x-forwarded-for': '192.0.2.5'}});
  expect((await proxy(request)).status).toBe(200);
  expect(warning).toHaveBeenCalledWith('Analytics page audit write failed');
});

test.each(['/analyze/acme/repo', '/analyze/acme/repo/opengraph-image-1k31zp'])(
  'self-hosted analytics admission uses the trusted gateway for %s', async pathname => {
    delete process.env.VERCEL;
    process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER = 'x-origin-client';
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const url = 'https://web.invalid' + pathname;
    const missing = await proxy(new NextRequest(url));
    expect(missing.status).toBe(503);
    expect(missing.headers.get('x-middleware-next')).toBeNull();
    expect(mockLimit).not.toHaveBeenCalled();
    const admitted = await proxy(new NextRequest(url, {headers: {'x-origin-client': '192.0.2.7'}}));
    expect(admitted.headers.get('x-middleware-next')).toBe('1');
    expect(admitted.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
    expect(mockLimit).toHaveBeenCalledWith('192.0.2.7');
  },
);

test('the self-hosted HTTP server records the final status once for each admitted page', async () => {
  delete process.env.VERCEL;
  process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER = 'x-origin-client';
  await import('../server/page-audit-node');
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const server: Server = createServer((req, res) => {
    if (req.url !== '/privacy') res.setHeader('X-Request-Id', randomUUID());
    res.writeHead(req.url?.startsWith('/analyze/') ? 404 : 200);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing fixture address');
    for (const page of ['/', '/analyze/acme/missing?private=fixture-private', '/analyze-user/reader/opengraph-image', '/privacy']) {
      await (await fetch('http://127.0.0.1:' + address.port + page, {headers: {'x-origin-client': '192.0.2.7'}})).text();
    }
    const records = log.mock.calls.map(([line]) => JSON.parse(line));
    expect(records.map(r => r.statusCode)).toEqual([200, 404, 200]);
    expect(records[2]).toMatchObject({surface: 'social_image', resource: '/analyze-user/reader/opengraph-image'});
    expect(records[1]).toMatchObject({event: 'web_page_response', resource: '/analyze/acme/missing',
      sourceIP: '192.0.2.7', durationMs: expect.any(Number)});
    expect(JSON.stringify(records)).not.toContain('fixture-private');
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
