import {allowPublicQuota} from '../helpers/allow-public-quota';
import Fastify from 'fastify';
import fp from 'fastify-plugin';
import urlData from '@fastify/url-data';
import mysqlPlugin from '@fastify/mysql';
import {createConnection, createPool, Pool} from 'mysql2/promise';
import pino from 'pino';
import {bootstrapTestDatabase, getTestDatabase, releaseTestDatabase} from '../helpers/db';
import {BatchLoader} from '../../src/core/db/batch-loader';
import recorder from '../../src/plugins/stats/api-request-recorder';
import {literalLikePrefix} from '../../../../apps/web/lib/server/search-keyword';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {hasExplorerPermission} from '../../src/utils/explorer-permissions';
import {PlaygroundService} from '../../src/plugins/services/playground-service';
import {ExplorerService} from '../../src/plugins/services/explorer-service';
import {RefreshBudget} from '../../src/plugins/services/explorer-service/refresh-budget';
import refreshHandler from '../../src/routes/explorer/questions/recommend/batchRefresh';
import {randomUUID} from 'node:crypto';
import Redis from 'ioredis';
import {DateTime} from 'luxon';
import CacheBuilder from '../../src/core/cache/CacheBuilder';
import NormalTableCacheProvider from '../../src/core/cache/provider/NormalTableCacheProvider';
import {GithubService, UserType} from '../../src/plugins/services/github-service';
import {consumeGithubSearchQuota} from '../../src/utils/public-quota';

let pool: Pool;
beforeAll(async () => {await bootstrapTestDatabase();pool = createPool(getTestDatabase().url());});
afterAll(async () => {await pool?.end();await releaseTestDatabase();});
const log = pino({enabled: false});

test('GitHub search shares a miss budget across API replicas and leaves shared cache rows intact', async () => {
  const prefix = randomUUID();
  const redis = new Redis({host: process.env.__REDIS_HOST, port: Number(process.env.__REDIS_PORT), keyPrefix: prefix});
  const executor = {graphql: jest.fn(async () => ({data: [], finishedAt: DateTime.now()}))};
  const makeService = () => new GithubService(log, executor as any, new CacheBuilder(log, true, pool, undefined, prefix),
    resolve(__dirname, '../../../../configs'), identity => consumeGithubSearchQuota(redis, identity, 2, 3));
  const first = makeService(), second = makeService();
  const sharedKey = prefix + ':gh:public:v2:gh:search_repos:existing';
  const sharedWrite = jest.spyOn(NormalTableCacheProvider.prototype, 'set');
  try {
    await pool.query('INSERT INTO cache(cache_key,cache_value,expires) VALUES(?,?,300)', [
      sharedKey, JSON.stringify({finishedAt: DateTime.now().toISO(), data: []}),
    ]);
    await first.searchRepos('existing', '2001:db8:1::1');
    expect(executor.graphql).not.toHaveBeenCalled();
    await first.searchRepos('sample', '2001:db8:1::1');
    await first.searchRepos('sample', '2001:db8:1::1');
    await second.searchUsers('person', UserType.USER, '2001:db8:1::2');
    await expect(first.searchUsers('group', UserType.ORG, '2001:db8:1::3')).rejects.toMatchObject({statusCode: 429});
    const reservations = await Promise.allSettled([
      first.searchRepos('first', '2001:db8:2::1'), second.searchRepos('second', '192.0.2.3'),
    ]);
    expect(reservations.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(reservations.find(result => result.status === 'rejected')).toMatchObject({reason: {statusCode: 429}});
    expect(executor.graphql).toHaveBeenCalledTimes(3);
    expect(sharedWrite).not.toHaveBeenCalled();
    const [rows] = await pool.query('SELECT cache_key FROM cache WHERE cache_key LIKE ?', [prefix + ':%']);
    expect(rows).toEqual([{cache_key: sharedKey}]);
  } finally {
    sharedWrite.mockRestore();
    await redis.quit();
  }
});

test('strict TiDB preserves 99 good audit rows when one oversized origin poisons their batch', async () => {
  const [mode]: any = await pool.query('SELECT @@sql_mode AS mode');
  expect(mode[0].mode).toMatch(/STRICT_/);
  const insert = 'INSERT INTO stats_api_requests(client_ip,client_origin,method,path,query,error,status_code,duration,is_dev) VALUES ?';
  const loader = new BatchLoader(log, pool, insert, {batchSize: 100, flushInterval: -1});
  try {
    for (let index = 0; index < 100; index++) {
      await loader.insert(['192.0.2.1', index === 42 ? 'x'.repeat(300) : 'https://fixture.invalid', index === 99 ? 'OPTIONS' : 'GET',
        `/fixture-${String(index).padStart(3, '0')}`, '{}', false, 200, 1, true]);
    }
    await loader.flush();
    const [rows]: any = await pool.query("SELECT path FROM stats_api_requests WHERE path LIKE '/fixture-%' ORDER BY path");
    expect(rows.map((row: any) => row.path)).toEqual(Array.from({length: 100}, (_, index) => `/fixture-${String(index).padStart(3, '0')}`).filter(path => path !== '/fixture-042'));
  } finally {await loader.destroy();}
});

test('real recorder minimizes stored inputs and preserves one final response in the production-shaped schema', async () => {
  const app = Fastify();
  await app.register(mysqlPlugin, {promise: true, uri: getTestDatabase().url(), connectionLimit: 2});
  await app.register(fp(async () => {}, {name: '@fastify/env'}));
  await app.register(fp(async () => {}, {name: '@ossinsight/tidb'}));
  await allowPublicQuota(app);
  await app.register(urlData);await app.register(recorder);
  app.options('/recorder-preflight', async (_req, reply) => reply.code(204).send());
  app.get('/recorder-operator', {config: {operatorOnly: true}}, async () => ({ok: true}));
  app.get('/recorder-error', async () => {throw new Error('fixture');});
  app.get('/q/:query', async () => ({ok: true}));
  app.get('/healthy', async () => ({healthy: true}));
  app.get('/metrics', async () => 'fixture metrics');
  const requestPath = '/recorder-long-' + 'a'.repeat(500);
  try {
    await app.inject({url: requestPath, headers: {origin: 'https://' + 'a'.repeat(500)}});
    await app.inject('/recorder-error');
    await app.inject({url: '/q/collection-issues-history?collectionId=10001&token=synthetic-secret&sql=private-input&limit=5',
      remoteAddress: '192.0.2.123', headers: {origin: 'https://private-fixture.invalid', authorization: 'Bearer synthetic-secret'}});
    await app.inject('/healthy?token=synthetic-secret');
    await app.inject('/metrics?collectionId=10001');
    expect((await app.inject({url: '/recorder-preflight', method: 'OPTIONS'})).statusCode).toBe(204);
    expect((await app.inject('/recorder-operator')).statusCode).toBe(503);
    await app.apiRequestRecorder.flush();
    const [rows]: any = await pool.query("SELECT client_ip,client_origin,path,query,error,status_code FROM stats_api_requests WHERE path NOT LIKE '/fixture-%' ORDER BY path");
    expect(rows).toHaveLength(3);
    expect(rows.every((row: any) => row.client_ip === '' && row.client_origin === '' && Buffer.byteLength(row.path) <= 255)).toBe(true);
    expect(rows.find((row: any) => row.path === 'unmatched')).toMatchObject({error: 1, status_code: 404});
    expect(rows.find((row: any) => row.path === '/recorder-error')).toMatchObject({error: 1, status_code: 500});
    const collection = rows.find((row: any) => row.path === '/q/collection-issues-history');
    expect(typeof collection.query === 'string' ? JSON.parse(collection.query) : collection.query).toEqual({collectionId: 10001, limit: 5});
    expect(JSON.stringify(rows)).not.toMatch(/synthetic-secret|private-input|private-fixture|192\.0\.2\.123|recorder-long/);
  } finally {await app.close();}
});

test('actual collection pipeline counts successful production GETs and clears stale totals without coercing IDs', async () => {
  // The public API account intentionally cannot change collections. This
  // pipeline fixture uses only the disposable test container's own schema.
  const database = getTestDatabase();
  const pipeline = await createConnection(`${database.rootUrl()}/${database.database}`);
  try {
    // Fixture cleanup is maintenance work, not a public API privilege.
    await pipeline.query('DELETE FROM stats_api_requests');
    const ids = [71001, 71002, 71003];
    await pipeline.query('INSERT INTO collections(id,name,past_month_visits) VALUES ?',
      [ids.map(id => [id, `activity-fixture-${id}`, 99])]);
    const rows: any[][] = [];
    function record(collectionId: unknown, overrides: {path?: string, method?: string, status?: number, error?: number, dev?: number, ageDays?: number} = {}) {
      rows.push([overrides.path ?? '/q/collection-issues-history', overrides.method ?? 'GET', JSON.stringify({collectionId}),
        overrides.status ?? 200, overrides.error ?? 0, overrides.dev ?? 0, new Date(Date.now() - (overrides.ageDays ?? 1) * 86400000)]);
    }
    record(ids[0]);record(String(ids[0]), {status: 204});
    for (const status of [301, 400, 401, 403, 404, 429, 500, 503]) record(ids[0], {status, error: status >= 400 ? 1 : 0});
    record(ids[0], {error: 1});record(ids[0], {dev: 1});record(ids[0], {ageDays: 40});record(ids[0], {ageDays: -1});
    for (const method of ['POST', 'OPTIONS', 'HEAD']) record(ids[0], {method});
    record(ids[0], {path: '/q/events-total'});
    for (const value of ['71001junk', '071001', '71001.0', '7.1001e4', '71001\n', '-71001', '9223372036854775808', null, [71001], {id: 71001}]) record(value);
    record(ids[1], {status: 429, error: 1});record(ids[2], {ageDays: 40});
    await pool.query('INSERT INTO stats_api_requests(path,method,query,status_code,error,is_dev,finished_at) VALUES ?', [rows]);
    const sql = await readFile(resolve(__dirname, '../../../../configs/pipelines/calc_collection_visits/process.sql'), 'utf8');
    for (let run = 0; run < 2; run++) {
      await pipeline.query(sql);
      const [actual]: any = await pool.query('SELECT id,past_month_visits FROM collections WHERE id IN (?) ORDER BY id', [ids]);
      expect(actual).toEqual(ids.map((id, index) => ({id, past_month_visits: index === 0 ? 2 : 0})));
    }
  } finally {await pipeline.end();}
});

test('the statistics writer can append and read but cannot change existing records or the schema', async () => {
  const path = '/statistics-permission-fixture';
  await pool.query('INSERT INTO stats_api_requests(method,path,status_code,error,is_dev) VALUES (?,?,?,?,?)', ['GET', path, 204, 0, 1]);
  async function expectDenied(sql: string, values: string[] = []) {
    const errno = await pool.query(sql, values).then(() => 0, error => error.errno);
    // TiDB can return its own planner privilege-check code (8121), or the
    // MySQL-compatible table-access denial (1142), depending on the command.
    expect([1142, 8121]).toContain(errno);
  }
  for (const sql of [
    'UPDATE stats_api_requests SET status_code=500 WHERE path=?',
    'DELETE FROM stats_api_requests WHERE path=?',
  ]) {
    await expectDenied(sql, [path]);
  }
  for (const sql of [
    'TRUNCATE TABLE stats_api_requests',
    'ALTER TABLE stats_api_requests ADD COLUMN unauthorized_fixture INT',
    'DROP TABLE stats_api_requests',
  ]) {
    await expectDenied(sql);
  }
  const [rows]: any = await pool.query('SELECT status_code FROM stats_api_requests WHERE path=?', [path]);
  expect(rows).toEqual([{status_code: 204}]);
});

test.each(['', 'NO_BACKSLASH_ESCAPES'])('literal LIKE prefixes remain literal under SQL mode %s', async extraMode => {
  const connection = await pool.getConnection();
  try {
    await connection.query('SET SESSION sql_mode = ?', ['STRICT_TRANS_TABLES' + (extraMode ? ',' + extraMode : '')]);
    const pattern = literalLikePrefix('owner/repo_name!%');
    const [rows]: any = await connection.execute("SELECT ? LIKE CONCAT(?, '%') ESCAPE '!' AS literal_match, ? LIKE CONCAT(?, '%') ESCAPE '!' AS wildcard_match", ['owner/repo_name!%suffix', pattern, 'owner/repoXname!anything', pattern]);
    expect(rows[0]).toEqual({literal_match: 1, wildcard_match: 0});
  } finally {connection.release();}
});


test('Explorer curation and extended model quota can be granted and revoked independently', async () => {
  const database = getTestDatabase();
  const admin = await createConnection(`${database.rootUrl()}/${database.database}`);
  const playground = new PlaygroundService(pool);
  const app = Fastify();
  const redis = new Redis({host: process.env.__REDIS_HOST, port: Number(process.env.__REDIS_PORT), keyPrefix: randomUUID()});
  const explorer = new ExplorerService(app.log, pool, {} as any, {} as any, {} as any, {} as any,
    undefined, new RefreshBudget(redis));
  const refresh = jest.spyOn(explorer, 'refreshRecommendQuestions');
  let actor = 71003;
  try {
    app.decorate('authenticate', async () => {});
    app.decorate('userService', {getUserIdOrCreate: async () => actor} as any);
    app.decorate('explorerService', explorer);
    await app.register(refreshHandler, {prefix: '/refresh'});
    const submit = () => app.inject({method: 'POST', url: '/refresh'});
    await admin.query('INSERT INTO explorer_trusted_users VALUES (71005)');
    await admin.query("GRANT SELECT ON ??.explorer_user_permissions TO 'executoruser'@'%'", [database.database]);
    await admin.query('INSERT INTO explorer_user_permissions (user_id, permission) VALUES ?', [[
      [71002, 'curate_questions'], [71003, 'extended_model_quota'],
      [71004, 'curate_questions'], [71004, 'extended_model_quota'],
    ]]);
    for (const [userId, curation, extendedQuota] of [
      [71001, false, false], [71002, true, false], [71003, false, true],
      [71004, true, true], [71005, false, false],
    ] as const) {
      await expect(hasExplorerPermission(pool, userId, 'curate_questions')).resolves.toBe(curation);
      await expect(playground.hasExtendedModelQuota(userId)).resolves.toBe(extendedQuota);
    }
    // A quota-only actor cannot reserve the shared batch. Both curators see the same result.
    expect((await submit()).statusCode).toBe(403);
    expect(refresh).not.toHaveBeenCalled();
    actor = 71002;
    const first = await submit();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({status: 'started'});
    const admitted = await refresh.mock.results[0].value;
    if (!('completion' in admitted)) throw new Error('Missing refresh completion');
    await admitted.completion;
    actor = 71004;
    const replay = await submit();
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({batchJobId: first.json().batchJobId, status: 'completed'});
    await admin.query('DELETE FROM explorer_user_permissions WHERE user_id = ? AND permission = ?', [71004, 'curate_questions']);
    await expect(hasExplorerPermission(pool, 71004, 'curate_questions')).resolves.toBe(false);
    await expect(playground.hasExtendedModelQuota(71004)).resolves.toBe(true);
    expect((await submit()).statusCode).toBe(403);
    actor = 71005;
    expect((await submit()).statusCode).toBe(403);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    await redis.quit();
    await admin.end();
  }
});
