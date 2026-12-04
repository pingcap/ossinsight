import Fastify from 'fastify';
import fastifyEnv from '@fastify/env';
import { APIServerEnvSchema } from '../../src/env';
import { ExplorerService } from '../../src/plugins/services/explorer-service';
import { QuestionStatus } from '../../src/plugins/services/explorer-service/types';

const app = Fastify();
afterAll(() => app.close());

function fixture(limit: number, rows: {id: string; status: QuestionStatus; retrySeconds: number}[], trusted = false, activeLimit = 3) {
  const query = jest.fn(async (sql: string, values: any[] = []) => {
    if (sql.startsWith('BEGIN')) return [[]];
    if (sql.includes('FROM sys_users')) return [[{id: values[0]}]];
    if (sql.includes('status IN (?)')) return [rows.filter(row => values[1].includes(row.status)).slice(values[2], values[2] + 1)];
    if (sql.includes('FROM explorer_questions')) return [rows.slice(0, values[1])];
    throw new Error('Unexpected statement in quota fixture');
  });
  const conn = {query, beginTransaction: jest.fn(), rollback: jest.fn(), commit: jest.fn(), release: jest.fn()};
  const pool = {getConnection: async () => conn};
  const service = new ExplorerService(app.log, pool as any, {} as any, {} as any, {} as any, {} as any,
    { userMaxQuestionsPerHour: limit, trustedUsersMaxQuestionsPerHour: 200, userMaxQuestionsOnGoing: activeLimit });
  jest.spyOn(service, 'hasExtendedModelQuota').mockResolvedValue(trusted);
  jest.spyOn(service, 'countPrecedingQuestions').mockResolvedValue(0);
  const create = jest.spyOn(service as any, 'createQuestion').mockResolvedValue(undefined);
  return {service, query, create, conn};
}

test('hourly admission locks only quota metadata up to the effective allowance', async () => {
  const rows = [5, 12, 55].map((minutes, index) => ({
    id: String(index), status: QuestionStatus.Success, retrySeconds: (60 - minutes) * 60,
  }));
  const {service, query, create, conn} = fixture(2, rows);
  await expect(service.newQuestion(17, 'Example question', true)).rejects.toMatchObject({
    statusCode: 429, payload: { waitMinutes: 48 },
  });
  const [, [userLock], [quota, parameters]] = query.mock.calls;
  expect(userLock).toContain('FROM sys_users WHERE id = ? FOR UPDATE');
  expect(quota).toMatch(/SELECT\s+TIMESTAMPDIFF\(SECOND, NOW\(\), created_at \+ INTERVAL 1 HOUR\) AS retrySeconds\s+FROM explorer_questions/i);
  expect(quota).toMatch(/ORDER BY created_at DESC, id DESC\s+LIMIT \?\s+FOR UPDATE/i);
  expect(parameters).toEqual([17, 2]);
  expect(create).not.toHaveBeenCalled();
  expect(conn.rollback).toHaveBeenCalledTimes(1);
});

test('existing active questions keep their slots, including newly admitted work', async () => {
  const rows = [QuestionStatus.New, QuestionStatus.Running, QuestionStatus.Success].map((status, i) =>
    ({id: String(i), status, retrySeconds: 3600}));
  const full = fixture(10, rows, true, 2);
  await expect(full.service.newQuestion(17, 'Example', true)).rejects.toMatchObject({statusCode: 429});
  expect(full.create).not.toHaveBeenCalled();
  const available = fixture(10, rows, false, 3);
  await available.service.newQuestion(17, 'Example', true);
  expect(available.create).toHaveBeenCalledTimes(1);
  expect(available.query.mock.calls.every(([sql]) => !sql.includes('UPDATE explorer_questions'))).toBe(true);
});

test('zero concurrent slots disable new work for trusted accounts too', async () => {
  const {service, query} = fixture(5, [], true, 0);
  await expect(service.newQuestion(17, 'Example', true)).rejects.toMatchObject({statusCode: 429});
  expect(query).not.toHaveBeenCalledWith(expect.stringContaining('FROM explorer_questions'), expect.anything());
});

test('zero disables ordinary generation without reading history and trusted accounts retain their own allowance', async () => {
  const ordinary = fixture(0, []);
  await expect(ordinary.service.newQuestion(17, 'Example question', true)).rejects.toMatchObject({statusCode: 429});
  expect(ordinary.query).not.toHaveBeenCalledWith(expect.stringContaining('FROM explorer_questions'), expect.anything());
  const trusted = fixture(0, [], true);
  await trusted.service.newQuestion(17, 'Example question', true);
  expect(trusted.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT ?'), [17, 200]);
});

test.each(['EXPLORER_USER_MAX_QUESTIONS_PER_HOUR', 'EXPLORER_USER_MAX_QUESTIONS_ON_GOING'].flatMap(key =>
  ['-1', '2.5', '10001'].map(value => [key, value])))('invalid %s value %s is rejected at startup', async (key, value) => {
  const server = Fastify();
  try {
    await expect(server.register(fastifyEnv, {schema: APIServerEnvSchema, data: {
      DATABASE_URL: 'fixture', REDIS_URL: 'fixture', GITHUB_ACCESS_TOKENS: 'fixture',
      [key]: value,
    }})).rejects.toThrow(key);
  } finally {
    await server.close();
  }
});
