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
