// Load the real web route handlers and authorization service. Only endpoint
// storage and database execution are replaced with an isolated fixture.
jest.mock('@/lib/server/route-audit', () => require('../../../../apps/web/lib/server/route-audit'), {virtual: true});
jest.mock('@/lib/cors', () => require('../../../../apps/web/lib/cors'), {virtual: true});
jest.mock('@/lib/data-quality', () => require('../../../../apps/web/lib/data-quality'), {virtual: true});
jest.mock('@/lib/data-service/executor/utils', () => require('../../../../apps/web/lib/data-service/executor/utils'), {virtual: true});
jest.mock('@/lib/data-service', () => ({
  ...require('../../../../apps/web/lib/data-service/executor/utils'),
  ...require('../../../../apps/web/lib/data-service/errors'),
  executeEndpoint: jest.fn(),
}), {virtual: true});
jest.mock('@/lib/data-service/endpoints', () => ({__esModule: true, default: jest.fn(), hasEndpoint: () => true}), {virtual: true});
jest.mock('../../../../apps/web/lib/data-service/query', () => ({executeRows: jest.fn()}));
jest.mock('@/lib/data-service/routes', () => require('../../../../apps/web/lib/data-service/routes'), {virtual: true});

import {withRequestAudit} from '../../../../apps/web/lib/server/request-audit';
const {NextRequest} = require('../../../../apps/web/node_modules/next/server');
const {default: loadEndpoint} = require('@/lib/data-service/endpoints');
const {executeEndpoint} = require('@/lib/data-service');
const {executeRows} = require('../../../../apps/web/lib/data-service/query');
const routes = [
  ['/api/queries', require('../../../../apps/web/app/api/queries/[...query]/route').GET],
  ['/api/q', require('../../../../apps/web/app/api/q/[...query]/route').GET],
  ['/q', require('../../../../apps/web/app/q/[...query]/route').GET],
  ['/api/q/explain', require('../../../../apps/web/app/api/q/explain/[...query]/route').GET],
  ['/q/explain', require('../../../../apps/web/app/q/explain/[...query]/route').GET],
] as const;
const query = 'collection-members-security-fixture';
let visible: boolean;
const originalEnvironment = {...process.env};

beforeEach(() => {
  delete process.env.CORS_ALLOWED_ORIGINS;
  visible = true;
  jest.clearAllMocks();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  loadEndpoint.mockResolvedValue({config: {public: true, params: [{name: 'collectionId', type: 'integer', default: 7}]}, sql: 'SELECT 1'});
  executeEndpoint.mockResolvedValue({params: {collectionId: 7}, sql: 'SELECT 1', data: [{name: 'fixture'}], types: {name: 'VARCHAR'}});
  executeRows.mockImplementation(async (sql: string) => ({
    rows: sql.startsWith('SELECT id FROM collections') ? (visible ? [{id: 7}] : []) : [{id: 'TableReader'}],
    types: {id: 'VARCHAR'},
  }));
});
afterEach(() => {process.env = {...originalEnvironment}; jest.restoreAllMocks();});

function expectUncacheable(response: Response) {
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
    expect(response.headers.get(name)).toBe('no-store');
  }
  expect(response.headers.get('Expires')).toBeNull();
}

describe.each(routes)('%s collection authorization', (prefix, get) => {
  test.each(['?collectionId=7', ''])('revocation is checked for the same URL with explicit or default scope (%s)', async suffix => {
    const url = `https://example.test${prefix}/${query}${suffix}`;
    const invoke = () => get(new NextRequest(url), {params: Promise.resolve({query: [query]})});
    const first = await invoke();
    expect(first.status).toBe(200);
    expectUncacheable(first);

    visible = false;
    const second = await invoke();
    expect(second.status).toBe(404);
    expect(await second.json()).toEqual({message: 'Collection not found.'});
    expectUncacheable(second);
    const checks = executeRows.mock.calls.filter(([sql]: [string]) => sql.startsWith('SELECT id FROM collections'));
    expect(checks).toHaveLength(2);
    for (const [sql, params] of checks) {
      expect(sql).toContain('public = 1');
      expect(params).toEqual({id: 7});
    }
    expect(executeEndpoint).toHaveBeenCalledTimes(prefix.includes('/explain') ? 0 : 1);
  });
});

test('the boundary overrides legacy CDN headers and expiry even for query projections without a collection parameter', async () => {
  const response = await withRequestAudit('GET /api/queries/[...query]', async () => Response.json({data: []}, {
    headers: {'Cache-Control': 'public, max-age=60', 'CDN-Cache-Control': 'max-age=300',
      'Vercel-CDN-Cache-Control': 'max-age=3600', 'Expires': new Date(Date.now() + 3600000).toUTCString()},
  }))();
  expectUncacheable(response);
});

test('unexpected execution errors remain uncacheable and redacted', async () => {
  executeEndpoint.mockRejectedValueOnce(new Error('private execution detail'));
  const get = routes[0][1];
  const response = await get(new NextRequest(`https://example.test/api/queries/${query}`), {params: Promise.resolve({query: [query]})});
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({message: 'Internal Server Error'});
  expectUncacheable(response);
});

test('unrelated public repository images retain their existing cache policy', async () => {
  const response = await withRequestAudit('GET /api/avatar/[owner]', async () => new Response('image', {
    headers: {'Cache-Control': 'public, max-age=60', 'Vercel-CDN-Cache-Control': 'max-age=3600'},
  }))();
  expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
  expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('max-age=3600');
});

test('the web query route checks visibility before publishing a data-quality status', async () => {
  const quality = jest.spyOn(require('@/lib/data-quality'), 'getQueryDataQuality').mockReturnValue('blocked');
  loadEndpoint.mockResolvedValueOnce({config: {public: false, params: []}, sql: 'SELECT 1'});
  try {
    const name = 'private-query';
    const response = await routes[0][1](new NextRequest(`https://example.test/api/queries/${name}`),
      {params: Promise.resolve({query: [name]})});
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({message: 'Endpoint not found.'});
    expect(quality).not.toHaveBeenCalled();
  } finally { quality.mockRestore(); }
});

test.each(routes.filter(([path]) => !path.includes('/explain')))('%s removes account rows on a repository query', async (prefix, get) => {
  const rules = require('../../../../apps/web/lib/suppressed-profiles');
  const policy = rules.createSuppression([{login: 'removed-fixture', id: 42}]);
  jest.spyOn(rules, 'visibleRows').mockImplementation(policy.visibleRows);
  jest.spyOn(rules, 'hasSuppressedParameter').mockImplementation(policy.hasSuppressedParameter);
  loadEndpoint.mockResolvedValue({config: {public: true, params: []}, sql: 'SELECT 1'});
  executeEndpoint.mockResolvedValue({params: {}, sql: 'SELECT 1',
    data: [{actor_login: 'removed-fixture'}, {actor_login: 'visible-fixture'}], types: {actor_login: 'VARCHAR'}});
  const url = 'https://example.test' + prefix + '/fixture?repoId=42';
  const result = await get(new NextRequest(url), {params: Promise.resolve({query: ['fixture']})});
  expect(result.status).toBe(200);
  const body = await result.text();
  expect(body).toContain('visible-fixture');
  expect(body).not.toContain('removed-fixture');
  const blocked = await get(new NextRequest(url + '&owner=removed-fixture'), {params: Promise.resolve({query: ['fixture']})});
  expect(blocked.status).toBe(404);
  expect(executeEndpoint).toHaveBeenCalledTimes(1);
});

test.each(routes)('%s applies account defaults before querying or explaining', async (prefix, get) => {
  const rules = require('../../../../apps/web/lib/suppressed-profiles');
  const policy = rules.createSuppression([{login: 'removed-fixture', id: 42}]);
  jest.spyOn(rules, 'hasSuppressedParameter').mockImplementation(policy.hasSuppressedParameter);
  loadEndpoint.mockResolvedValue({config: {public: true, params: [{name: 'ownerId', type: 'integer', default: 42}]}, sql: 'SELECT 1'});
  const url = 'https://example.test' + prefix + '/fixture';
  const invoke = (suffix: string) => get(new NextRequest(url + suffix), {params: Promise.resolve({query: ['fixture']})});
  const denied = await invoke('');
  expect(denied.status).toBe(404);
  expectUncacheable(denied);
  expect(executeEndpoint).not.toHaveBeenCalled();
  expect(executeRows).not.toHaveBeenCalled();
  expect((await invoke('?ownerId=23')).status).toBe(200);
});
