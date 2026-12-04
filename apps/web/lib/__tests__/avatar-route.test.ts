import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {NextRequest} from 'next/server';
import * as privacy from '../suppressed-profiles';
import {GET} from '../../app/api/avatar/[owner]/route';

const request = (owner: string) => GET(new NextRequest('https://example.test/api/avatar/sample'), {
  params: Promise.resolve({owner}),
});

afterEach(() => jest.restoreAllMocks());

test.each(['', 'has/slash', 'bad.name', 'a'.repeat(40)])('invalid owner is rejected before fetch', async owner => {
  const fetcher = jest.spyOn(globalThis, 'fetch');
  const response = await request(owner);
  expect(response.status).toBe(400);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([
  ['image/png', '89504e470d0a1a0a'],
  ['image/jpeg', 'ffd8ffe0'],
  ['image/gif', '474946383961'],
  ['image/webp', '524946460000000057454250'],
])('serves a matching %s avatar without retaining it in public caches', async (type, hex) => {
  const bytes = Uint8Array.from(Buffer.from(hex, 'hex'));
  const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes, {
    headers: {'Content-Type': type + '; charset=binary'},
  }));
  const response = await request('sample-bot[bot]');
  expect(fetcher.mock.calls[0][0]).toBe('https://github.com/sample-bot%5Bbot%5D.png?size=80');
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe(type);
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  for (const cache of ['cache-control', 'cdn-cache-control', 'vercel-cdn-cache-control']) expect(response.headers.get(cache)).toBe('no-store');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});

test('returns a complete PNG unchanged for an organization login', async () => {
  const png = Uint8Array.from(readFileSync(join(__dirname, '../../public/img/logo-small.png')));
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(png, {headers: {'Content-Type': 'image/png'}}));
  const response = await request('sample-org');
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
});

test.each([
  ['text/plain', 'ordinary text'], ['image/svg+xml', 'sample'],
  ['image/png', 'ordinary text'], ['', 'sample'], ['image/jpeg', 'GIF89a'],
])('rejects an unsupported or mismatched response', async (type, body) => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {headers: {'Content-Type': type}}));
  const response = await request('sample-owner');
  expect(response.status).toBe(502);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await response.text()).toBe('');
});

test('an unavailable avatar has one public response and a removed login never reaches the provider', async () => {
  jest.spyOn(privacy, 'isSuppressedLogin').mockImplementation(login => login === 'fixture-removed');
  const fetcher = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {status: 404}));
  const hidden = await request('fixture-removed');
  expect(fetcher).not.toHaveBeenCalled();
  const missing = await request('fixture-missing');
  expect(fetcher).toHaveBeenCalledTimes(1);
  for (const response of [hidden, missing]) {
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
    expect(response.headers.get('x-request-id')).toBeTruthy();
  }
  const headers = (res: Response) => Array.from(res.headers.entries()).filter(([name]) => name !== 'x-request-id');
  expect(headers(hidden)).toEqual(headers(missing));
});
