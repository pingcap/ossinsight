export function budgetFailure(result: {success: boolean; reason?: string; reset: number}, now = Date.now()) {
  // Upstash can return success=true after its timeout. Never interpret that as a grant.
  if (result.reason === 'timeout') return {status: 503, message: 'Request quota temporarily unavailable.', retryAfter: 5};
  if (!result.success) return {status: 429, message: 'Request quota exceeded.', retryAfter: Math.max(1, Math.ceil((result.reset - now) / 1000))};
  return null;
}
