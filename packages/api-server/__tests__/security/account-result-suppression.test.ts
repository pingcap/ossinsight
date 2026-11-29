import Fastify from 'fastify';
import {accountSuppression} from '@ossinsight/types';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import {proxyGet} from '../../src/utils/endpoint';
import {errorHandler} from '../../src/utils/http/error-handler';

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
  app.decorate('config', {PUBLIC_API_HOURLY_RATE_LIMIT: 100} as any);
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
    expect(request).toHaveBeenCalledTimes(1);
  } finally {await app.close();}
});
