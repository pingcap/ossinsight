import {NextRequest} from 'next/server';
import {GET as query} from '../../app/api/q/[...query]/route';
import {GET as alias} from '../../app/q/[...query]/route';
import {GET as queries} from '../../app/api/queries/[...query]/route';
import {executeRows} from '../data-service/query';
import executeEndpoint from '../data-service/executor/server';
import {readRecent, remember, resultKey} from '../data-service/executor/result-cache';
import type {EndpointConfig} from '../data-service/config';

const name = 'live-time-base-information-hourly';
const prefetch: EndpointConfig = {params: [], onlyFromCache: true, cacheHours: -1};
const prefetchSQL = 'SELECT count(*) AS developers FROM github_events';
jest.mock('../data-service/query', () => ({executeRows: jest.fn()}));
jest.mock('../data-service/endpoints', () => ({
  hasEndpoint: () => true, default: async () => ({config: prefetch, sql: prefetchSQL}), __esModule: true,
}));
jest.mock('../data-quality', () => ({...jest.requireActual('../data-quality'), getQueryDataQuality: () => 'ok'}));

const read = jest.mocked(executeRows);
const prior = process.env.DATABASE_URL;
beforeEach(() => {
  process.env.DATABASE_URL = 'mysql://fixture:fixture@cache.example.test/catalog';
  read.mockReset();
});
afterEach(() => {
  if (prior === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prior;
  jest.restoreAllMocks();
});

test('public aliases read only the prefetch table on a cold feed', async () => {
  read.mockResolvedValue({rows: [], statement: '', types: {}});
  for (const handler of [query, alias, queries]) {
    const response = await handler(new NextRequest('https://example.test/api/q/' + name), {params: Promise.resolve({query: name})});
    expect(response.status).toBe(503);
  }
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls.every(([sql]) => sql.includes('FROM cached_table_cache') && !sql.includes('github_events'))).toBe(true);
});

test('positive TTL caches normalized parameters and isolates templates, users and collection visibility', async () => {
  const config: EndpointConfig = {cacheHours: 0.00027, params: [{name: 'n', type: 'integer', default: 1, replaces: ':n'}]};
  let value = 0;
  read.mockImplementation(async sql => ({statement: sql, types: {total: 'INT'}, rows: [{total: ++value}]}));
  const first = await executeEndpoint('ordinary', config, 'SELECT :n AS total', {n: '1', unused: 'first'}, 'region-a');
  first.data[0].total = 19;
  const hit = await executeEndpoint('ordinary', config, 'SELECT :n AS total', {n: 1, unused: 'other'}, 'region-b');
  expect(hit).toMatchObject({data: [{total: 1}], geo: 'region-b', params: {n: 1}});
  expect(read).toHaveBeenCalledTimes(1);
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now + 1000);
  expect((await executeEndpoint('ordinary', config, 'SELECT :n AS total', {})).data[0].total).toBe(2);
  await executeEndpoint('ordinary', config, 'SELECT :n + 1 AS total', {});
  process.env.DATABASE_URL = 'mysql://different:fixture@cache.example.test/catalog';
  await executeEndpoint('ordinary', config, 'SELECT :n + 1 AS total', {});
  for (let i = 0; i < 2; i++) await executeEndpoint('collections', config, 'SELECT COUNT(*) FROM collections', {});
  for (let i = 0; i < 2; i++) await executeEndpoint('fresh', {...config, cacheHours: 0}, 'SELECT :n AS total', {});
  expect(read).toHaveBeenCalledTimes(8);
});

test('only published cache fields are returned and the current request supplies params and region', async () => {
  const known = {fields: [{name: 'developers', columnType: 8}], data: [{developers: '42', extra: 'private'}],
    requestedAt: '2026-01-01T12:00:00Z', finishedAt: '2026-01-01T12:00:01Z', spent: 1, sql: prefetchSQL,
    params: {unexpected: true}, geo: 'previous'};
  read.mockResolvedValue({statement: '', types: {}, rows: [{cache_value: known}]});
  const result = await executeEndpoint(name, prefetch, prefetchSQL, {unknown: 'input'}, 'current');
  expect(result).toMatchObject({types: {developers: 'BIGINT'}, params: {}, geo: 'current', data: [{developers: 42}]});
  expect(result.data[0]).not.toHaveProperty('extra');
  expect(result.params).not.toHaveProperty('unexpected');
  expect(read.mock.calls[0][1]).toEqual([await resultKey(name, prefetch, prefetchSQL, {})]);
  read.mockResolvedValue({statement: '', types: {}, rows: [{cache_value: {...known, data: [[]]}}]});
  await expect(executeEndpoint(name, prefetch, prefetchSQL, {})).rejects.toMatchObject({statusCode: 503});
});


test('interactive entries are bounded in both count and serialized size', () => {
  const record = {sql: 'SELECT 1', data: [{value: 1}], types: {value: 'INT'}, spent: 0,
    requestedAt: '2026-01-01T12:00:00Z', finishedAt: '2026-01-01T12:00:00Z'};
  for (let i = 0; i <= 128; i++) remember('fixture-' + i, record, 1);
  expect(readRecent('fixture-0')).toBeUndefined();
  expect(readRecent('fixture-128')).toEqual(record);
  remember('large-fixture', {...record, sql: 'x'.repeat(65536)}, 1);
  expect(readRecent('large-fixture')).toBeUndefined();
});
