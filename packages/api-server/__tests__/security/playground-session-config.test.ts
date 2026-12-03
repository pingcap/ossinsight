import Fastify from 'fastify';
import fp from 'fastify-plugin';
import {getPlaygroundQueryTimeout, getPlaygroundSessionLimits} from '../../src/core/playground/limitation';
import executorPlugin from '../../src/plugins/executors/tidb-playground-query-executor';

beforeEach(() => jest.replaceProperty(process, 'env', {...process.env}));
afterEach(() => jest.restoreAllMocks());

test('legacy timeout aliases preserve the bounded deadline and produce no SQL fragments', () => {
  process.env.PLAYGROUND_SESSION_max_execution_time = '1500';
  expect(getPlaygroundQueryTimeout()).toBe(1500);
  process.env.PLAYGROUND_SESSION_MAX_EXECUTION_TIME = '1500';
  expect(getPlaygroundSessionLimits()).toEqual([]);
  process.env.PLAYGROUND_SESSION_MAX_EXECUTION_TIME = '1600';
  expect(getPlaygroundQueryTimeout).toThrow('Conflicting');
  process.env.PLAYGROUND_QUERY_SQL_TIMEOUT = '1200';
  expect(getPlaygroundQueryTimeout()).toBe(1200);
  expect(getPlaygroundSessionLimits()).toEqual([]);
  process.env.PLAYGROUND_QUERY_SQL_TIMEOUT = '60001';
  expect(getPlaygroundQueryTimeout).toThrow();
});

test('an unsupported session setting stops plugin startup before either pool is used', async () => {
  process.env.PLAYGROUND_SESSION_sort_buffer_size = '524288';
  process.env.PLAYGROUND_QUERY_SQL_TIMEOUT = '1000';
  expect(getPlaygroundSessionLimits).toThrow('Unsupported Playground session setting');
  const pool = {getConnection: jest.fn()};
  const api = Fastify();
  api.register(fp(async app => {
    app.decorate('mysql', {playground: pool, playgroundShadow: pool} as any);
  }, {name: '@ossinsight/tidb'}));
  api.register(executorPlugin);
  try {
    await expect(api.ready()).rejects.toThrow('Unsupported Playground session setting');
    expect(pool.getConnection).not.toHaveBeenCalled();
  } finally {
    await api.close();
  }
});
