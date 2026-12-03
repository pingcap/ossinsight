import {createHash} from 'crypto';
import type Redis from 'ioredis';
import {APIError} from './error';
import {quotaAddress} from '@ossinsight/types';

// One atomic counter across named-query HTTP aliases, /v1, metadata and sockets.
// The expiry is set in the same Redis operation as the first increment.
const CONSUME = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}
`;

async function consumeQuota(redis: Pick<Redis, 'eval'>, scope: string, identity: string, maximum: number, windowMs: number) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 100000) throw new APIError(503, 'Request quota unavailable.');
  const digest = createHash('sha256').update(identity).digest('hex');
  const key = `ossinsight:${process.env.NODE_ENV || 'production'}:${scope}:${digest}`;
  let result: unknown;
  try { result = await redis.eval(CONSUME, 1, key, windowMs); }
  catch { throw new APIError(503, 'Request quota unavailable.'); }
  if (!Array.isArray(result) || !Number.isSafeInteger(Number(result[0])) || Number(result[0]) < 1 ||
      !Number.isSafeInteger(Number(result[1])) || Number(result[1]) <= 0) {
    throw new APIError(503, 'Request quota unavailable.');
  }
  const count = Number(result[0]);
  const retryAfter = Math.ceil(Number(result[1]) / 1000);
  if (count > maximum) throw new APIError(429, 'Public query quota exceeded.', undefined, {retryAfter});
  return {limit: maximum, remaining: maximum - count, retryAfter};
}

export function consumePublicQuota(redis: Pick<Redis, 'eval'>, identity: string, maximum: number) {
  return consumeQuota(redis, 'public-query-quota', quotaAddress(identity), maximum, 3_600_000);
}

export async function consumeDataServiceQuota(redis: Pick<Redis, 'eval'>, identity: string, sharedLimit: number, clientLimit: number) {
  // Reserve capacity for a second client whenever the upstream budget allows it.
  const perClient = Math.min(clientLimit, Math.max(1, Math.floor(sharedLimit / 2)));
  await consumeQuota(redis, 'public-data-service-client-minute', quotaAddress(identity), perClient, 60_000);
  return consumeQuota(redis, 'public-data-service-minute', 'all', sharedLimit, 60_000);
}

export async function consumeGithubSearchQuota(redis: Pick<Redis, 'eval'>, identity: string, clientLimit: number, sharedLimit: number) {
  // A client over its allowance cannot consume another caller's shared budget.
  await consumeQuota(redis, 'github-search-client', quotaAddress(identity), clientLimit, 60_000);
  await consumeQuota(redis, 'github-search-pool', 'all', sharedLimit, 60_000);
}
