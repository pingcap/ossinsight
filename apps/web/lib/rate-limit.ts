import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

function requestsPerMinute(value: string | undefined): number {
  if (value === undefined) return 3;
  const raw = value.trim();
  const limit = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(limit) || limit > 60) {
    throw new Error("EXPLORER_RATE_LIMIT must be an integer from 0 to 60.");
  }
  return limit;
}

const maxRequests = requestsPerMinute(process.env.EXPLORER_RATE_LIMIT);
export const explorerRateLimit = maxRequests === 0 ? null : new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(maxRequests, "60 s"),
  prefix: "ossinsight:explorer",
});
