import Fastify from 'fastify';
import {Queue, Worker} from 'bullmq';
import {randomUUID} from 'node:crypto';
import Redis from 'ioredis';
import {ExplorerService} from '../../src/plugins/services/explorer-service';
import {RefreshBudget, REFRESH_LIMIT} from '../../src/plugins/services/explorer-service/refresh-budget';
import {Question, QuestionQueueNames} from '../../src/plugins/services/explorer-service/types';

const connection = () => ({host: process.env.__REDIS_HOST, port: Number(process.env.__REDIS_PORT)});
const actor = {userId: 42, requestId: 'request-test'};

test('two API replicas admit one batch, bill each attempted item, and replay its completed outcome', async () => {
  const keyPrefix = randomUUID();
  const clients = [new Redis({...connection(), keyPrefix}), new Redis({...connection(), keyPrefix})];
  const app = Fastify();
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => {unblock = resolve;});
  const rows = Array.from({length: REFRESH_LIMIT}, (_, i) => ({questionId: randomUUID(), title: 'Question ' + i}));
  const query = jest.fn(async (_sql: string, _args: number[]) => {await gate; return [rows];});
  const conn = {query: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn()};
  const pool = {query, getConnection: async () => conn};
  const created: Question[] = [];
  const prepared: string[] = [];
  const services = clients.map(redis => {
    const service = new ExplorerService(app.log, pool as any, {} as any, {} as any, {} as any, {} as any,
      undefined, new RefreshBudget(redis));
    jest.spyOn(service, 'countPrecedingQuestions').mockResolvedValue(0);
    jest.spyOn(service as any, 'createQuestion').mockImplementation(async (...args: any[]) => {created.push(args[1]);});
    jest.spyOn(service, 'prepareQuestion').mockImplementation(async q => {prepared.push(q.id); return q;});
    return service;
  });
  try {
    const candidates = await Promise.allSettled(services.map(s => s.refreshRecommendQuestions(actor)));
    const accepted = candidates.find(r => r.status === 'fulfilled');
    expect(accepted?.status).toBe('fulfilled');
    expect(candidates.filter(r => r.status === 'rejected')).toMatchObject([{reason: {statusCode: 409}}]);
    if (accepted?.status !== 'fulfilled' || !('completion' in accepted.value)) throw Error('Missing accepted batch');
    const {batchJobId, completion} = accepted.value;
    unblock();
    await completion;
    expect(await services[1].refreshRecommendQuestions(actor)).toEqual({batchJobId, status: 'completed'});
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('WHERE recommended = 1'), [REFRESH_LIMIT]);
    expect(created).toHaveLength(REFRESH_LIMIT);
    expect(created.every(q => q.userId === 0 && q.needReview && q.batchJobId === batchJobId)).toBe(true);
    expect(prepared).toEqual(created.map(q => q.id));
    expect(await clients[0].hget('ossinsight:test:explorer:recommend-refresh', 'used')).toBe(String(REFRESH_LIMIT));
  } finally {
    unblock();
    await Promise.all(clients.map(client => client.quit()));
    await app.close();
  }
});

test('only the active owner can claim, renew or finish and spent credits never reopen on retry', async () => {
  const client = new Redis({...connection(), keyPrefix: randomUUID()});
  const budget = new RefreshBudget(client);
  const key = 'ossinsight:test:explorer:recommend-refresh';
  try {
    const first = randomUUID(), next = randomUUID();
    await budget.start(first);
    await expect(budget.update(next, 'renew')).rejects.toMatchObject({statusCode: 503});
    const claims = await Promise.allSettled(Array.from({length: REFRESH_LIMIT + 1}, () => budget.update(first, 'claim')));
    expect(claims.filter(r => r.status === 'fulfilled')).toHaveLength(REFRESH_LIMIT);
    await budget.update(first, 'failed');
    expect(await budget.start(next)).toEqual({batchJobId: first, status: 'failed'});
    expect(await client.ttl(key)).toBeGreaterThan(3590);
    // Model expiration without waiting an hour or changing fixture server time.
    await client.pexpire(key, 1);
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(await budget.start(next)).toEqual({batchJobId: next, status: 'started'});
    for (const operation of ['claim', 'renew', 'completed'] as const) {
      await expect(budget.update(first, operation)).rejects.toMatchObject({statusCode: 503});
    }
    await budget.update(next, 'claim');
    expect(await client.hget(key, 'used')).toBe('1');
  } finally {await client.quit();}
});

test.each([QuestionQueueNames.Low, QuestionQueueNames.High])('interactive SQL runs ahead of a waiting curated job in %s', async queueName => {
  const name = randomUUID();
  const queue = new Queue(name, {connection: connection()});
  const worker = new Worker(name, undefined, {connection: connection(), autorun: false});
  const app = Fastify();
  const service = new ExplorerService(app.log, {} as any, {} as any, {} as any, queue, queue);
  try {
    const batch = {id: randomUUID(), queueJobId: randomUUID(), userId: 0, needReview: true, batchJobId: randomUUID(), queueName};
    const user = {...batch, id: randomUUID(), queueJobId: randomUUID(), userId: 42, needReview: false, batchJobId: null};
    const legacy = await queue.add(queueName, {id: randomUUID()});
    await service.pushJobToQueue(app.log, batch as Question);
    await service.pushJobToQueue(app.log, user as Question);
    const first = await worker.getNextJob('fixture', {block: false});
    expect(first?.id).toBe(user.queueJobId);
    await first!.moveToCompleted('done', 'fixture', false);
    const second = await worker.getNextJob('fixture', {block: false});
    expect(second?.id).toBe(legacy.id);
    await second!.moveToCompleted('done', 'fixture', false);
    const third = await worker.getNextJob('fixture', {block: false});
    expect(third?.id).toBe(batch.queueJobId);
    await third!.moveToCompleted('done', 'fixture', false);
  } finally {
    await worker.close();
    await queue.close();
    await app.close();
  }
});
