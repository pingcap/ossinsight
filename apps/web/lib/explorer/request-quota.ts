import {budgetFailure} from '../budget-failure';
import {quotaAddress} from '@ossinsight/types';
import {auditClientAddress} from '../server/request-audit';

export async function checkExplorerQuota(headers: Headers): Promise<Response | undefined> {
  try {
    const {sourceIP} = auditClientAddress(headers);
    if (sourceIP === 'unavailable') {
      return unavailable();
    }
    const {explorerRateLimit} = await import('../rate-limit');
    const result = explorerRateLimit
      ? await explorerRateLimit.limit(quotaAddress(sourceIP))
      : {success: false, remaining: 0, reset: Date.now() + 60_000};
    const failure = budgetFailure(result);
    if (!failure) return;
    return Response.json({error: failure.status === 429 ? 'Too many requests. Please try again later.' : failure.message}, {
      status: failure.status,
      headers: {
        'Retry-After': String(failure.retryAfter),
        ...(failure.status === 429 ? {'X-RateLimit-Remaining': String(result.remaining)} : {}),
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return unavailable();
  }
}

function unavailable() {
  return Response.json({error: 'Request quota temporarily unavailable.'}, {
    status: 503, headers: {'Retry-After': '5', 'Cache-Control': 'no-store'},
  });
}
