import {NextRequest} from 'next/server';
import {GET as query} from '../../app/api/q/[...query]/route';
import {GET as alias} from '../../app/q/[...query]/route';
import {GET as queries} from '../../app/api/queries/[...query]/route';
import {GET as explain} from '../../app/api/q/explain/[...query]/route';
import {executeRows} from '../data-service/query';

jest.mock('../data-service/query', () => ({executeRows: jest.fn()}));
jest.mock('../suppressed-profiles', () => ({
  ...jest.requireActual('../suppressed-profiles'),
  ...jest.requireActual('@ossinsight/types').accountSuppression([{login: 'former-fixture', id: 82}]),
}));
jest.mock('../data-service/endpoints', () => ({
  hasEndpoint: () => true, __esModule: true,
  default: async () => ({sql: 'SELECT 8 AS total', config: {
    public: true, cacheHours: 1, params: [{name: 'repoIds', type: 'array', itemType: 'integer', default: [80, 81]}],
  }}),
}));

const originalDatabase = process.env.DATABASE_URL;
beforeAll(() => { process.env.DATABASE_URL = 'mysql://fixture:synthetic@catalog.example.invalid/test'; });
afterAll(() => {
  if (originalDatabase === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabase;
});

test('web catalog aliases require all selected repository owners before serving cached metrics or plans', async () => {
  const rows = [
    {id: 80, fullName: 'first/example', ownerId: 84, ownerLogin: 'first'},
    {id: 81, fullName: 'second/example', ownerId: 85, ownerLogin: 'second'},
  ];
  const metrics = jest.fn(() => [{total: 8}]);
  const read = jest.mocked(executeRows);
  read.mockImplementation(async (sql, ids) => {
    if (!sql.includes('FROM github_repos')) return {statement: sql, types: {}, rows: metrics()};
    expect(ids).toEqual([80, 81]);
    return {statement: sql, types: {}, rows};
  });
  const request = () => new NextRequest('https://example.test/api/q/repo-fixture');
  const context = {params: Promise.resolve({query: ['repo-fixture']})};
  const first = await query(request(), context);
  expect(first.status).toBe(200);
  expect((await first.json()).data).toEqual([{total: 8}]);
  rows[1] = {id: 81, fullName: 'renamed/example', ownerId: 82, ownerLogin: 'renamed'};
  for (const handler of [query, alias, queries, explain]) {
    expect((await handler(request(), context)).status).toBe(404);
  }
  rows.pop();
  expect((await query(request(), context)).status).toBe(404);
  read.mockRejectedValueOnce(new Error('private fixture'));
  expect((await query(request(), context)).status).toBe(503);
  expect(metrics).toHaveBeenCalledTimes(1);
});
