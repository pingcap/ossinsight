/// <reference lib="dom" />
import Fastify from 'fastify';
import queryRoute from '../../src/routes/q';
import {errorHandler} from '../../src/utils/http/error-handler';
import {socketServerRoutes} from '../../src/plugins/socket.io';
import * as webConnection from '../../../../apps/web/lib/data-service/connection';
import * as webDB from '../../../../apps/web/lib/data-service/query';
import {readPrefetched, resultKey} from '../../../../apps/web/lib/data-service/executor/result-cache';
import {setTimeout as delay} from 'node:timers/promises';
import {createPool, Pool} from 'mysql2/promise';
import pino from 'pino';
import CacheBuilder from '../../src/core/cache/CacheBuilder';
import {NeedPreFetchError} from '../../src/core/cache/Cache';
import {QueryRunner} from '../../src/core/runner/query/QueryRunner';
import {TiDBQueryExecutor} from '../../src/core/executor/query-executor/TiDBQueryExecutor';
import {bootstrapTestDatabase, getTestDatabase, releaseTestDatabase} from '../helpers/db';

const log = pino({level: 'silent'});
let pool: Pool;
beforeAll(async () => {
  await bootstrapTestDatabase();
  pool = createPool({uri: getTestDatabase().url(), connectionLimit: 1});
});
afterAll(async () => {await pool?.end(); await releaseTestDatabase();});

function runner(caller: 'request' | 'prefetch', onlyFromCache = false, enabled = true) {
  const config = {public: true, cacheHours: 1, onlyFromCache,
    params: [{name: 'id', type: 'integer', default: 1, replaces: '${id}'}]};
  const sql = 'SELECT @@SESSION.max_execution_time AS budget, ${id} AS id';
  const loader = {load: async () => [config, sql]};
  return new QueryRunner(log, new CacheBuilder(log, enabled, pool), loader as any, new TiDBQueryExecutor(pool, null, log), pool, caller);
}

test('normal requests reuse bounded results without inserting parameter variants into TiDB', async () => {
  const api = runner('request');
  await pool.query('SET SESSION max_execution_time = 0');
  for (const id of [1, 2, 3]) {
    const result = await api.query<any[]>('budget-fixture', {id});
    expect(result.data).toEqual([{budget: 30000, id}]);
  }
  expect((await api.query('budget-fixture', {id: 1})).refresh).toBeUndefined();
  const [settings]: any = await pool.query('SELECT @@SESSION.max_execution_time AS previous');
  expect(Number(settings[0].previous)).toBe(0);
  const [counts]: any = await pool.query('SELECT COUNT(*) AS n FROM cached_table_cache');
  expect(Number(counts[0].n)).toBe(0);
});

test('a stricter pooled session survives query execution and request options cannot raise its limit', async () => {
  await pool.query('SET SESSION max_execution_time = 4500');
  try {
    const api = runner('request');
    expect((await api.query<any[]>('budget-fixture', {id: 4}, {queryOptions: {timeout: 120000}})).data[0].budget).toBe(4500);
    expect((await api.query<any[]>('budget-fixture', {id: 5}, {queryOptions: {timeout: 1200}})).data[0].budget).toBe(1200);
    const [settings]: any = await pool.query('SELECT @@SESSION.max_execution_time AS previous');
    expect(Number(settings[0].previous)).toBe(4500);
  } finally {await pool.query('SET SESSION max_execution_time = 0');}
});

test('managed prefetch persists shared rows that a fresh request process can read', async () => {
  const prefetch = runner('prefetch', true);
  const api = runner('request', true);
  await expect(api.query('budget-fixture', {id: 8})).rejects.toBeInstanceOf(NeedPreFetchError);
  await expect(runner('request', true, false).query('budget-fixture', {id: 8})).rejects.toBeInstanceOf(NeedPreFetchError);
  const result = await prefetch.query<any[]>('budget-fixture', {id: 8}, {refreshCache: true, ignoreOnlyFromCache: true, queryOptions: {timeout: 60000}});
  expect(result.data[0]).toEqual({id: 8, budget: 60000});
  // Cache publication is asynchronous in the existing prefetch runner.
  for (let i = 0; i < 50; i++) {
    const [rows]: any = await pool.query('SELECT COUNT(*) AS n FROM cached_table_cache');
    if (Number(rows[0].n) > 0) break;
    await delay(25);
  }
  expect((await api.query<any[]>('budget-fixture', {id: 8})).data).toEqual(result.data);
  // Read the prefetch worker's actual v3 key and stored JSON through the web adapter.
  const originalDB = process.env.OSSINSIGHT_DATABASE;
  process.env.OSSINSIGHT_DATABASE = getTestDatabase().database;
  const lookup = jest.spyOn(webDB, 'executeRows').mockImplementation(async (sql, args) => {
    if (!Array.isArray(args)) throw new Error('Expected positional cache key.');
    const [rows]: any = await pool.query(sql, args);
    return {rows, types: {}, statement: sql};
  });
  try {
    const config = {public: true, cacheHours: 1, onlyFromCache: true,
      params: [{name: 'id', type: 'integer' as const, default: 1, replaces: '${id}'}]};
    const template = 'SELECT @@SESSION.max_execution_time AS budget, ${id} AS id';
    const key = await resultKey('budget-fixture', config, template, {id: 8});
    expect((await readPrefetched(key, config)).data).toEqual(result.data);
    const cold = await resultKey('budget-fixture', config, template, {id: 9});
    await expect(readPrefetched(cold, config)).rejects.toMatchObject({statusCode: 503});
    expect(lookup.mock.calls.every(([sql]) => sql.includes('FROM cached_table_cache'))).toBe(true);
  } finally {
    lookup.mockRestore();
    if (originalDB === undefined) delete process.env.OSSINSIGHT_DATABASE; else process.env.OSSINSIGHT_DATABASE = originalDB;
  }

  await expect(api.query('budget-fixture', {id: 9})).rejects.toBeInstanceOf(NeedPreFetchError);
});


test('the web query and its readback run with the verified 30-second TiDB session limit', async () => {
  const conn = await pool.getConnection();
  const sdk = webConnection.createTiDBConnection();
  jest.spyOn(sdk, 'execute').mockImplementation(async statement => {
    const [rows] = await conn.query(statement);
    return {rows: Array.isArray(rows) ? rows as Record<string, any>[] : [], statement, types: {budget: 'INT'},
      rowCount: null, rowsAffected: null, lastInsertId: null};
  });
  const factory = jest.spyOn(webConnection, 'createTiDBConnection').mockReturnValue(sdk);
  try {
    await conn.query('SET SESSION max_execution_time = 0');
    const result = await webDB.executeRows('SELECT @@SESSION.max_execution_time AS budget');
    expect(Number(result.rows[0].budget)).toBe(30000);
    expect(factory).toHaveBeenCalledTimes(1);
  } finally {
    factory.mockRestore();
    await conn.query('SET SESSION max_execution_time = 0');
    conn.release();
  }
});

test('named query HTTP and socket requests check current repository ownership before returning cached metrics', async () => {
  const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'former-login:92002';
  const app = Fastify();
  try {
    const id = 92001;
    await pool.execute('INSERT INTO github_repos(repo_id,repo_name,owner_id,owner_login,owner_is_org) VALUES(?,?,?,?,0)',
      [id, 'fixture/project', 92003, 'fixture']);
    const config = {public: true, cacheHours: 1, params: [{name: 'repoId', type: 'integer', default: id}]};
    const runner = new QueryRunner(log, new CacheBuilder(log, true, pool), {load: async () => [config, 'SELECT 12 AS total']} as any,
      new TiDBQueryExecutor(pool, null, log), pool);
    app.setErrorHandler(errorHandler);
    app.decorate('queryRunner', runner);
    app.decorate('statsService', {addQueryStatsRecord: async () => {}} as any);
    await app.register(queryRoute, {prefix: '/q'});
    const url = '/q/fixture-repo-metrics?repoId=' + id;
    const first = await app.inject(url);
    expect(first.statusCode).toBe(200);
    expect(first.json().data).toEqual([{total: 12}]);
    await pool.execute('UPDATE github_repos SET owner_id = ?, owner_login = ?, repo_name = ? WHERE repo_id = ?',
      [92002, 'renamed-fixture', 'renamed-fixture/project', id]);
    expect((await app.inject(url)).statusCode).toBe(404);
    await expect(runner.explain('fixture-repo-metrics', {})).rejects.toMatchObject({statusCode: 404});
    const missing = await app.inject('/q/fixture-repo-metrics?repoId=92004');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual((await app.inject(url)).json());
    const socket = {on: jest.fn(), emit: jest.fn()};
    socketServerRoutes(app.log, socket as any, runner, async () => {});
    const consume = socket.on.mock.calls[0][1];
    await consume({query: 'fixture-repo-metrics', params: {repoId: id}});
    expect(socket.emit.mock.calls[0][1]).toMatchObject({error: true, payload: {statusCode: 404}});
    const failing = jest.spyOn(pool, 'execute').mockRejectedValueOnce(new Error('private database details'));
    try {
      const response = await app.inject(url);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private database details');
    } finally { failing.mockRestore(); }
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
  }
});
