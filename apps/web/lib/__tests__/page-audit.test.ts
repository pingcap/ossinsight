import {createServer, type Server} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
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
  expect(record).not.toHaveProperty('statusCode');
  expect(JSON.stringify(record)).not.toContain('fixture-private');
});

test('cacheable page paths are recognized and unrelated paths produce no page event', () => {
  expect(analyticsPage('/collections/web-frameworks/trends/')?.resource).toBe('/collections/web-frameworks/trends');
  expect(analyticsPage('/languages/secret%20marker')?.resource).toBe('/languages/[redacted]');
  expect(analyticsPage('/analyze/acme/a%2Fb')?.resource).toBe('/analyze/acme/[redacted]');
  expect(analyticsPage('/analyze/acme/ghp_synthetic')?.resource).toBe('/analyze/acme/[redacted]');
  for (const path of ['/api/q/activity', '/analyze-user/acme/unregistered-image', '/analyze/u/r/x', '/docs', '/privacy']) {
    expect(analyticsPage(path)).toBeUndefined();
  }
});

test('data-backed metadata URLs emitted by Next carry their own audit identity', async () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const groups = [
    {parent: '/analyze/(org)/[owner]', params: {owner: 'acme'}},
    {parent: '/analyze/(repo)/[owner]/[repo]', params: {owner: 'acme', repo: 'demo'}},
    {parent: '/analyze-user/[login]', params: {login: 'reader'}},
    {parent: '/collections/[slug]', params: {slug: 'web-frameworks'}},
    {parent: '/compare/[owner1]/[repo1]/[owner2]/[repo2]',
      params: {owner1: 'acme', repo1: 'one', owner2: 'others', repo2: 'two'}},
  ];
  const ids = new Set<string>();
  for (const {parent, params} of groups) {
    for (const name of ['opengraph-image', 'twitter-image']) {
      if (!existsSync(join(__dirname, '../../app', parent, name + '.tsx'))) continue;
      const pathname = fillMetadataSegment(parent, params, name, false);
      const response = await proxy(new NextRequest('https://web.invalid' + pathname + '?v=private-fixture', {method: 'HEAD'}));
      const record = JSON.parse(log.mock.calls.at(-1)![0]);
      expect(record).toMatchObject({event: 'web_page_admitted', surface: 'social_image', resource: pathname,
        method: 'HEAD', requestId: response.headers.get('X-Request-Id')});
      expect(record.route).not.toContain('acme');
      expect(JSON.stringify(record)).not.toContain('private-fixture');
      ids.add(record.requestId);
    }
  }
  expect(ids.size).toBe(9);
  expect(log).toHaveBeenCalledTimes(9);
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
  const request = new NextRequest('https://web.invalid/analyze/acme/repo');
  expect((await proxy(request)).status).toBe(429);
  process.env.OSSINSIGHT_SITE_MODE = 'archive';
  expect((await proxy(request)).status).toBe(302);
  expect(log.mock.calls.some(([s]) => String(s).includes('web_page_admitted'))).toBe(false);
});

test('a log sink failure preserves the quota-approved response', async () => {
  jest.spyOn(console, 'info').mockImplementation(() => { throw new Error('unavailable'); });
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await proxy(new NextRequest('https://web.invalid/collections'))).status).toBe(200);
  expect(warning).toHaveBeenCalledWith('Analytics page audit write failed');
});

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
