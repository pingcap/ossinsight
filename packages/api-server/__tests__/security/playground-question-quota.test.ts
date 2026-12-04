import Fastify, {FastifyInstance} from 'fastify';
import fastifyEnv from '@fastify/env';
import {APIServerEnvSchema} from '../../src/env';
import {PlaygroundService} from '../../src/plugins/services/playground-service';
import bot from '../../src/routes/bot/questionToSQL';
import botQuota from '../../src/routes/bot/questionToSQL/quota';
import playground from '../../src/routes/playground/sql/generate';
import playgroundQuota from '../../src/routes/playground/sql/generate/quota';

test('unexpected database failures still reach the model quota caller', async () => {
  const error = Object.assign(new Error('connection lost'), {code: 'PROTOCOL_CONNECTION_LOST'});
  const service = new PlaygroundService({query: jest.fn().mockRejectedValue(error), getConnection: jest.fn()});
  await expect(service.dailyQuestionLimit(71004, 30)).rejects.toBe(error);
});

function loadConfig(app: FastifyInstance, limit?: string) {
  return app.register(fastifyEnv, {
    schema: APIServerEnvSchema,
    data: {
      DATABASE_URL: 'mysql://localhost/test', REDIS_URL: 'redis://localhost', GITHUB_ACCESS_TOKENS: '',
      ...(limit === undefined ? {} : {PLAYGROUND_DAILY_QUESTIONS_LIMIT: limit}),
    },
  });
}

test.each(['-1', '1.5', '10001'])('startup rejects invalid daily quota %s', async limit => {
  const app = Fastify();
  try {
    await expect(loadConfig(app, limit).ready()).rejects.toThrow(/PLAYGROUND_DAILY_QUESTIONS_LIMIT/);
  } finally { await app.close(); }
});

describe.each([
  {name: 'bot', generateRoute: bot, quotaRoute: botQuota},
  {name: 'playground', generateRoute: playground, quotaRoute: playgroundQuota},
])('$name SQL generation', ({generateRoute, quotaRoute}) => {
  test.each([
    {setting: '0', extendedQuota: false, expected: 0},
    {setting: '0', extendedQuota: true, expected: 0},
    {setting: undefined, extendedQuota: false, expected: 30},
    {setting: '1', extendedQuota: false, expected: 1},
    {setting: '1', extendedQuota: true, expected: 2000},
    {setting: '10000', extendedQuota: false, expected: 10000},
  ])('enforces and reports $expected for setting $setting and extendedQuota=$extendedQuota', async ({setting, extendedQuota, expected}) => {
    const app = Fastify();
    const getConnection = jest.fn();
    const service = new PlaygroundService({query: jest.fn(), getConnection});
    const grant = jest.spyOn(service, 'hasExtendedModelQuota').mockResolvedValue(extendedQuota);
    jest.spyOn(service, 'countTodayQuestionRequests').mockResolvedValue(0);
    const reserve = jest.spyOn(service, 'reserveQuestion');
    const finish = jest.spyOn(service, 'finishQuestion').mockResolvedValue();
    const generate = jest.fn().mockResolvedValue('SELECT 1');

    try {
      await loadConfig(app, setting);
      app.decorate('authenticate', async () => {});
      app.decorate('userService', {getUserIdOrCreate: async () => 7});
      app.decorate('playgroundService', service);
      app.decorate('botService', {questionToSQL: generate});
      await app.register(generateRoute);
      await app.register(quotaRoute, {prefix: '/quota'});
      const quota = await app.inject({method: 'GET', url: '/quota'});
      expect(quota.statusCode).toBe(200);
      expect(quota.json()).toEqual({limit: expected, used: 0});
      if (expected > 0) reserve.mockResolvedValue({id: 11, used: 1});
      const result = await app.inject({method: 'POST', url: '/', payload: {question: 'stats', context: {repo_id: 42}}});
      expect(result.headers['x-playground-generate-sql-limit']).toBe(String(expected));
      expect(reserve).toHaveBeenCalledWith(7, {repo_id: 42}, 'stats', expected);
      if (expected === 0) {
        expect(result.statusCode).toBe(429);
        expect(grant).not.toHaveBeenCalled();
        expect(getConnection).not.toHaveBeenCalled();
        expect(generate).not.toHaveBeenCalled();
        expect(finish).not.toHaveBeenCalled();
      } else {
        expect(result.statusCode).toBe(200);
        expect(result.headers['x-playground-generate-sql-used']).toBe('1');
        expect(generate).toHaveBeenCalledTimes(1);
        expect(finish).toHaveBeenCalledWith(11, 7, 'SELECT 1', true);
      }
    } finally { await app.close(); }
  });
});
