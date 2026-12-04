jest.mock('../../../../apps/web/node_modules/@upstash/redis', () => ({Redis: jest.fn()}));
jest.mock('../../../../apps/web/node_modules/@upstash/ratelimit', () => {
  const limit = jest.fn();
  return {limitTestSpy: limit, Ratelimit: class {
    static slidingWindow = jest.fn();
    limit = limit;
  }};
});

import {proxy} from '../../../../apps/web/proxy';
const {NextRequest} = require('../../../../apps/web/node_modules/next/server');
const {limitTestSpy: limit} = require('../../../../apps/web/node_modules/@upstash/ratelimit');
const originalEnvironment = {...process.env};

beforeEach(() => {
  process.env.NODE_ENV = 'production';
  process.env.VERCEL = '1';
  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'synthetic-test-only';
  limit.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {process.env = {...originalEnvironment}; jest.restoreAllMocks();});

test.each(['/', '/llms.txt', '/llms-full.txt', '/sitemap.xml', '/trending?period=past_week',
  '/trending/ai?_rsc=navigation', '/languages/TypeScript?_rsc=navigation'])('quota rejection stops %s before page rendering', async path => {
  limit.mockResolvedValue({success: false, reset: Date.now() + 60000});
  const response = await proxy(new NextRequest('https://ossinsight.io' + path, {headers: {'x-forwarded-for': '192.0.2.7'}}));
  expect(limit).toHaveBeenCalledWith('192.0.2.7');
  expect(response.status).toBe(429);
  expect(response.headers.get('x-middleware-next')).toBeNull();
  expect(response.headers.get('Cache-Control')).toBe('no-store');
});

test.each(['timeout', 'rejected'])('quota backend %s cannot grant access to database-backed rendering', async mode => {
  if (mode === 'timeout') limit.mockResolvedValue({success: true, reason: 'timeout', reset: Date.now()});
  else limit.mockRejectedValue(new Error('Synthetic failure'));
  const response = await proxy(new NextRequest('https://ossinsight.io/', {headers: {'x-forwarded-for': '192.0.2.8'}}));
  expect(response.status).toBe(503);
  expect(response.headers.get('x-middleware-next')).toBeNull();
});

test('allowed page rendering retains nonce security and a bounded quota', async () => {
  limit.mockResolvedValue({success: true, limit: 600, remaining: 599, reset: Date.now() + 3600000});
  const response = await proxy(new NextRequest('https://ossinsight.io/trending', {headers: {'x-forwarded-for': '192.0.2.8'}}));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(response.headers.get('X-RateLimit-Limit')).toBe('600');
  expect(response.headers.get('Content-Security-Policy')).toContain("'strict-dynamic'");
});

test.each(['live', 'archive'])('/privacy forwards its generated nonce in %s mode', async mode => {
  process.env.OSSINSIGHT_SITE_MODE = mode;
  const request = new NextRequest('https://ossinsight.io/privacy', {headers: {
    'x-nonce': 'from-client', 'Content-Security-Policy': "default-src 'none'",
  }});
  const response = await proxy(request);
  const policy = response.headers.get('Content-Security-Policy')!;
  const nonce = policy.match(/'nonce-([^']+)'/)![1];
  expect(nonce).not.toBe('from-client');
  expect(response.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
  expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
  expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
  expect((await proxy(request)).headers.get('Content-Security-Policy')).not.toBe(policy);
  if (mode === 'live') {
    expect(response.headers.get('x-middleware-rewrite')).toBe('https://ossinsight.io/_archive-only-page');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  } else {
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBe('1');
  }
  expect(limit).not.toHaveBeenCalled();
});

test('archive GitHub responses stay uncached while unrelated archive notices retain their cache policy', async () => {
  process.env.OSSINSIGHT_SITE_MODE = 'archive';
  const github = await proxy(new NextRequest('https://ossinsight.io/gh/users/example'));
  expect(github.status).toBe(410);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
    expect(github.headers.get(name)).toBe('no-store');
  }
  const other = await proxy(new NextRequest('https://ossinsight.io/api/queries/example'));
  expect(other.status).toBe(410);
  expect(other.headers.get('Cache-Control')).toBe('public, max-age=3600');
});

test('CORS preflight and static content do not execute the database quota backend', async () => {
  for (const request of [new NextRequest('https://ossinsight.io/api/mcp', {method: 'OPTIONS'}),
    new NextRequest('https://ossinsight.io/seo-widgets-homepage.jpeg')]) {
    const response = await proxy(request);
    expect(response.headers.get('x-middleware-next')).toBe('1');
  }
  expect(limit).not.toHaveBeenCalled();
});

test('a self-hosted gateway gives separate clients independent budgets', async () => {
  delete process.env.VERCEL;
  process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER = 'x-gateway-client';
  limit.mockResolvedValueOnce({success: false, reset: Date.now()+60000})
    .mockResolvedValueOnce({success: true, limit: 600, remaining: 599});
  const request = (address?: string) => new NextRequest('https://example.test/trending', {
    headers: address ? {'x-gateway-client': address, 'x-forwarded-for': '192.0.2.90'} : {},
  });
  expect((await proxy(request('192.0.2.1'))).status).toBe(429);
  expect((await proxy(request('192.0.2.2'))).headers.get('x-middleware-next')).toBe('1');
  expect((await proxy(request())).status).toBe(503);
  expect(limit.mock.calls).toEqual([['192.0.2.1'], ['192.0.2.2']]);
  limit.mockResolvedValue({success: true, limit: 600, remaining: 590});
  for (const address of ['2001:db8::1', '2001:db8::2', '2001:db8:0:1::1']) {
    expect((await proxy(request(address))).headers.get('x-middleware-next')).toBe('1');
  }
  expect(limit.mock.calls.slice(2)).toEqual([['2001:db8::/64'], ['2001:db8::/64'], ['2001:db8:0:1::/64']]);
});

test.each(['live', 'archive'])('old Explore images redirect only to the fixed local artwork in %s mode', async mode => {
  process.env.OSSINSIGHT_SITE_MODE = mode;
  const url = new URL('https://example.test/_next/image?w=640&q=75');
  for (const name of ['img1', 'img2', 'ads-prompts', 'ads-2', 'footer-icon-1', 'footer-icon-2', 'footer-icon-3']) {
    const asset = '/img/explore/' + name + '.png';
    url.searchParams.set('url', asset);
    const response = await proxy(new NextRequest(url));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location')!, url).href).toBe(url.origin + asset);
  }
  url.searchParams.set('url', '/img/unlisted.png');
  const response = await proxy(new NextRequest(url));
  expect(response.status).toBe(404);
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(limit).not.toHaveBeenCalled();
});
