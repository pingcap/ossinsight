/// <reference types="jest" />
import {Redis} from '@upstash/redis';
import {Ratelimit} from '@upstash/ratelimit';

jest.mock('@upstash/redis', () => ({Redis: {fromEnv: jest.fn()}}));
jest.mock('@upstash/ratelimit', () => ({
  Ratelimit: Object.assign(jest.fn(() => ({
    limit: async () => ({success: true, remaining: 1, reset: Date.now() + 60_000}),
  })), {slidingWindow: jest.fn()}),
}));

const initialEnv = {...process.env};
afterEach(() => { process.env = {...initialEnv}; });

async function check(value: string | undefined) {
  if (value === undefined) delete process.env.EXPLORER_RATE_LIMIT;
  else process.env.EXPLORER_RATE_LIMIT = value;
  process.env.VERCEL = '1';
  let response: Response | undefined;
  await jest.isolateModulesAsync(async () => {
    const {checkExplorerQuota} = await import('../request-quota');
    response = await checkExplorerQuota(new Headers({'x-forwarded-for': '192.0.2.1'}));
  });
  return response;
}

beforeEach(() => { jest.clearAllMocks(); });

test.each([[undefined, 3], ['1', 1], ['60', 60]] as const)('applies an available minute budget of %s', async (value, maximum) => {
  expect(await check(value)).toBeUndefined();
  expect(Ratelimit.slidingWindow).toHaveBeenCalledWith(maximum, '60 s');
});

test('zero refuses the request before opening the quota store', async () => {
  const response = await check('0');
  expect(response?.status).toBe(429);
  expect(response?.headers.get('X-RateLimit-Remaining')).toBe('0');
  expect(response?.headers.get('Cache-Control')).toBe('no-store');
  expect(Redis.fromEnv).not.toHaveBeenCalled();
});

test.each(['', '-1', '1.5', '61', '1e1', 'invalid'])('refuses an invalid configured budget of %p', async value => {
  expect((await check(value))?.status).toBe(503);
  expect(Redis.fromEnv).not.toHaveBeenCalled();
});
