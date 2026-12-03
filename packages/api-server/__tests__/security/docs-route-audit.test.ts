import {auditedDocsGet, cachedDocument} from '../../../../apps/docs/lib/route-audit';

const originalEnvironment = {...process.env};
afterEach(() => {
  process.env = {...originalEnvironment};
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test.each([200, 404, 429])('records the returned %i status and a fresh ID on every request', async status => {
  process.env.VERCEL = '1';
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const request = new Request('https://docs.example.test/docs/private-label.mdx?q=private-value', {
    headers: {'x-vercel-forwarded-for': '2001:db8::1', 'x-forwarded-for': '198.51.100.11', 'x-request-id': 'caller-value'},
  });
  const get = auditedDocsGet('/llms.mdx/api/[slug]', async () => new Response('document', {status,
    headers: {'content-type': 'text/markdown', 'cache-control': 'public, max-age=3600'}}));
  const first = await get(request);
  const second = await get(request);
  expect(first.status).toBe(status);
  expect(await first.text()).toBe('document');
  expect(first.headers.get('content-type')).toBe('text/markdown');
  const id = first.headers.get('X-Request-ID');
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  expect(second.headers.get('X-Request-ID')).not.toBe(id);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
    expect(first.headers.get(name)).toContain('no-store');
  }
  expect(JSON.parse(log.mock.calls[0][0])).toEqual({event: 'docs_route_response', requestId: id,
    route: '/llms.mdx/api/[slug]', method: 'GET', statusCode: status, durationMs: expect.any(Number),
    sourceIP: '2001:db8::1', sourceIPSource: 'vercel'});
  expect(log).toHaveBeenCalledTimes(2);
});

test('an unexpected handler failure returns the audited 500 without recording error text', async () => {
  delete process.env.VERCEL;
  delete process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER;
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const get = auditedDocsGet('/api/search', async () => {throw new Error('private-error');});
  const response = await get(new Request('https://docs.example.test/api/search', {method: 'HEAD',
    headers: {'x-forwarded-for': '198.51.100.1', 'x-vercel-forwarded-for': '198.51.100.2'}}));
  expect(response.status).toBe(500);
  expect(await response.text()).toBe('Internal Server Error');
  expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({method: 'HEAD', statusCode: 500,
    sourceIP: 'unavailable', sourceIPSource: 'unconfigured'});
  expect(log.mock.calls[0][0]).not.toContain('private-error');
});

test.each([['192.0.2.1', '192.0.2.1'], ['192.0.2.1, 198.51.100.2', 'unavailable'],
  ['fe80::1%zone', 'unavailable'], ['not-an-ip', 'unavailable']])('uses only a configured single client address (%s)', async (header, expected) => {
  delete process.env.VERCEL;
  process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER = 'x-gateway-client-ip';
  const log = jest.spyOn(console, 'info').mockImplementation(() => {});
  const get = auditedDocsGet('/api/search', async () => new Response(null));
  await get(new Request('https://docs.example.test/api/search', {headers: {'x-gateway-client-ip': header}}));
  expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({sourceIP: expected, sourceIPSource: 'trusted-proxy'});
});

test('fixed document text shares in-flight work, retries failures, and refreshes on expiry', async () => {
  jest.useFakeTimers();
  const render = jest.fn<Promise<string>, []>()
    .mockRejectedValueOnce(new Error('retry')).mockResolvedValueOnce('first').mockResolvedValueOnce('second');
  const read = cachedDocument(render, 3600000);
  await expect(read()).rejects.toThrow('retry');
  const first = read();
  expect(read()).toBe(first);
  expect(await first).toBe('first');
  jest.advanceTimersByTime(3599999);
  expect(await read()).toBe('first');
  jest.advanceTimersByTime(1);
  expect(await read()).toBe('second');
  expect(render).toHaveBeenCalledTimes(3);
});
