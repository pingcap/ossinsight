import {canonicalAuditIP} from '@ossinsight/types';
import {randomUUID} from 'crypto';
import {IncomingMessage, ServerResponse} from 'http';

export function auditOperatorMetrics(service: 'sql-worker' | 'prefetch', request: IncomingMessage, response: ServerResponse) {
  const started = performance.now();
  const requestId = randomUUID();
  const sourceIP = canonicalAuditIP(request.socket.remoteAddress) || 'unavailable';
  const actor = {id: 'anonymous'};
  response.setHeader('X-Request-ID', requestId);
  const record = () => {
    response.off('finish', record);
    response.off('close', record);
    console.info(JSON.stringify({event: 'operator_metrics_access', service, requestId, actor: actor.id,
      route: '/metrics', method: request.method, sourceIP, statusCode: response.headersSent ? response.statusCode : undefined,
      outcome: response.writableFinished ? 'completed' : 'aborted',
      durationMs: Math.round(performance.now() - started), time: new Date().toISOString()}));
  };
  response.once('finish', record);
  response.once('close', record);
  return actor;
}
