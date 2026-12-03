import {channel} from 'node:diagnostics_channel';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {analyticsPage, pageAuditRecord, writePageAudit} from './page-audit';

const starts = new WeakMap<ServerResponse, {started: number; page: NonNullable<ReturnType<typeof analyticsPage>>}>();

channel('http.server.request.start').subscribe(message => {
  const {request, response} = message as {request: IncomingMessage; response: ServerResponse};
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  const page = analyticsPage((request.url || '').split('?', 1)[0]);
  if (page) starts.set(response, {started: performance.now(), page});
});

channel('http.server.response.finish').subscribe(message => {
  const {request, response} = message as {request: IncomingMessage; response: ServerResponse};
  const start = starts.get(response);
  if (!start) return;
  starts.delete(response);
  // Only the web proxy sets this response header after admitting a live page.
  const requestId = response.getHeader('X-Request-Id');
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(requestId)) return;
  const headers = {get(name: string) {
    const value = request.headers[name.toLowerCase()];
    return typeof value === 'string' ? value : null;
  }};
  writePageAudit({event: 'web_page_response', ...pageAuditRecord(start.page, request.method!, headers, requestId),
    statusCode: response.statusCode, durationMs: Math.round(performance.now() - start.started)});
});
