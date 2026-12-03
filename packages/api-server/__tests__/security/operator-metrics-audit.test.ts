import {createHash} from 'crypto';
import {AddressInfo} from 'net';
import {Registry} from 'prom-client';
import {workerOperations} from '../../src/worker/operations';
import {prefetchOperations} from '../../../prefetch/src/operations';

test.each(['sql-worker', 'prefetch'] as const)('%s records the outcome of each metrics request', async service => {
  const token = 'synthetic-metrics-test-token-'.repeat(2);
  const expectedActor = 'operator:' + createHash('sha256').update(token).digest('hex').slice(0, 12);
  const worker = service === 'sql-worker' ? workerOperations(() => true, token) : undefined;
  const prefetch = worker ? undefined : prefetchOperations(new Registry(), {OPERATIONS_TOKEN: token});
  const logs: string[] = [];
  const spy = jest.spyOn(console, 'info').mockImplementation((line: string) => {logs.push(line);});
  try {
    const base = worker ? await worker.listen({host: '127.0.0.1', port: 0}) : await new Promise<string>(resolve => {
      prefetch!.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + (prefetch!.address() as AddressInfo).port));
    });
    for (const [credential, status, actor] of [[token, 200, expectedActor], ['unrecognized-fixture', 401, 'anonymous']] as const) {
      const response = await fetch(base + '/metrics', {headers: {authorization: 'Bearer ' + credential,
        'x-forwarded-for': '203.0.113.18', 'x-test-private': 'private-fixture-value'}});
      await response.arrayBuffer();
      expect(response.status).toBe(status);
      const requestId = response.headers.get('x-request-id');
      expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
      const [record] = logs.map(line => JSON.parse(line)).filter(item => item.requestId === requestId);
      expect(record).toMatchObject({event: 'operator_metrics_access', service, actor, sourceIP: '127.0.0.1',
        method: 'GET', route: '/metrics', statusCode: status, outcome: 'completed'});
      expect(record.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(logs).toHaveLength(2);
    for (const privateValue of [token, 'unrecognized-fixture', '203.0.113.18', 'private-fixture-value', 'Bearer ']) {
      expect(logs.join('')).not.toContain(privateValue);
    }
  } finally {
    if (worker) await worker.close();
    if (prefetch) await new Promise<void>(resolve => prefetch.close(() => resolve()));
    spy.mockRestore();
  }
});
