import type Redis from 'ioredis';
import {APIError} from '../../../utils/error';

// A single budget is shared by all curators and API replicas using this Redis.
export const REFRESH_LIMIT = 20;
const WINDOW_SECONDS = 3600;
const startScript = `
local owner = redis.call('HGET', KEYS[1], 'owner')
if owner then
  return {owner, redis.call('HGET', KEYS[1], 'status')}
end
redis.call('HSET', KEYS[1], 'owner', ARGV[1], 'status', 'active', 'used', 0)
redis.call('EXPIRE', KEYS[1], ARGV[2])
return {ARGV[1], 'started'}
`;
const updateScript = `
if redis.call('HGET', KEYS[1], 'owner') ~= ARGV[1] or
   redis.call('HGET', KEYS[1], 'status') ~= 'active' then return 0 end
if ARGV[2] == 'claim' then
  if tonumber(redis.call('HGET', KEYS[1], 'used')) >= tonumber(ARGV[4]) then return 0 end
  redis.call('HINCRBY', KEYS[1], 'used', 1)
elseif ARGV[2] ~= 'renew' then
  redis.call('HSET', KEYS[1], 'status', ARGV[2])
end
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
`;

export class RefreshBudget {
  private readonly key = `ossinsight:${process.env.NODE_ENV || 'production'}:explorer:recommend-refresh`;

  constructor(private readonly redis?: Pick<Redis, 'eval'>) {}

  private async evaluate(script: string, ...args: (string | number)[]): Promise<unknown> {
    try {
      if (this.redis) return await this.redis.eval(script, 1, this.key, ...args);
    } catch { /* Surface a service error without Redis connection details. */ }
    throw new APIError(503, 'Recommendation refresh budget unavailable.');
  }

  async start(candidate: string): Promise<{batchJobId: string; status: 'started' | 'completed' | 'failed'}> {
    const result = await this.evaluate(startScript, candidate, WINDOW_SECONDS);
    if (Array.isArray(result) && typeof result[0] === 'string') {
      const [batchJobId, status] = result;
      if (status === 'active') throw new APIError(409, 'A recommendation refresh is already running.');
      if ((status === 'started' && batchJobId === candidate) || status === 'completed' || status === 'failed') {
        return {batchJobId, status};
      }
    }
    throw new APIError(503, 'Recommendation refresh budget unavailable.');
  }

  async update(batchJobId: string, operation: 'claim' | 'renew' | 'completed' | 'failed'): Promise<void> {
    if (await this.evaluate(updateScript, batchJobId, operation, WINDOW_SECONDS, REFRESH_LIMIT) !== 1) {
      throw new APIError(503, 'Recommendation refresh reservation unavailable.');
    }
  }
}
