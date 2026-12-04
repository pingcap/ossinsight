import {allowPublicQuota} from '../helpers/allow-public-quota';
import Fastify from 'fastify';
import {options} from '../../src/app';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import fp from 'fastify-plugin';
import recorder from '../../src/plugins/stats/api-request-recorder';

test('statistics retain useful collection dimensions without visitor identifiers or arbitrary input', async () => {
  const app = Fastify();
  const rows: any[][] = [];
  app.decorate('mysql', {query: async (_sql: string, [batch]: [any[][]]) => {
    rows.push(...batch);return [{affectedRows: batch.length}];
  }});
  await app.register(fp(async () => {}, {name: '@fastify/env'}));
  await app.register(fp(async () => {}, {name: '@ossinsight/tidb'}));
  await allowPublicQuota(app);
  await app.register(recorder);
  app.get('/q/:query', async (_request, reply) => reply.code(200).send({ok: true}));
  app.get('/documents/:name', async () => ({ok: true}));
  app.get('/failure', async () => {throw new Error('synthetic-private-error');});
  app.get('/healthy', async () => ({healthy: true}));
  app.get('/metrics', async () => 'synthetic metrics');
  try {
    await app.inject({url: '/q/collection-issues-history?collectionId=10001&limit=10&period=month&token=synthetic-private-token&sql=synthetic-private-sql',
      remoteAddress: '192.0.2.123', headers: {origin: 'https://synthetic-private-origin.invalid', authorization: 'Bearer synthetic-private-token'}});
    await app.inject('/q/collection-issues-history?collectionId=10001&collectionId=10002&limit=not-a-number');
    await app.inject('/q/synthetic-private-query-name?token=synthetic-private-token');
    await app.inject('/documents/synthetic-private-document?name=synthetic-private-name');
    await app.inject('/synthetic-private-unknown-path?collectionId=10001');
    await app.inject('/failure?token=synthetic-private-token');
    await app.inject('/healthy?token=synthetic-private-token');
    await app.inject('/metrics?collectionId=10001');
    await app.apiRequestRecorder.flush();
    expect(rows).toHaveLength(6);
    expect(rows.every(row => row[0] === '' && row[1] === '')).toBe(true);
    expect(rows[0][3]).toBe('/q/collection-issues-history');
    expect(JSON.parse(rows[0][4])).toEqual({collectionId: 10001, limit: 10, period: 'month'});
    expect(JSON.parse(rows[1][4])).toEqual({});
    expect(rows[2][3]).toBe('/q/[redacted]');
    expect(rows[3][3]).toBe('/documents/[redacted]');
    expect(rows[4][3]).toBe('unmatched');
    expect(rows[4][5]).toBe(true);expect(rows[4][6]).toBe(404);
    expect(rows[5][3]).toBe('/failure');
    expect(rows[5][5]).toBe(true);expect(rows[5][6]).toBe(500);
    expect(JSON.stringify(rows)).not.toMatch(/synthetic-private|192\.0\.2\.123/);
  } finally {await app.close();}
});

test('audit records and statistics omit removed GitHub accounts and retain unrelated dimensions', async () => {
  const original = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'removed-example:975316';
  const events: any[] = [];
  const rows: any[][] = [];
  const app = Fastify({...options, logger: {stream: {write: (line: string) => events.push(JSON.parse(line))}}});
  try {
    app.decorate('mysql', {query: async (_sql: string, [batch]: [any[][]]) => {
      rows.push(...batch); return [{affectedRows: batch.length}];
    }});
    await app.register(fp(async () => {}, {name: '@fastify/env'}));
    await app.register(fp(async () => {}, {name: '@ossinsight/tidb'}));
    await allowPublicQuota(app);
    registerRequestAudit(app);
    await app.register(recorder);
    const requests = [
      ['/gh/users/:username', '/gh/users/Removed-Example?limit=10'],
      ['/gh/user/:id', '/gh/user/975316'],
      ['/gh/organizations/:id', '/gh/organizations/975316'],
      ['/gh/repos/:owner/:repo', '/gh/repos/%72emoved-example/project'],
      ['/v1/repos/:owner/:repo/issues', '/v1/repos/removed-example/project/issues'],
      ['/q/:query', '/q/events-total?userId=12&userId=975316&limit=10'],
    ];
    for (const [route] of requests) app.get(route, async (_request, reply) => reply.code(404).send({}));
    app.get('/gh/repositories/:id', async () => ({}));
    for (const [route, url] of requests) {
      const res = await app.inject(url);
      expect(res.statusCode).toBe(404);
      const record = events.find(event => event.event === 'api_request' && event.requestId === res.headers['x-request-id']);
      expect(record).toMatchObject({resource: route, parameters: {}, statusCode: 404});
    }
    expect(JSON.stringify(events)).not.toMatch(/removed-example|975316/i);
    const visible = await app.inject('/gh/repositories/975316?collectionId=975316');
    expect(visible.statusCode).toBe(200);
    const record = events.find(event => event.event === 'api_request' && event.requestId === visible.headers['x-request-id']);
    expect(record).toMatchObject({resource: '/gh/repositories/975316', parameters: {collectionId: 975316}});
    await app.apiRequestRecorder.flush();
    expect(rows.slice(0, -1).map(row => [row[3], JSON.parse(row[4])])).toEqual(requests.map(([route]) => [route, {}]));
    expect(rows.at(-1)?.[3]).toBe('/gh/repositories/975316');
  } finally {
    if (original === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = original;
    await app.close();
  }
});
