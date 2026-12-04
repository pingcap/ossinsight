import Fastify from 'fastify';
import {accountSuppression} from '@ossinsight/types';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import {proxyGet} from '../../src/utils/endpoint';
import {errorHandler} from '../../src/utils/http/error-handler';

import {CollectionService} from '../../src/plugins/services/collection-service';
import {RepoService} from '../../src/plugins/services/repo-service';
import collection from '../../src/routes/collections/_id';
import osdb from '../../src/routes/qo/repos/groups/osdb';
import subscriptions from '../../src/routes/user/subscriptions';

const policy = accountSuppression([{login: 'removed-fixture', id: 42}]);
const original = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
afterEach(() => {
  if (original === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  else process.env.SUPPRESSED_GITHUB_ACCOUNTS = original;
});

test('filters account identities, keeps unrelated IDs and redacts grouped logins without changing cached rows', () => {
  const group = {repo_id: 42, contributor_logins: 'example,Removed-Fixture,other'};
  const rows = [{username: 'removed-fixture'}, {github_id: 42, github_login: 'new-name'}, {actor_login: 'REMOVED-FIXTURE'}, {owner_id: '42'}, {id: 42, login: 'renamed-fixture'},
    {repo_name: 'removed-fixture/repository'}, {fullName: 'Removed-Fixture/project'}, {id: 42, name: 'public collection'}, group];
  expect(policy.visibleRows(rows)).toEqual([{id: 42, name: 'public collection'}, {repo_id: 42, contributor_logins: 'example,other'}]);
  expect(group.contributor_logins).toBe('example,Removed-Fixture,other');
  const positioned = [[3, 'removed-fixture,visible'], [42, 'visible']];
  expect(policy.visibleRows(positioned, ['actor_id','participant_logins'])).toEqual([[3,'visible']]);
  expect(policy.visibleRows([{actor_logins: ['removed-fixture', 'visible']}])).toEqual([{actor_logins: ['visible']}]);
  expect(positioned[0][1]).toBe('removed-fixture,visible');
  expect(policy.visibleRows(positioned)).toEqual([]);
  expect(policy.visibleRows(positioned, ['repo_id'])).toEqual([]);
  expect(policy.visibleRows([{repo_id: 42, total: 42}])).toEqual([{repo_id: 42, total: 42}]);
});

test('v1 filters upstream rows and counts while suppression applies before a targeted request', async () => {
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'removed-fixture:42';
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  registerRequestAudit(app);
  app.decorate('config', {PUBLIC_API_HOURLY_RATE_LIMIT: 100, PUBLIC_DATA_SERVICE_REQUESTS_PER_MINUTE: 1000, PUBLIC_DATA_SERVICE_CLIENT_REQUESTS_PER_MINUTE: 60} as any);
  app.decorate('redis', {eval: jest.fn(async () => [1, 60000])} as any);
  const repository = jest.fn(async (_sql: string, [name]: string[]) => {
    const row = name === 'example/project' ? {repoId: 1, repoName: name, owner_id: 41, owner_login: 'example'}
      : name === 'renamed/project' ? {repoId: 2, repoName: name, owner_id: 42, owner_login: 'renamed'} : undefined;
    return [row ? [row] : []];
  });
  app.decorate('repoService', new RepoService({query: repository} as any));
  const request = jest.fn(async () => ({status: 200, headers: {etag: 'old-fixture', 'vercel-cdn-cache-control': 'max-age=60'}, data: {type: 'sql_endpoint',data: {
    rows: [{id: 42, login: 'renamed-fixture'}, {id: 23, login: 'visible'}], columns: [{col:'id'},{col:'login'}], result: {row_count: 2},
  }}}));
  app.decorate('tidbDataService', {request} as any);
  await app.register(async scope => {proxyGet(scope, {}, {});}, {prefix: '/v1/repos/:owner/:repo/issue_creators'});
  try {
    const publicResult = await app.inject('/v1/repos/example/project/issue_creators');
    expect(publicResult.statusCode).toBe(200);
    expect(publicResult.json().data).toMatchObject({rows: [{id: 23, login: 'visible'}], result: {row_count: 1}});
    expect(publicResult.headers['vercel-cdn-cache-control']).toBe('no-store');
    expect(publicResult.headers.etag).toBeUndefined();
    expect((await app.inject('/v1/repos/removed-fixture/project/issue_creators')).statusCode).toBe(404);
    const hidden = await app.inject('/v1/repos/renamed/project/issue_creators');
    const absent = await app.inject('/v1/repos/absent/project/issue_creators');
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json().message).toBe(absent.json().message);
    repository.mockRejectedValueOnce(new Error('private connection details'));
    expect((await app.inject('/v1/repos/example/project/issue_creators')).statusCode).toBe(503);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {await app.close();}
});

test.each([true, false])('collection, grouped and subscribed repo responses apply the configured removal list (%s)', async enabled => {
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = enabled ? 'removed-fixture:42' : '';
  const repos = [
    {id: 1, name: 'Removed-Fixture/old', owner_id: null, owner_login: null},
    {id: 2, name: 'renamed/project', owner_id: 42, owner_login: 'renamed'},
    {id: 3, name: 'previous/project', owner_id: 23, owner_login: 'REMOVED-FIXTURE'},
    {id: 42, name: 'visible/project', owner_id: 7, owner_login: 'visible'},
  ];
  const expected = (enabled ? repos.slice(-1) : repos).map(repo => repo.name);
  const fields = ['repo_id', 'repo_name', 'owner_id', 'owner_login'].map(name => ({name}));
  const execute = jest.fn(async (key: string) => {
    if (key === 'collection:visibility') return [[{id: 1}], []];
    if (key === 'collection:public-items') return [repos.map(({id, name, ...owner}) => ({repo_id: id, repo_name: name, ...owner})), fields];
    return [repos.map(({id, ...rest}) => ({id: String(id), group_name: id === 42 ? 'visible' : 'other', ...rest})), []];
  });
  const query = jest.fn(async () => [repos.map(({id, name, ...owner}) => ({
    userId: 42, repoId: id, repoName: name, subscribed: 1, subscribedAt: '2030-01-01', ...owner,
  }))]);
  const app = Fastify();
  registerRequestAudit(app);
  app.decorate('collectionService', new CollectionService({execute} as any));
  app.decorate('repoService', new RepoService({query} as any));
  app.decorate('authenticate', async () => {});
  app.decorate('userService', {getUserIdOrCreate: async () => 42} as any);
  try {
    await app.register(collection, {prefix: '/collections/:id'});
    await app.register(osdb, {prefix: '/qo/repos/groups/osdb'});
    await app.register(subscriptions, {prefix: '/user/subscriptions'});
    const [items, groups, mine] = await Promise.all(['/collections/1', '/qo/repos/groups/osdb', '/user/subscriptions'].map(url => app.inject(url)));
    for (const response of [items, groups, mine]) {
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['vercel-cdn-cache-control']).toBe('no-store');
    }
    expect(items.json().data.map((row: any) => row.repo_name)).toEqual(expected);
    expect(items.json().fields.map((field: any) => field.name)).toEqual(['repo_id', 'repo_name']);
    expect(groups.json().flatMap((group: any) => group.repos.map((row: any) => row.name))).toEqual(expected);
    if (enabled) expect(groups.json()).toHaveLength(1);
    expect(mine.json().map((row: any) => row.repoName)).toEqual(expected);
    for (const row of [...items.json().data, ...groups.json().flatMap((group: any) => group.repos), ...mine.json()]) {
      expect(row).not.toHaveProperty('owner_id');
      expect(row).not.toHaveProperty('owner_login');
    }
  } finally { await app.close(); }
});
