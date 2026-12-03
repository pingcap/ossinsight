import type {proxy as webProxy} from '../../../../apps/web/proxy';

const {NextRequest} = require('../../../../apps/web/node_modules/next/server');
const originalEnvironment = {...process.env};
let proxy: typeof webProxy;

beforeAll(() => {
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-account:4242';
  ({proxy} = require('../../../../apps/web/proxy'));
});
afterAll(() => { process.env = originalEnvironment; });
afterEach(() => { jest.restoreAllMocks(); });

test.each([
  ['live', '/analyze-user/fixture-account', 'account_removal', 'page', 410],
  ['archive', '/gh/user/4242', 'account_removal', 'data', 404],
  ['archive', '/api/queries/example', 'archive_gone', 'data', 410],
  ['archive', '/analyze-user/someone', 'archive_redirect', 'page', 302],
  ['live', '/privacy', 'archive_only_rewrite', 'page', undefined],
] as const)('%s %s records one policy decision', async (mode, path, decision, kind, statusCode) => {
  process.env.OSSINSIGHT_SITE_MODE = mode;
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  const request = new NextRequest('https://ossinsight.io' + path + '?note=fixture-note', {
    method: 'HEAD', headers: {'x-request-id': 'client-id', cookie: 'fixture-cookie', 'x-forwarded-for': '192.0.2.7'},
  });
  const response = await proxy(request);
  if (statusCode === undefined) expect(response.headers.get('x-middleware-rewrite')).toBeTruthy();
  else expect(response.status).toBe(statusCode);
  expect(info).toHaveBeenCalledTimes(1);
  expect(JSON.parse(info.mock.calls[0][0])).toStrictEqual({
    event: 'web_policy_decision', requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    method: 'HEAD', decision, kind, ...(statusCode === undefined ? {} : {statusCode}),
  });
});

test('a normal archive page emits no block decision', async () => {
  process.env.OSSINSIGHT_SITE_MODE = 'archive';
  const info = jest.spyOn(console, 'info').mockImplementation(() => {});
  const response = await proxy(new NextRequest('https://ossinsight.io/privacy'));
  expect(response.headers.get('x-middleware-next')).toBe('1');
  expect(info).not.toHaveBeenCalled();
});
