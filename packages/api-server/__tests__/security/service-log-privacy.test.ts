import pino from 'pino';
import {Writable} from 'node:stream';
import {serviceLogPrivacy} from '../../src/utils/log-privacy';

function capture() {
  const records: Array<Record<string, any>> = [];
  const sink = new Writable({write(line, _, done) {
    records.push(JSON.parse(line.toString()));
    done();
  }});
  return {log: pino(serviceLogPrivacy, sink), records};
}

test('driver errors retain bounded diagnostics across Pino call styles', () => {
  const {log, records} = capture();
  const err = Object.assign(new Error('local-fixture-query'), {
    code: 'ECONNRESET', status: 503, sql: 'local-fixture-sql',
    response: {data: 'local-fixture-row'}, config: {headers: {authorization: 'local-fixture-token'}},
  });
  log.error(err);
  log.warn({err});
  log.error({error: err}, 'Provider unavailable');
  log.error(err, 'Database read failed');
  expect(records).toHaveLength(4);
  for (const record of records) {
    expect(record.err || record.error).toEqual({type: 'Error', message: 'ECONNRESET', code: 'ECONNRESET', status: 503});
  }
  expect(records.map(r => r.msg)).toEqual(['Operation failed', 'Operation failed', 'Provider unavailable', 'Database read failed']);
  expect(JSON.stringify(records)).not.toContain('local-fixture');
});

test('request, response, job inputs and SQL are omitted while status and timing remain available', () => {
  const {log, records} = capture();
  log.info({
    req: {method: 'GET', url: '/local-fixture-query', headers: {cookie: 'local-fixture-cookie'}},
    res: {statusCode: 200, headers: {test: 'local-fixture-response'}},
    params: {login: 'local-fixture-user'}, result: {data: 'local-fixture-row'}, initialSql: 'local-fixture-sql',
    duration: 0.2,
  }, 'Request completed');
  log.warn({err: {code: 'EXAMPLE_PRIVATE_VALUE', status: 503, message: 'local-fixture-error'}}, 'Retry planned');
  expect(records[0]).toMatchObject({req: {method: 'GET'}, res: {statusCode: 200}, duration: 0.2, msg: 'Request completed'});
  expect(records[1].err).toEqual({type: 'Error', message: 'HTTP 503', status: 503});
  expect(JSON.stringify(records)).not.toMatch(/local-fixture|EXAMPLE_PRIVATE_VALUE/);
});

test('pipeline audit events retain their service in structured and formatted logs', () => {
  const {base, transport} = require('../../../pipeline/src/logger');
  const target = transport.targets.find((entry: {target: string}) => entry.target === 'pino-pretty');
  const {prettyFactory} = require('pino-pretty');
  const format = prettyFactory({...target.options, colorize: false});
  const records: string[] = [];
  const logger = pino({base}, {write: line => { records.push(line); }});
  logger.info({event: 'pipeline_request', requestId: 'req-1'});
  logger.child({pipelineName: 'example'}).error({event: 'pipeline_backfill_failed', requestId: 'req-2'});

  expect(records.map(line => JSON.parse(line).service)).toEqual(['pipeline', 'pipeline']);
  for (const line of records) {
    expect(format(line)).toContain('service: "pipeline"');
  }
});

test('the pipeline connection check keeps the driver code without logging SQL or account details', async () => {
  const {transport, ...options} = require('../../../pipeline/src/logger');
  const {checkTiDBIfConnected} = require('../../../pipeline/src/utils/db');
  const lines: string[] = [];
  const logger = pino(options, {write: line => { lines.push(line); }});
  const error = Object.assign(new Error('local-fixture-account@local-fixture-host'), {
    code: 'ER_ACCESS_DENIED_ERROR',
    sqlMessage: 'local-fixture-account',
    sql: 'local-fixture-query',
  });
  const pool = {query: jest.fn().mockRejectedValue(error)};
  await expect(checkTiDBIfConnected(logger.child({job: 'startup'}), pool, 'tidb')).resolves.toBe(false);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0])).toMatchObject({
    service: 'pipeline', job: 'startup',
    err: {code: 'ER_ACCESS_DENIED_ERROR', message: 'ER_ACCESS_DENIED_ERROR'},
  });
  const target = transport.targets.find((entry: {target: string}) => entry.target === 'pino-pretty');
  const format = require('pino-pretty').prettyFactory({...target.options, colorize: false});
  expect(lines[0] + format(lines[0])).not.toContain('local-fixture');
});
