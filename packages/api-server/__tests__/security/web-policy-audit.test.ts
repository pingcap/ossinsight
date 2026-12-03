import type {proxy as webProxy} from '../../../../apps/web/proxy';

const {NextRequest} = require('../../../../apps/web/node_modules/next/server');
const originalEnvironment = {...process.env};
let proxy: typeof webProxy;

beforeAll(() => {
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-account:4242';
  ({proxy} = require('../../../../apps/web/proxy'));
});
beforeEach(() => { process.env.VERCEL = '1'; });
afterAll(() => { process.env = originalEnvironment; });
afterEach(() => { jest.restoreAllMocks(); });

test.each([
  ['live', '/api/q/example?userId=4242', 'account_removal', 'data', 404, '/api/q/*'],
  ['live', '/analyze-user/fixture-account/unknown', 'unmatched_account_page', 'page', undefined, 'other'],
  ['live', '/analyze-user/fixture-other/unknown', 'unmatched_account_page', 'page', undefined, 'other'],
  ['archive', '/gh/user/4242', 'archive_gone', 'data', 410, '/gh/user/*'],
  ['archive', '/analyze-user/fixture-account', 'archive_redirect', 'page', 302, '/analyze-user/:login'],
  ['archive', '/api/queries/example', 'archive_gone', 'data', 410, '/api/queries/*'],
  ['archive', '/analyze-user/someone', 'archive_redirect', 'page', 302, '/analyze-user/:login'],
  ['live', '/privacy', 'archive_only_rewrite', 'page', undefined, '/privacy'],
] as const)('%s %s records one policy decision', async (mode, path, decision, kind, statusCode, route) => {
  process.env.OSSINSIGHT_SITE_MODE = mode;
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  const request = new NextRequest('https://ossinsight.io' + path + (path.includes('?') ? '&' : '?') + 'note=fixture-note', {
    method: 'HEAD', headers: {'x-request-id': 'client-id', cookie: 'fixture-cookie', 'x-forwarded-for': '192.0.2.7'},
  });
  const response = await proxy(request);
  if (statusCode === undefined) expect(response.headers.get('x-middleware-rewrite')).toBeTruthy();
  else expect(response.status).toBe(statusCode);
  expect(info).toHaveBeenCalledTimes(1);
  expect(JSON.parse(info.mock.calls[0][0])).toStrictEqual({
    event: 'web_policy_decision', requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    method: 'HEAD', route, sourceIP: '192.0.2.7', sourceIPSource: 'vercel', decision, kind, ...(statusCode === undefined ? {} : {statusCode}),
  });
});

test('an unconfigured self-hosted policy decision records an unavailable source', async () => {
  delete process.env.VERCEL;
  delete process.env.AUDIT_TRUSTED_CLIENT_IP_HEADER;
  process.env.OSSINSIGHT_SITE_MODE = 'live';
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  await proxy(new NextRequest('https://web.invalid/privacy', {headers: {'x-forwarded-for': '192.0.2.9'}}));
  const record = JSON.parse(info.mock.calls[0][0]);
  expect(record).toMatchObject({route: '/privacy', sourceIP: 'unavailable', sourceIPSource: 'unconfigured'});
});

test('a normal archive page emits no block decision', async () => {
  process.env.OSSINSIGHT_SITE_MODE = 'archive';
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  const response = await proxy(new NextRequest('https://ossinsight.io/privacy'));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(info).not.toHaveBeenCalled();
});
