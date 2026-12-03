import Fastify from 'fastify';
import fastifyEnv from '@fastify/env';
import { APIServerEnvSchema } from '../../src/env';
import { ExplorerService } from '../../src/plugins/services/explorer-service';
import { QuestionStatus } from '../../src/plugins/services/explorer-service/types';

const app = Fastify();
afterAll(() => app.close());

function fixture(limit: number, rows: {id: string; status: QuestionStatus; retrySeconds: number}[], trusted = false) {
  const query = jest.fn(async (sql: string, values: any[] = []) => {
    if (sql.startsWith('BEGIN')) return [[]];
    if (sql.includes('FROM sys_users')) return [[{id: values[0]}]];
    if (sql.includes('FROM explorer_questions')) return [rows.slice(0, values[1])];
    if (sql.includes('UPDATE explorer_questions')) return [{affectedRows: values.length - 1}];
    throw new Error('Unexpected statement in quota fixture');
  });
  const conn = {query, beginTransaction: jest.fn(), rollback: jest.fn(), commit: jest.fn(), release: jest.fn()};
  const pool = {getConnection: async () => conn};
  const service = new ExplorerService(app.log, pool as any, {} as any, {} as any, {} as any, {} as any,
    { userMaxQuestionsPerHour: limit, trustedUsersMaxQuestionsPerHour: 200 });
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
  expect(quota).toMatch(/SELECT\s+BIN_TO_UUID\(id\) AS id, status,\s+TIMESTAMPDIFF\(SECOND, NOW\(\), created_at \+ INTERVAL 1 HOUR\) AS retrySeconds\s+FROM explorer_questions/i);
  expect(quota).toMatch(/ORDER BY created_at DESC, id DESC\s+LIMIT \?\s+FOR UPDATE/i);
  expect(parameters).toEqual([17, 2]);
  expect(create).not.toHaveBeenCalled();
  expect(conn.rollback).toHaveBeenCalledTimes(1);
});

test('ongoing questions are cancelled by ID and completed questions are preserved', async () => {
  const rows = [
    {id: 'one', status: QuestionStatus.Success, retrySeconds: 3600},
    {id: 'two', status: QuestionStatus.Running, retrySeconds: 3600},
  ];
  const {service, query, create} = fixture(3, rows);
  await service.newQuestion(17, 'Example question', true);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE explorer_questions'), [QuestionStatus.Cancel, 'two']);
  expect(create).toHaveBeenCalledTimes(1);
});

test('zero disables ordinary generation without reading history and trusted accounts retain their own allowance', async () => {
  const ordinary = fixture(0, []);
  await expect(ordinary.service.newQuestion(17, 'Example question', true)).rejects.toMatchObject({statusCode: 429});
  expect(ordinary.query).not.toHaveBeenCalledWith(expect.stringContaining('FROM explorer_questions'), expect.anything());
  const trusted = fixture(0, [], true);
  await trusted.service.newQuestion(17, 'Example question', true);
  expect(trusted.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT ?'), [17, 200]);
});

test.each(['-1', '2.5', '10001'])('invalid hourly quota %s is rejected at startup', async value => {
  const server = Fastify();
  try {
    await expect(server.register(fastifyEnv, {schema: APIServerEnvSchema, data: {
      DATABASE_URL: 'fixture', REDIS_URL: 'fixture', GITHUB_ACCESS_TOKENS: 'fixture',
      EXPLORER_USER_MAX_QUESTIONS_PER_HOUR: value,
    }})).rejects.toThrow(/EXPLORER_USER_MAX_QUESTIONS_PER_HOUR/);
  } finally {
    await server.close();
  }
});
