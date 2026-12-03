import Fastify from 'fastify';
import path from 'path';
import pino from 'pino';
import {DateTime} from 'luxon';
import {GithubService, UserType, RECOMMEND_REPO_LIST_1_KEYWORD} from '../../src/plugins/services/github-service';
import reposRoute from '../../src/routes/gh/repos/search';
import usersRoute from '../../src/routes/gh/users/search';
import organizationsRoute from '../../src/routes/gh/organizations/search';
import OctokitExecutor from '../../src/core/executor/octokit-executor/OctokitExecutor';
import {eraseToken} from '../../src/utils/octokit';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import repositoryRoute from '../../src/routes/gh/repos/_owner/_repo';
import {errorHandler} from '../../src/utils/http/error-handler';
import {APIError} from '../../src/utils/error';

const log = pino({level: 'silent'});
const suffix = 'fixture-secret-suffix';
const envelope = (data: any) => ({data, requestedAt: DateTime.now(), finishedAt: DateTime.now(), with: suffix});
const publicRepo = {id: 1, private: false, visibility: 'public', full_name: 'owner/public', default_branch: 'main',
  owner: {id: 2, login: 'owner', email: 'private@example.invalid'}, permissions: {admin: true}, temp_clone_token: suffix};

function harness(nodes: any[] = [], repository: any = publicRepo) {
  const entries = new Map<string, any>();
  const builder = {build: jest.fn((_provider, key) => ({load: async (loader: () => Promise<any>) => {
    if (!entries.has(key)) entries.set(key, await loader());
    return entries.get(key);
  }}))};
  const executor = {
    graphql: jest.fn(async (_label, _gql, _variables, getter) => envelope(getter({search: {nodes}}))),
    request: jest.fn(async () => envelope(repository)),
  };
  const admitSearch = jest.fn(async (_identity: string) => {});
  const absent = new Map<string, string>();
  const missCache = {get: jest.fn(async (key: string) => absent.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => { absent.set(key, value); return 'OK'; })};
  const db = {query: jest.fn(async () => [[]])};
  const service = new GithubService(log, executor as any, builder as any, path.resolve(__dirname, '../../../../configs'), admitSearch, missCache as any, db as any);
  return {service, executor, builder, entries, admitSearch, missCache, db};
}

describe.each([['repos', reposRoute], ['users', usersRoute], ['organizations', organizationsRoute]])('%s search route', (_label, route) => {
  test.each(['is:private', 'org:secret is:internal', 'x OR is:private', 'x" OR "y', 'x\\y', '*', '-is:public', 'x\nin:email', '', 'x'.repeat(101)])('rejects search-language input %s before cache or GitHub access', async keyword => {
    const {service, executor, builder} = harness();
    const app = Fastify();
    app.decorate('githubService', service);
    await app.register(route);
    try {
      expect((await app.inject('/?keyword=' + encodeURIComponent(keyword))).statusCode).toBe(400);
      expect(executor.graphql).not.toHaveBeenCalled();
      expect(builder.build).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

test('repository search is scoped to public names and rejects non-public results before storing them', async () => {
  const {service, executor, entries} = harness([
    {id: 1, fullName: 'owner/public', visibility: 'PUBLIC', defaultBranchRef: {name: 'main'}, token: suffix},
    {id: 2, fullName: 'owner/private', visibility: 'PRIVATE'},
    {id: 3, fullName: 'owner/internal', visibility: 'INTERNAL'},
    {id: 4, fullName: 'owner/unknown'}, null,
  ]);
  const result = await service.searchRepos('  owner/public  ');
  expect(executor.graphql.mock.calls[0][2]).toEqual({q: '"owner/public" in:name is:public'});
  expect(result.data).toEqual([{id: 1, fullName: 'owner/public', visibility: 'PUBLIC', defaultBranchRef: {name: 'main'}}]);
  expect(JSON.stringify([...entries.values()])).not.toMatch(/private|internal|unknown|fixture-secret/);
  expect([...entries.keys()][0]).toMatch(/^gh:public:v2:/);
  const cached = [...entries.values()][0];
  cached.with = suffix;
  expect(await service.searchRepos('owner/public')).not.toHaveProperty('with');
  expect(executor.graphql).toHaveBeenCalledTimes(1);
});

test.each([UserType.USER, UserType.ORG])('user search fixes its type and searches public names only: %s', async type => {
  const {service, executor} = harness([{id: 7, login: 'reader', email: 'private@example.invalid', token: suffix}]);
  expect((await service.searchUsers('Reader Name', type)).data).toEqual([{id: 7, login: 'reader'}]);
  expect(executor.graphql.mock.calls[0][2]).toEqual({q: `"Reader Name" in:login,name type:${type}`});
});

test.each([
  {...publicRepo, private: true, visibility: 'private'},
  {...publicRepo, visibility: 'internal'},
  {...publicRepo, visibility: undefined},
])('repository metadata cannot expose non-public repositories through ID or name lookup', async repository => {
  const {service, entries} = harness([], repository);
  await expect(service.getRepoByID(1)).rejects.toMatchObject({statusCode: 404});
  await expect(service.getRepoByName('owner', 'private')).rejects.toMatchObject({statusCode: 404});
  expect(entries.size).toBe(0);
});

test('public metadata preserves display fields but drops viewer permissions, private profile fields and credential metadata', async () => {
  const {service, executor} = harness();
  const result = await service.getRepoByID(1);
  expect(result.data).toMatchObject({id: 1, full_name: 'owner/public', default_branch: 'main', owner: {login: 'owner'}});
  expect(JSON.stringify(result)).not.toMatch(/permissions|temp_clone_token|fixture-secret|private@example/);
  executor.request.mockResolvedValueOnce(envelope({id: 2, login: 'owner', public_repos: 10, total_private_repos: 99, email: 'private@example.invalid', plan: {name: 'secret'}}));
  expect((await service.getUserByID(2)).data).toEqual({id: 2, login: 'owner', public_repos: 10});
});

test('private and nonexistent repositories have indistinguishable HTTP responses', async () => {
  const responses = [];
  for (const failure of [null, {status: 404}, {response: {status: 404}}]) {
    const {builder, entries, missCache, db} = harness();
    const executor = new OctokitExecutor(log, [suffix]);
    const client = {log, rest: {repos: {get: async () => {
      if (failure) throw Object.assign(new Error('private upstream details'), failure);
      return {data: {...publicRepo, private: true, visibility: 'private'}};
    }}}};
    (executor as any).octokitPool = {acquire: async () => client, release: jest.fn()};
    const app = Fastify();
    app.setErrorHandler(errorHandler);
    app.decorate('githubService', new GithubService(log, executor, builder as any, path.resolve(__dirname, '../../../../configs'), async () => {}, missCache as any, db as any));
    await app.register(repositoryRoute, {prefix: '/:owner/:repo'});
    try {
      const response = await app.inject('/owner/hidden/');
      responses.push({status: response.statusCode, body: response.json()});
      expect(entries.size).toBe(0);
    } finally { await app.close(); }
  }
  expect(responses).toEqual(Array(3).fill({status: 404, body: {message: 'GitHub resource not found.'}}));
});

test('curated repository recommendations continue to work without GitHub requests', async () => {
  const {service, executor, admitSearch} = harness();
  expect((await service.searchRepos(RECOMMEND_REPO_LIST_1_KEYWORD)).data.length).toBeGreaterThan(0);
  expect(executor.graphql).not.toHaveBeenCalled();
  expect(admitSearch).not.toHaveBeenCalled();
});

test.each([reposRoute, usersRoute, organizationsRoute])('search misses use the request cache and require an upstream reservation', async route => {
  const {service, admitSearch, builder, executor} = harness();
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  app.decorate('githubService', service);
  await app.register(route);
  try {
    const remoteAddress = '192.0.2.10';
    const query = (term: string) => app.inject({url: '/?keyword=' + term, remoteAddress});
    expect((await query('example')).statusCode).toBe(200);
    expect((await query('example')).statusCode).toBe(200);
    expect(admitSearch.mock.calls).toEqual([[remoteAddress]]);
    expect(builder.build).toHaveBeenCalledWith('NORMAL_TABLE', expect.any(String), expect.any(Number), false, false, 'request');
    admitSearch.mockRejectedValueOnce(new APIError(429, 'Public query quota exceeded.', undefined, {retryAfter: 45}));
    const denied = await query('different');
    expect(denied.statusCode).toBe(429);
    expect(denied.headers['retry-after']).toBe('45');
    admitSearch.mockRejectedValueOnce(new APIError(503, 'Request quota unavailable.'));
    expect((await query('different')).statusCode).toBe(503);
    expect(executor.graphql).toHaveBeenCalledTimes(1);
  } finally { await app.close(); }
});

test('REST and GraphQL executor results and client labels contain no token fragments', async () => {
  const executor = new OctokitExecutor(log, [suffix]);
  const client = {log, graphql: jest.fn().mockResolvedValue({ok: true})};
  (executor as any).octokitPool = {acquire: async () => client, release: jest.fn()};
  const rest = await executor.request('security-test', async () => ({data: {ok: true}}));
  const graphql = await executor.graphql('security-test', 'query {}', {});
  expect(rest).not.toHaveProperty('with');
  expect(graphql).not.toHaveProperty('with');
  expect(eraseToken(suffix)).toBe('authenticated');
  expect(eraseToken(undefined)).toBe('anonymous');
  expect(JSON.stringify([rest, graphql, eraseToken(suffix)])).not.toContain(suffix.slice(-8));
});

test('anonymous GitHub metadata and search responses disable browser and CDN caching', async () => {
  const app = Fastify();
  registerRequestAudit(app);
  app.get('/gh/repos/search', async () => ({data: []}));
  try {
    const response = await app.inject('/gh/repos/search');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['cdn-cache-control']).toBe('no-store');
  } finally { await app.close(); }
});

test('account removal is checked for cached owners, live profiles, search and recommendations', async () => {
  const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'removed:77';
  try {
    const nodes = [
      {id: 77, login: 'renamed', visibility: 'PUBLIC', fullName: 'removed/example'},
      {id: 78, login: 'visible', visibility: 'PUBLIC', fullName: 'visible/example'},
    ];
    const {service, entries, executor, db} = harness(nodes.map(node => ({...node, owner: {id: node.id, login: node.login}})), {login: 'renamed', id: 77});
    db.query.mockResolvedValue([nodes.map(node => ({...node, ownerId: node.id, ownerLogin: node.login}))] as any);
    const cached = {...publicRepo, owner: {login: 'renamed', id: 77}};
    entries.set('gh:public:v2:gh:get_repo_by_id:5', envelope(cached));
    await expect(service.getRepoByID(5)).rejects.toMatchObject({statusCode: 404});
    expect(executor.request).not.toHaveBeenCalled();
    await expect(service.getUserByID(77)).rejects.toMatchObject({statusCode: 404});
    expect((await service.searchRepos('sample')).data.map((row: any) => row.fullName)).toEqual(['visible/example']);
    expect((await service.searchUsers('sample', UserType.USER)).data).toEqual([{id: 78, login: 'visible'}]);
    Object.assign(service, {DEFAULT_RECOMMEND_REPO_LIST_1: nodes, DEFAULT_RECOMMEND_USER_LIST: nodes});
    expect((await service.searchRepos(RECOMMEND_REPO_LIST_1_KEYWORD)).data).toHaveLength(1);
    expect((await service.searchUsers('recommend-user-list-keyword', UserType.USER)).data).toHaveLength(1);
  } finally {
    if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
  }
});

test('entity services accept bounded GitHub identifiers before opening a cache', async () => {
  const {service, executor, entries} = harness();
  for (const invalid of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(service.getRepoByID(invalid)).rejects.toMatchObject({statusCode: 400});
    await expect(service.getUserByID(invalid)).rejects.toMatchObject({statusCode: 400});
    await expect(service.getOrganizationByID(invalid)).rejects.toMatchObject({statusCode: 400});
  }
  await expect(service.getRepoByName('bad owner', 'example')).rejects.toMatchObject({statusCode: 400});
  await expect(service.getRepoByName('example', 'r'.repeat(101))).rejects.toMatchObject({statusCode: 400});
  await expect(service.getUserByUsername('not a login')).rejects.toMatchObject({statusCode: 400});
  expect(entries.size).toBe(0);
  expect(executor.request).not.toHaveBeenCalled();

  await service.getRepoByName('Example', 'Demo_project');
  await service.getRepoByName('example', 'demo_PROJECT');
  expect(executor.request).toHaveBeenCalledTimes(1);
  expect([...entries.keys()][0]).toContain(':path:example/demo_project');
  await service.getUserByUsername('example[bot]');
  expect(executor.request).toHaveBeenCalledTimes(2);
});

test('both repository aliases and subscription routes apply the same coordinate rules', async () => {
  const app = Fastify();
  const access = jest.fn(async () => ({}));
  app.decorate('githubService', {getRepoByName: access} as any);
  app.decorate('repoService', {subscribeRepo: access, unsubscribeRepo: access} as any);
  app.decorate('authenticate', async () => {});
  app.decorate('userService', {getUserIdOrCreate: async () => 1} as any);
  await app.register(repositoryRoute, {prefix: '/gh/repos/:owner/:repo'});
  await app.register((await import('../../src/routes/gh/repo/_owner/_repo')).default, {prefix: '/gh/repo/:owner/:repo'});
  await app.register((await import('../../src/routes/repos/_owner/_repo/subscribe')).default, {prefix: '/repos/:owner/:repo/subscribe'});
  await app.register((await import('../../src/routes/repos/_owner/_repo/unsubscribe')).default, {prefix: '/repos/:owner/:repo/unsubscribe'});
  try {
    for (const prefix of ['repo','repos']) {
      expect((await app.inject({url: '/gh/' + prefix + '/a_bad_owner/demo/'})).statusCode).toBe(400);
      expect((await app.inject({url: '/gh/' + prefix + '/owner/demo/'})).statusCode).toBe(200);
    }
    for (const action of ['subscribe','unsubscribe']) {
      expect((await app.inject({method:'PUT', url: '/repos/a_bad_owner/demo/' + action + '/'})).statusCode).toBe(400);
      expect((await app.inject({method:'PUT', url: '/repos/owner/demo/' + action + '/'})).statusCode).toBe(200);
    }
    expect(access).toHaveBeenCalledTimes(4);
  } finally {
    await app.close();
  }
});

test('every entity lookup reserves a miss for its caller and positive cache hits use no further quota', async () => {
  const {service, admitSearch, executor, missCache} = harness();
  const caller = '192.0.2.80';
  await service.getRepoByID(1, caller);
  await service.getRepoByName('owner', 'public', caller);
  await service.getUserByID(2, caller);
  await service.getUserByUsername('owner', caller);
  await service.getOrganizationByID(2, caller);
  await service.getRepoByName('Owner', 'PUBLIC', '192.0.2.81');
  expect(admitSearch.mock.calls).toEqual(Array(5).fill([caller]));
  expect(executor.request).toHaveBeenCalledTimes(5);
  expect(missCache.set).not.toHaveBeenCalled();
});

test('only unavailable entities are cached briefly with an opaque key and generic response', async () => {
  const {service, executor, admitSearch, missCache} = harness();
  executor.request.mockRejectedValueOnce(new APIError(404, 'GitHub resource not found.'));
  await expect(service.getRepoByName('Example', 'missing')).rejects.toMatchObject({statusCode: 404});
  await expect(service.getRepoByName('example', 'Missing')).rejects.toMatchObject({statusCode: 404});
  expect(missCache.set).toHaveBeenCalledWith(expect.stringMatching(/:github-missing:[0-9a-f]{64}$/), '1', 'EX', 60);
  expect(executor.request).toHaveBeenCalledTimes(1);
  expect(admitSearch).toHaveBeenCalledTimes(1);

  executor.request.mockRejectedValueOnce(new APIError(503, 'GitHub temporarily unavailable.'));
  await expect(service.getRepoByID(12)).rejects.toMatchObject({statusCode: 503});
  await expect(service.getRepoByID(12)).resolves.toHaveProperty('data');
  expect(missCache.set).toHaveBeenCalledTimes(1);
});

test('unavailable cache and exhausted allowances stop new upstream requests', async () => {
  const {service, executor, admitSearch, missCache} = harness();
  missCache.get.mockRejectedValueOnce(new Error('cache offline'));
  await expect(service.getRepoByID(1)).rejects.toMatchObject({statusCode: 503});
  expect(admitSearch).not.toHaveBeenCalled();
  admitSearch.mockRejectedValueOnce(new APIError(429, 'Public query quota exceeded.'));
  await expect(service.getUserByUsername('example')).rejects.toMatchObject({statusCode: 429});
  expect(executor.request).not.toHaveBeenCalled();
  expect(missCache.set).not.toHaveBeenCalled();
});

test('repository search rechecks numeric owners on cache hits and omits owner evidence from its response', async () => {
  const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'previous-login:77';
  try {
    const visible = {id: 3, fullName: 'example/public', visibility: 'PUBLIC', owner: {id: 3, login: 'example'}};
    const renamed = {id: 4, fullName: 'renamed/public', visibility: 'PUBLIC', owner: {id: 77, login: 'renamed'}};
    const missing = {id: 5, fullName: 'unknown/public', visibility: 'PUBLIC'};
    const {service, entries, executor} = harness([renamed, missing, visible]);
    const expected = [{id: 3, fullName: visible.fullName, visibility: 'PUBLIC', defaultBranchRef: null}];
    expect((await service.searchRepos('sample')).data).toEqual(expected);
    expect(executor.graphql.mock.calls[0][1]).toMatch(/owner\s*\{\s*login\s*\.\.\. on User \{ id: databaseId \}\s*\.\.\. on Organization \{ id: databaseId \}/);
    const stored = [...entries.values()][0];
    expect(stored.data[0].owner).toEqual(visible.owner);
    stored.data.push(renamed, missing);
    expect((await service.searchRepos('sample')).data).toEqual(expected);
    expect(executor.graphql).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
  }
});
